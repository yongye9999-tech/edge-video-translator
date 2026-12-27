// 翻译引擎：分批 + 滚动上下文 + 术语表 + 二次校订 + 本地质检与自动修复。

import { chat } from './llm.js';
import { checkSegment } from './qa.js';
import { langLabel } from './settings.js';

export const SYSTEM_TRANSLATE = [
  '你是一名资深字幕译者，专为「知识学习类视频」制作字幕译文。',
  '',
  '翻译准则：',
  '1. 忠实：完整传达原意，不增删、不臆造任何细节。原文中的数字、单位、人名、地名、机构名、产品名、代码符号必须准确保留（专有名词可保留原文并附简短中文说明）。',
  '2. 准确：技术与学术术语必须使用行业通行译法；无法确定时保留原文术语，不要臆造译名。',
  '3. 流畅：中文表达自然、符合口播讲解语感，标点规范；但不得意译、缩写、总结或添油加醋。',
  '4. 一致：同一术语、人名、称谓在前后段落保持同一译法。',
  '5. 等价：译文信息量与原文相当，不刻意展开或压缩。',
  '6. 术语表：若提供 glossary，原文中出现 src 时必须使用 dst 作为译法。',
  '',
  '输出格式：只输出一个 JSON 对象 {"items":[{"id":"<与输入一致的 id>","text":"译文"}]}。',
  '条数必须与输入 segments 一致，id 必须原样回填，顺序保持一致；不要输出任何解释、注释或 Markdown 代码块。'
].join('\n');

export const SYSTEM_REVIEW = [
  '你是一名严格的专业字幕校对员。对照原文审查已有的译文，找出并修正：误译、漏译、增译、数字或单位错误、术语不一致、人名不统一、语气偏差、语病。',
  '要求：',
  '- 没有问题的条目原样返回；只有确需修改的条目才改动。',
  '- 修改必须保持原意，不得简化、总结或改变信息量。',
  '- 保持与原译文相同的语言与风格。',
  '',
  '输出格式：只输出 JSON 对象 {"items":[{"id":"...","text":"修正后的译文"}]}，条数与输入一致，id 原样回填。'
].join('\n');

export const SYSTEM_REPAIR = [
  '你是字幕修正助手。给定条目被自动质检标记为可能存在问题，请对照原文修正译文，只处理被标记的条目。',
  '',
  '输出格式：只输出 JSON 对象 {"items":[{"id":"...","text":"修正后的译文"}]}，只包含被标记的条目，id 原样回填。'
].join('\n');

function clamp(n, min, max) {
  return Math.min(max, Math.max(min, Number(n) || min));
}

function chunk(list, size) {
  const out = [];
  for (let i = 0; i < list.length; i += size) out.push(list.slice(i, i + size));
  return out;
}

/** 宽松解析模型返回的 JSON：支持 items/translations/map 三种形态。 */
export function parseItems(text) {
  const raw = String(text || '').trim();
  if (!raw) return [];
  let obj = null;
  const fenced = raw.match(/```(?:json)?\s*([\s\S]*?)```/);
  const candidate = fenced ? fenced[1] : raw;
  try {
    obj = JSON.parse(candidate);
  } catch (_) {
    const first = candidate.indexOf('{');
    const last = candidate.lastIndexOf('}');
    if (first !== -1 && last > first) {
      try {
        obj = JSON.parse(candidate.slice(first, last + 1));
      } catch (_) {
        obj = null;
      }
    }
  }
  if (!obj) {
    const items = [];
    const re = /"id"\s*:\s*"?([^",}]+)"?\s*,\s*"text"\s*:\s*"((?:[^"\\]|\\.)*)"/g;
    let m;
    while ((m = re.exec(candidate))) items.push({ id: m[1], text: m[2] });
    return items;
  }
  if (Array.isArray(obj)) return obj;
  if (Array.isArray(obj.items)) return obj.items;
  if (Array.isArray(obj.translations)) return obj.translations;
  if (Array.isArray(obj.segments)) return obj.segments;
  if (obj.items && typeof obj.items === 'object') {
    return Object.entries(obj.items).map(([id, value]) => ({
      id,
      text: typeof value === 'string' ? value : value && value.text
    }));
  }
  return [];
}

function normalizeItem(item) {
  if (!item) return null;
  const id = item.id != null ? item.id : item.index != null ? item.index : item.segment_id != null ? item.segment_id : item.segmentId;
  const text = typeof item.text === 'string' ? item.text : typeof item.translation === 'string' ? item.translation : '';
  if (id === undefined || id === null || !text) return null;
  return { id: String(id), text: text.trim() };
}

export function buildContext(job, startIndex, contextTurns) {
  const out = [];
  for (let i = Math.max(0, startIndex - contextTurns); i < startIndex; i++) {
    const seg = job.segments[i];
    if (!seg) continue;
    out.push({
      id: seg.id,
      source: seg.text,
      translation: job.translations.get(seg.id) || null
    });
  }
  return out;
}

/**
 * 执行一个翻译任务。
 * job: { videoId, sourceLang, targetLang, segments, translations:Map, settings, priorityIndex }
 * hooks: { onBatch(items, done, total, phase), onIssues(map), onWarn(text) }
 */
export async function translateJob(job, hooks = {}) {
  const settings = job.settings;
  const targetLabel = langLabel(job.targetLang);
  const glossary = settings.translation && settings.translation.glossaryEnabled ? settings.glossary || [] : [];
  const batchSize = clamp(settings.translation && settings.translation.batchSize != null ? settings.translation.batchSize : 24, 4, 60);
  const contextTurns = clamp(settings.translation && settings.translation.contextTurns != null ? settings.translation.contextTurns : 8, 0, 30);
  const twoPass = settings.translation ? settings.translation.twoPass !== false : true;
  const autoRepair = settings.translation ? settings.translation.autoRepair !== false : true;

  const batches = chunk(job.segments, batchSize);

  // 优先翻译当前播放位置所在批次，让用户马上看到字幕
  if (job.priorityIndex != null && job.priorityIndex >= 0) {
    const idx = batches.findIndex((b) => job.priorityIndex >= b[0].start && job.priorityIndex < b[b.length - 1].end);
    if (idx > 0) {
      const picked = batches.splice(idx, 1)[0];
      batches.unshift(picked);
    }
  }

  const total = job.segments.length;
  let done = 0;
  const issues = new Map();

  for (const batch of batches) {
    // 用户切走视频时会取消当前任务，避免继续消耗额度
    if (job.cancelled) break;
    if (batch.every((s) => job.translations.has(s.id))) {
      done += batch.length;
      continue;
    }
    const startIndex = job.segments.indexOf(batch[0]);
    const payload = {
      targetLanguage: targetLabel,
      sourceLanguage: job.sourceLang || 'auto',
      glossary,
      context: buildContext(job, startIndex, contextTurns),
      segments: batch.map((s) => ({ id: s.id, source: s.text.slice(0, 2000) }))
    };

    const first = await chat({
      messages: [
        { role: 'system', content: SYSTEM_TRANSLATE },
        { role: 'user', content: JSON.stringify(payload) }
      ],
      jsonMode: true
    });

    const items = parseItems(first.text).map(normalizeItem).filter(Boolean);
    for (const item of items) {
      if (job.segments.some((s) => s.id === item.id)) job.translations.set(item.id, item.text);
    }

    // 已取消就不再做校订与修复
    if (job.cancelled) break;

    // 二次校订
    if (twoPass && items.length) {
      try {
        const reviewPayload = {
          targetLanguage: targetLabel,
          sourceLanguage: job.sourceLang || 'auto',
          glossary,
          segments: batch.map((s) => ({
            id: s.id,
            source: s.text.slice(0, 2000),
            translation: job.translations.get(s.id) || ''
          }))
        };
        const second = await chat({
          messages: [
            { role: 'system', content: SYSTEM_REVIEW },
            { role: 'user', content: JSON.stringify(reviewPayload) }
          ],
          jsonMode: true
        });
        for (const item of parseItems(second.text).map(normalizeItem).filter(Boolean)) {
          const current = job.translations.get(item.id);
          if (current && item.text && item.text !== current) job.translations.set(item.id, item.text);
        }
      } catch (err) {
        if (hooks.onWarn) hooks.onWarn('二次校订跳过：' + err.message);
      }
    }

    // 本地质检 + 自动修复
    const flagged = [];
    for (const seg of batch) {
      const trans = job.translations.get(seg.id);
      if (!trans) continue;
      const found = checkSegment({
        orig: seg.text,
        trans,
        glossary,
        targetLang: job.targetLang,
        numbersMustMatch: settings.translation ? settings.translation.numbersMustMatch !== false : true
      });
      if (found.length) {
        issues.set(seg.id, found);
        flagged.push({ id: seg.id, source: seg.text.slice(0, 2000), translation: trans, issues: found });
      }
    }

    if (autoRepair && flagged.length) {
      try {
        const repaired = await chat({
          messages: [
            { role: 'system', content: SYSTEM_REPAIR },
            { role: 'user', content: JSON.stringify({ targetLanguage: targetLabel, items: flagged }) }
          ],
          jsonMode: true
        });
        for (const item of parseItems(repaired.text).map(normalizeItem).filter(Boolean)) {
          if (!job.translations.has(item.id)) continue;
          const recheck = checkSegment({
            orig: (job.segments.find((s) => s.id === item.id) || {}).text || '',
            trans: item.text,
            glossary,
            targetLang: job.targetLang,
            numbersMustMatch: settings.translation ? settings.translation.numbersMustMatch !== false : true
          });
          const before = (issues.get(item.id) || []).length;
          if (recheck.length < before) {
            job.translations.set(item.id, item.text);
            if (recheck.length) issues.set(item.id, recheck);
            else issues.delete(item.id);
          }
        }
      } catch (err) {
        if (hooks.onWarn) hooks.onWarn('自动修复跳过：' + err.message);
      }
    }

    done += batch.length;
    const itemsOut = batch
      .map((s) => ({ id: s.id, text: job.translations.get(s.id) || '', start: s.start, end: s.end }))
      .filter((s) => s.text);
    if (hooks.onBatch) hooks.onBatch(itemsOut, done, total, 'translate');
    if (hooks.onIssues) hooks.onIssues(issues);
  }

  return { done, total, issues };
}

/** 单条重译（面板里点「重新翻译」时使用）。 */
export async function translateOne(job, seg, instruction) {
  const targetLabel = langLabel(job.targetLang);
  const glossary = job.settings.translation && job.settings.translation.glossaryEnabled ? job.settings.glossary || [] : [];
  const user = JSON.stringify({
    targetLanguage: targetLabel,
    glossary,
    instruction: instruction || '在不改变原意的前提下重新翻译，使表达更自然准确。',
    segments: [{ id: seg.id, source: seg.text }]
  });
  const res = await chat({
    messages: [
      { role: 'system', content: SYSTEM_TRANSLATE },
      { role: 'user', content: user }
    ],
    jsonMode: true
  });
  const items = parseItems(res.text).map(normalizeItem).filter(Boolean);
  const hit = items.find((i) => i.id === seg.id);
  return hit ? hit.text : '';
}

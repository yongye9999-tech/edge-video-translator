// YouTube 字幕轨获取与解析（在 background 中运行，避免页面跨域限制）。

export async function fetchCaptionBody(url) {
  const res = await fetch(url, { credentials: 'include' });
  if (!res.ok) {
    throw new Error('字幕抓取失败 HTTP ' + res.status);
  }
  return await res.text();
}

function stripTags(text) {
  return String(text || '')
    .replace(/<[^>]*>/g, '')
    .replace(/&amp;/g, '&')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
    .replace(/&nbsp;/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

export function parseJson3(payload) {
  const events = (payload && payload.events) || [];
  const out = [];
  for (const ev of events) {
    if (!ev || !ev.segs) continue;
    const text = stripTags(ev.segs.map((s) => s.utf8 || '').join(''));
    if (!text) continue;
    const start = (ev.tStartMs || 0) / 1000;
    const dur = (ev.dDurationMs || 0) / 1000;
    out.push({ start, end: dur > 0 ? start + dur : start, text });
  }
  return out;
}

export function parseSrv3(xml) {
  const out = [];
  const re = /<text([^>]*)>([\s\S]*?)<\/text>/g;
  let m;
  while ((m = re.exec(xml))) {
    const attrs = m[1];
    const start = parseFloat((attrs.match(/start="([\d.]+)"/) || [])[1] || '0');
    const dur = parseFloat((attrs.match(/dur="([\d.]+)"/) || [])[1] || '0');
    const text = stripTags(m[2]);
    if (!text) continue;
    out.push({ start, end: dur > 0 ? start + dur : start + 1.5, text });
  }
  return out;
}

export function parseVtt(text) {
  const out = [];
  const blocks = String(text || '').split(/\r?\n\r?\n/);
  const toSec = (ts) => {
    const m = String(ts).trim().match(/(\d{1,2}):(\d{2}):(\d{2})[.,](\d{1,3})/);
    if (!m) return 0;
    return +m[1] * 3600 + +m[2] * 60 + +m[3] + +m[4] / 1000;
  };
  for (const block of blocks) {
    const lines = block.split(/\r?\n/).filter((l) => l.trim());
    if (!lines.length) continue;
    const idx = lines.findIndex((l) => l.includes('-->'));
    if (idx === -1) continue;
    const parts = lines[idx].split('-->');
    const content = stripTags(lines.slice(idx + 1).join(' '));
    if (!content) continue;
    out.push({ start: toSec(parts[0]), end: toSec(parts[1]), text: content });
  }
  return out;
}

export function parseCaptionPayload(raw) {
  const text = String(raw || '').trim();
  if (!text) return [];
  if (text.startsWith('{')) {
    try {
      const json = JSON.parse(text);
      const segs = parseJson3(json);
      if (segs.length) return segs;
    } catch (_) {
      // 落到其它格式
    }
  }
  if (text.startsWith('WEBVTT')) return parseVtt(text);
  if (text.includes('<transcript') || text.includes('<text')) return parseSrv3(text);
  const out = [];
  const lines = text.split(/\r?\n/);
  const re = /(\d{1,2}:)?(\d{1,2}:)?(\d{2})[.,](\d{1,3})\s*-->\s*(\d{1,2}:)?(\d{1,2}:)?(\d{2})[.,](\d{1,3})/;
  const toSec = (a, b, c, d) => (+a || 0) * 3600 + (+b || 0) * 60 + (+c || 0) + (+d || 0) / 1000;
  for (let i = 0; i < lines.length; i++) {
    const m = lines[i].match(re);
    if (!m) continue;
    const body = stripTags(lines.slice(i + 1).join(' '));
    if (!body) continue;
    out.push({ start: toSec(m[1], m[2], m[3], m[4]), end: toSec(m[5], m[6], m[7], m[8]), text: body });
  }
  return out;
}

/** 去掉自动字幕的滚动重复、合并过短片段、分配稳定 id。 */
export function normalizeSegments(raw) {
  const segs = (raw || [])
    .map((s) => ({
      start: Math.max(0, Number(s.start) || 0),
      end: Math.max(0, Number(s.end) || 0),
      text: String(s.text || '').replace(/\s+/g, ' ').trim()
    }))
    .filter((s) => s.text)
    .sort((a, b) => a.start - b.start);

  const out = [];
  for (const seg of segs) {
    if (!seg.end || seg.end <= seg.start) seg.end = seg.start + Math.max(1.2, seg.text.length * 0.08);
    const prev = out[out.length - 1];
    if (prev) {
      const minLen = Math.min(prev.text.length, seg.text.length);
      let overlap = 0;
      for (let k = Math.min(40, minLen); k >= 4; k--) {
        if (seg.text.slice(0, k) === prev.text.slice(-k)) {
          overlap = k;
          break;
        }
      }
      if (overlap > 0) {
        seg.text = seg.text.slice(overlap).trim();
        if (!seg.text) continue;
      }
      if (seg.start < prev.end - 0.15) seg.start = prev.end;
      if (seg.end <= seg.start) continue;
    }
    out.push(seg);
  }

  const merged = [];
  for (const seg of out) {
    const prev = merged[merged.length - 1];
    if (prev && seg.end - seg.start < 0.45 && seg.text.length < 12 && prev.text.length + seg.text.length < 90) {
      prev.text = (prev.text + ' ' + seg.text).trim();
      prev.end = seg.end;
      continue;
    }
    merged.push(seg);
  }

  // 自动字幕常把一句话切成多个半句（滚动字幕），直接翻译会得到半截译文。
  // 这里持续向后合并，直到缓冲区本身成句为止，保证译文是完整句。
  // 旧规则只在「缓冲区不足 40 字」或「下一条以句末标点结尾」时才合并，
  // 于是「这一句还没说完、下一句接着说」的长碎片会原样留下，译文被切在半句上。
  const MAX_MERGE_LEN = 140;
  const MERGE_GAP = 1.5; // 相邻字幕之间的最大间隔（秒）
  const ENDS_SENTENCE = /[.!?;:。！？；…]["')\]]*\s*$/;
  const stitched = [];
  let buf = null;
  for (const seg of merged) {
    if (!buf) {
      buf = { start: seg.start, end: seg.end, text: seg.text };
      continue;
    }
    const contiguous = seg.start - buf.end < MERGE_GAP;
    // 缓冲区还没成句就继续接下一条；已经成句（或太长）就断开
    const needMore = !ENDS_SENTENCE.test(buf.text) && buf.text.length < MAX_MERGE_LEN;
    if (contiguous && needMore) {
      buf.text = (buf.text + ' ' + seg.text).trim();
      buf.end = seg.end;
    } else {
      stitched.push(buf);
      buf = { start: seg.start, end: seg.end, text: seg.text };
    }
  }
  if (buf) stitched.push(buf);

  // 合并后的片段里往往还夹着多个句子：自动字幕常把一句话分两行写，
  // 而行尾不一定带标点。再按句末标点拆一次，保证每条译文都是完整句。
  const splitSegs = [];
  for (const seg of stitched) {
    const boundary = /([.!?。！？…]["')\]]*)\s+(?=[A-ZÀ-ÖØ-Þ"'(\[]|[\u4e00-\u9fff])/g;
    const parts = [];
    let last = 0;
    let m;
    while ((m = boundary.exec(seg.text))) {
      const cut = m.index + m[1].length;
      // 过短的片段多半是缩写（e.g. / Mr.），不作为断句点
      if (cut - last < 6) continue;
      const piece = seg.text.slice(last, cut).trim();
      if (piece) parts.push(piece);
      last = cut;
    }
    const rest = seg.text.slice(last).trim();
    if (rest) parts.push(rest);
    // 只有切出来的每句本身都成句时才拆。
    // 否则宁可保留合并后的大段——半截句子译出来也是半截译文。
    const everyPartComplete = parts.every((p) => /[.!?。！？…]["')\]]*\s*$/.test(p));
    if (parts.length <= 1 || !everyPartComplete) {
      splitSegs.push(seg);
      continue;
    }
    // 时间按各句长度比例分配，保证字幕不会错位太多
    const totalLen = parts.reduce((a, p) => a + p.length, 0) || 1;
    const span = Math.max(0.2, seg.end - seg.start);
    let cursor = seg.start;
    for (let i = 0; i < parts.length; i++) {
      const end = i === parts.length - 1 ? seg.end : cursor + (parts[i].length / totalLen) * span;
      splitSegs.push({ start: cursor, end: end, text: parts[i] });
      cursor = end;
    }
  }

  return splitSegs.map((s, i) => ({ id: 's' + (i + 1), start: s.start, end: s.end, text: s.text }));
}

export function withJson3(url) {
  if (!url) return url;
  if (/[?&]fmt=/.test(url)) return url;
  return url + (url.includes('?') ? '&' : '?') + 'fmt=json3';
}

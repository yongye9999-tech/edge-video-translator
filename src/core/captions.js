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
  // 这里把相邻片段合并到「句末标点」或「足够长度」为止，保证译文是完整句。
  const MIN_MERGE_LEN = 40;
  const MAX_MERGE_LEN = 140;
  const ENDS_SENTENCE = /[.!?;:。！？；…]["')\]]*\s*$/;
  const stitched = [];
  let buf = null;
  for (const seg of merged) {
    if (!buf) {
      buf = { start: seg.start, end: seg.end, text: seg.text };
      continue;
    }
    const contiguous = seg.start - buf.end < 0.8;
    const nextEnds = ENDS_SENTENCE.test(seg.text);
    const incomplete =
      !ENDS_SENTENCE.test(buf.text) &&
      (buf.text.length < MIN_MERGE_LEN || nextEnds) &&
      buf.text.length < MAX_MERGE_LEN;
    if (contiguous && incomplete) {
      buf.text = (buf.text + ' ' + seg.text).trim();
      buf.end = seg.end;
    } else {
      stitched.push(buf);
      buf = { start: seg.start, end: seg.end, text: seg.text };
    }
  }
  if (buf) stitched.push(buf);

  return stitched.map((s, i) => ({ id: 's' + (i + 1), start: s.start, end: s.end, text: s.text }));
}

export function withJson3(url) {
  if (!url) return url;
  if (/[?&]fmt=/.test(url)) return url;
  return url + (url.includes('?') ? '&' : '?') + 'fmt=json3';
}

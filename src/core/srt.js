// 字幕导出：SRT / VTT / 纯文本 / 双语 Markdown 学习笔记。

function pad(n, len) {
  return String(n).padStart(len || 2, '0');
}

export function formatTime(seconds, comma) {
  const s = Math.max(0, Number(seconds) || 0);
  const h = Math.floor(s / 3600);
  const m = Math.floor((s % 3600) / 60);
  const sec = Math.floor(s % 60);
  const ms = Math.round((s - Math.floor(s)) * 1000);
  const sep = comma === false ? '.' : ',';
  return pad(h) + ':' + pad(m) + ':' + pad(sec) + sep + pad(ms, 3);
}

export function toSrt(segments) {
  return segments
    .map((s, i) => {
      const head = (i + 1) + '\n' + formatTime(s.start) + ' --> ' + formatTime(s.end);
      const body = s.translated && s.original ? s.original + '\n' + s.translated : s.translated || s.original || '';
      return head + '\n' + body + '\n';
    })
    .join('\n');
}

export function toVtt(segments) {
  const body = segments
    .map((s) => {
      const text = s.translated && s.original ? s.original + '\n' + s.translated : s.translated || s.original || '';
      return formatTime(s.start, false) + ' --> ' + formatTime(s.end, false) + '\n' + text + '\n';
    })
    .join('\n');
  return 'WEBVTT\n\n' + body;
}

export function toPlainText(segments) {
  return segments
    .map((s) => {
      const body = s.translated && s.original ? s.original + ' | ' + s.translated : s.translated || s.original || '';
      return '[' + formatTime(s.start).slice(0, 8) + '] ' + body;
    })
    .join('\n');
}

// ---- 导入：解析本地字幕文件 ----
function parseTimestamp(ts) {
  const m = String(ts || '').trim().match(/(\d{1,3}):(\d{2}):(\d{2})(?:[.,](\d{1,3}))?/) || String(ts || '').trim().match(/(\d{1,3}):(\d{2})(?:[.,](\d{1,3}))?/);
  if (!m) return 0;
  if (m.length >= 5) {
    return +m[1] * 3600 + +m[2] * 60 + +m[3] + (m[4] ? +String(m[4]).padEnd(3, '0') / 1000 : 0);
  }
  return +m[1] * 60 + +m[2] + (m[3] ? +String(m[3]).padEnd(3, '0') / 1000 : 0);
}

export function parseSrt(text) {
  const out = [];
  const blocks = String(text || '').split(/\r?\n\r?\n/);
  for (const block of blocks) {
    const lines = block.split(/\r?\n/).filter((l) => l.trim());
    if (!lines.length) continue;
    const idx = lines.findIndex((l) => l.includes('-->'));
    if (idx === -1) continue;
    const parts = lines[idx].split('-->');
    const body = lines.slice(idx + 1).join(' ').trim();
    if (!body) continue;
    out.push({ start: parseTimestamp(parts[0]), end: parseTimestamp(parts[1]), text: body });
  }
  return out;
}

export function parseVttFile(text) {
  const out = [];
  const blocks = String(text || '').split(/\r?\n\r?\n/);
  for (const block of blocks) {
    const lines = block.split(/\r?\n/).filter((l) => l.trim());
    const idx = lines.findIndex((l) => l.includes('-->'));
    if (idx === -1) continue;
    const parts = lines[idx].split('-->');
    const body = lines.slice(idx + 1).join(' ').replace(/<[^>]*>/g, '').trim();
    if (!body) continue;
    out.push({ start: parseTimestamp(parts[0]), end: parseTimestamp(parts[1]), text: body });
  }
  return out;
}

export function parsePlainText(text, secondsPerLine) {
  const step = secondsPerLine || 4;
  const out = [];
  String(text || '')
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter(Boolean)
    .forEach((line, i) => {
      out.push({ start: i * step, end: i * step + step, text: line });
    });
  return out;
}

export function parseSubtitleFile(text, format) {
  const fmt = (format || 'auto').toLowerCase();
  if (fmt === 'srt') return parseSrt(text);
  if (fmt === 'vtt') return parseVttFile(text);
  if (fmt === 'txt') return parsePlainText(text);
  const head = String(text || '').trim();
  if (head.startsWith('WEBVTT')) return parseVttFile(text);
  if (/\d{1,3}:\d{2}:\d{2}[.,]\d{1,3}\s*-->/.test(head) || /\d{1,2}:\d{2}[.,]\d{1,3}\s*-->/.test(head)) return parseSrt(text);
  return parsePlainText(text);
}

export function toMarkdown(segments, title) {
  const lines = [];
  if (title) lines.push('# ' + title, '');
  lines.push('> 由「智译视频」扩展导出的双语学习笔记', '');
  for (const s of segments) {
    lines.push('**[' + formatTime(s.start).slice(0, 8) + ']** ' + (s.original || ''));
    if (s.translated) lines.push('- ' + s.translated);
    lines.push('');
  }
  return lines.join('\n');
}

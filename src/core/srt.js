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

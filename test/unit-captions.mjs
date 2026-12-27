// 单元测试：字幕归一化（滚动去重 / 断句合并）与导入解析
import { normalizeSegments, parseCaptionPayload } from '../src/core/captions.js';
import { parseSubtitleFile } from '../src/core/srt.js';

let failed = 0;
function check(name, ok, detail) {
  if (!ok) failed++;
  console.log((ok ? '  PASS  ' : '  FAIL  ') + name + (detail ? ' — ' + detail : ''));
}

/* 1. 滚动字幕去重：下一条以上一条的结尾开头 */
{
  const segs = normalizeSegments([
    { start: 0, end: 2, text: 'this is a volume' },
    { start: 2, end: 4, text: 'volume profile and this' }
  ]);
  const text = segs.map((s) => s.text).join(' | ');
  check('滚动重复片段被去重', text.indexOf('volume profile') !== -1 && text.indexOf('volume volume') === -1, text);
}

/* 2. 断句合并：无句末标点且不足 40 字符的相邻片段合并 */
{
  const segs = normalizeSegments([
    { start: 0, end: 2, text: 'going to drastically improve your' },
    { start: 2, end: 4, text: 'day trading volume profiles are' },
    { start: 4, end: 6, text: 'the core of everything.' }
  ]);
  check('滚动半句被合并成完整句', segs.length === 1, segs.length + ' 条：' + JSON.stringify(segs.map((s) => s.text)));
  check('合并后文本完整', segs[0] && segs[0].text.indexOf('everything.') !== -1, segs[0] ? segs[0].text : '');
  check('合并后时间轴覆盖全程', segs[0] && segs[0].start === 0 && segs[0].end === 6, segs[0] ? segs[0].start + '-' + segs[0].end : '');
}

/* 3. 已成句的片段不合并 */
{
  const segs = normalizeSegments([
    { start: 0, end: 3, text: 'A complete sentence.' },
    { start: 3, end: 6, text: 'Another complete sentence.' }
  ]);
  check('完整句不被合并', segs.length === 2, segs.length + ' 条');
}

/* 4. 数字与标点保留 */
{
  const segs = normalizeSegments([
    { start: 0, end: 3, text: 'A standard model has 80 layers and 12 attention heads per block.' }
  ]);
  check('原文数字完整保留', segs[0] && segs[0].text.indexOf('80') !== -1 && segs[0].text.indexOf('12') !== -1, segs[0] && segs[0].text);
}

/* 5. json3 解析 */
{
  const json = JSON.stringify({
    events: [{ tStartMs: 0, dDurationMs: 2500, segs: [{ utf8: 'hello ' }, { utf8: 'world' }] }]
  });
  const segs = normalizeSegments(parseCaptionPayload(json));
  check('json3 解析正常', segs.length === 1 && segs[0].text === 'hello world' && segs[0].end === 2.5, JSON.stringify(segs));
}

/* 6. SRT 导入解析 */
{
  const srt = '1\n00:00:01,000 --> 00:00:04,000\nfirst line\n\n2\n00:00:04,000 --> 00:00:07,500\nsecond line\n';
  const segs = parseSubtitleFile(srt, 'auto');
  check('SRT 导入解析正常', segs.length === 2 && segs[0].start === 1 && segs[1].end === 7.5, JSON.stringify(segs));
}

/* 7. 纯文本导入 */
{
  const segs = parseSubtitleFile('one\ntwo\nthree\n', 'auto');
  check('纯文本导入解析正常', segs.length === 3, segs.length + ' 行');
}

console.log(failed === 0 ? '\n单元测试全部通过' : '\n' + failed + ' 项失败');
process.exit(failed === 0 ? 0 : 1);

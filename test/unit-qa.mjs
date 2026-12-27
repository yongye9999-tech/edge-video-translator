// 单元测试：本地质检规则（数字 / 单位 / 未翻译 / 长度 / 术语表）
// 其中「10 minutes → 10分钟」是真实站点上出现过的误报，必须锁死。
import { checkSegment, extractNumbers } from '../src/core/qa.js';

let failed = 0;
function check(name, ok, detail) {
  if (!ok) failed++;
  console.log((ok ? '  PASS  ' : '  FAIL  ') + name + (detail ? ' — ' + detail : ''));
}

function issues(orig, trans, extra) {
  return checkSegment(Object.assign({ orig, trans, targetLang: 'zh-Hans' }, extra || {}));
}

/* 1. 真实站点误报回归：英文单位词被译成中文单位，不该报「数字缺失」 */
{
  const found = issues('Pasta takes 10 minutes to cook.', '煮意面需要10分钟。');
  check(
    '英文单位 minutes → 中文「分钟」不再误报',
    found.length === 0,
    found.map((f) => f.detail).join(' | ') || '无问题'
  );
}
{
  const found = issues('Building a site with Base44 also takes 10 minutes. I', '用Base44搭建一个网站也只需要10分钟。我');
  check('数字+单位的真实误报已消除', found.length === 0, found.map((f) => f.detail).join(' | ') || '无问题');
}
{
  const found = issues('. The pasta takes 10 minutes to prepare.', '。准备意面需要10分钟。');
  check('句首标点 + 单位场景无误报', found.length === 0, found.map((f) => f.detail).join(' | ') || '无问题');
}

/* 2. 中文数字写法也算对上 */
{
  const found = issues('takes 10 minutes', '需要十分钟');
  check('中文数字「十分钟」能对上原文的 10', found.length === 0, found.map((f) => f.detail).join(' | ') || '无问题');
}

/* 3. 真正的问题仍然要抓出来 */
{
  const found = issues('takes 10 minutes', '需要一点时间');
  check('数字真的丢了会报出来', found.some((f) => f.type === 'number'), found.map((f) => f.detail).join(' | '));
}
{
  const found = issues('takes 10 minutes', '需要 10');
  check('单位丢了会报出来', found.some((f) => f.type === 'unit'), found.map((f) => f.detail).join(' | '));
}
{
  const found = issues('A standard model has 80 layers and 12 attention heads per block.', '模型有很多层和注意力头。');
  check('数字缺失（80 / 12）会被报出来', found.filter((f) => f.type === 'number').length === 2, found.map((f) => f.detail).join(' | '));
}

/* 4. 常见单位与数量词 */
{
  check('百分号保留不报', issues('An 86% win rate with MACD?', 'MACD 胜率 86%？').length === 0);
  check('万亿 + token 不报', issues('cost scaled to 1.5 trillion tokens', '消耗了 1.5 万亿 个 token').length === 0);
  check('米 + 数字不报', issues('The track is 10 m long.', '这条赛道长 10 米。').length === 0);
  check('小时不报', issues('It takes 3 hours to render.', '渲染需要 3 小时。').length === 0);
  check('GB 不报', issues('The file is 2GB in size.', '文件大小是 2GB。').length === 0);
}

/* 5. 未翻译 / 长度 / 术语表仍生效 */
{
  const found = issues('This is a long English sentence that was never translated at all.', 'This is a long English sentence that was never translated at all.');
  check('未翻译会被抓出来', found.some((f) => f.type === 'untranslated'), found.map((f) => f.detail).join(' | '));
}
{
  const found = issues('The transformer architecture replaced recurrence in most systems.', '这种结构化模型在多数系统里取代了循环结构。', {
    glossary: [{ src: 'transformer', dst: 'Transformer 架构' }]
  });
  check(
    '术语表未使用会被抓出来',
    found.some((f) => f.type === 'glossary'),
    found.map((f) => f.detail).join(' | ')
  );
}
{
  const found = issues('The transformer architecture replaced recurrence in most systems.', 'Transformer 架构取代了大多数系统中的循环结构。', {
    glossary: [{ src: 'transformer', dst: 'Transformer 架构' }]
  });
  check('术语表正确使用时不再报', !found.some((f) => f.type === 'glossary'), found.map((f) => f.detail).join(' | ') || '无问题');
}

/* 5b. 真实站点误报回归（v1.0.13）：这两条在实机上被误标成「待确认」 */
{
  const found = issues(
    'That pullback is enough to take the fast average below the slow one.',
    '这次回调足以让快线跌到慢线下方。'
  );
  check(
    '英文→中文压缩比高的句子不再误报长度异常',
    found.length === 0,
    found.map((f) => f.detail).join(' | ') || '无问题'
  );
}
{
  const found = issues('MACD is \u22120.94.', 'MACD \u662f \u22120.94\u3002');
  check(
    '含专业缩写的短句不再误报「疑似未翻译」',
    found.length === 0,
    found.map((f) => f.detail).join(' | ') || '无问题'
  );
}
{
  // 原文用 Unicode 减号、译文用 ASCII 减号，归一化后应视为同一个数字
  const found = issues('The index fell to \u22125.', '指数跌到了 -5。');
  check(
    'Unicode 减号与 ASCII 减号视为同一个数字',
    !found.some((f) => f.type === 'number'),
    found.map((f) => f.detail).join(' | ') || '无问题'
  );
}

/* 5c. 真正该报的仍然要报 */
{
  // 译文基本是原文照抄，只夹了一个汉字
  const found = issues(
    'This is a long English sentence that was never translated at all.',
    '译 This is a long English sentence that was never translated at all.'
  );
  check(
    '只夹一个汉字的整段照抄仍会被判为未翻译',
    found.some((f) => f.type === 'untranslated'),
    found.map((f) => f.detail).join(' | ')
  );
}
{
  // 译文被截断得很短，仍然要报长度异常
  const found = issues(
    'The transformer architecture replaced recurrence in most modern systems.',
    '这种结构'
  );
  check(
    '译文被截断仍然会被判为长度异常',
    found.some((f) => f.type === 'length'),
    found.map((f) => f.detail).join(' | ')
  );
}

/* 5d. v1.0.14：实机出现的三个误报 */
{
  const found = issues(
    'watch 50,000 people trade over ten years',
    '观察5万人在十年间交易'
  );
  check(
    '原文 50,000 与译文「5万」认成同一个数字',
    !found.some((f) => f.type === 'number'),
    found.map((f) => f.detail).join(' | ') || '无问题'
  );
}
{
  // ASR 把「10-12」写成「1012」，译文写成「10 到 12」
  const found = issues(
    'I could devour 1012 hours every single day',
    '我每天可以花 10 到 12 个小时'
  );
  check(
    'ASR 的「1012」与译文的「10 到 12」认成同一个数',
    !found.some((f) => f.type === 'number'),
    found.map((f) => f.detail).join(' | ') || '无问题'
  );
}
{
  const found = issues(
    'the average bet is 7 pounds a point',
    '平均下注是每点7英镑'
  );
  check(
    'pounds 译成「英镑」不再报单位缺失',
    !found.some((f) => f.type === 'unit'),
    found.map((f) => f.detail).join(' | ') || '无问题'
  );
}
{
  // 整行唱词/音符，本来就没得译
  const found = issues(
    '\u266a \u266a \u266a AAAAY \u266a \u266a FONSI, \u266a \u266a D.Y. \u266a \u266a OHH OH NO OH NOOOO \u266a \u266a EYY EYY EH \u266a',
    '\u266a \u266a \u266a AAAAY \u266a \u266a FONSI，\u266a \u266a D.Y. \u266a \u266a OHH OH NO OH NOOOO \u266a \u266a EYY EYY EH \u266a'
  );
  check(
    '纯唱词行不再报「疑似未翻译」',
    !found.some((f) => f.type === 'untranslated'),
    found.map((f) => f.detail).join(' | ') || '无问题'
  );
}

/* 5e. v1.0.14：MIT 公开课上出现的误报 */
{
  const found = issues('So 2 times 3y is 6y, leaving 5y.', '2 乘以 3y 是 6y，剩下 5y。');
  check(
    'times 作乘号译成「乘以」不再报单位缺失',
    !found.some((f) => f.type === 'unit'),
    found.map((f) => f.detail).join(' | ') || '无问题'
  );
}
{
  const found = issues('x1, x2, x3, x4.', 'x1、x2、x3、x4。');
  check(
    '纯符号行（x1、x2）不再报「疑似未翻译」',
    !found.some((f) => f.type === 'untranslated'),
    found.map((f) => f.detail).join(' | ') || '无问题'
  );
}
{
  const found = issues('GILBERT STRANG: 2, thank you.', 'GILBERT STRANG：2，谢谢。');
  check(
    '说话人姓名 + 短句不再报长度异常',
    !found.some((f) => f.type === 'length'),
    found.map((f) => f.detail).join(' | ') || '无问题'
  );
}
{
  const found = issues('An 86% win rate with MACD?', 'MACD 胜率 86%？');
  check(
    '短句 + 百分号不再报长度异常',
    found.length === 0,
    found.map((f) => f.detail).join(' | ') || '无问题'
  );
}

/* 6. 抽取结果：数字与单位分开 */
{
  const r = extractNumbers('it takes 10 minutes and 2 hours');
  check('数字抽取正确', r.nums.has('10') && r.nums.has('2'), [...r.nums].join(','));
  check('单位抽取正确', r.units.some((u) => u.unit === 'minutes') && r.units.some((u) => u.unit === 'hours'), JSON.stringify(r.units));
}
{
  const r = extractNumbers('80 layers and 12 heads');
  check('普通名词不会被当成单位', r.units.length === 0, JSON.stringify(r.units));
}

if (failed) {
  console.log('\n质检单元测试失败 ' + failed + ' 项');
  process.exit(1);
}
console.log('质检单元测试全部通过');
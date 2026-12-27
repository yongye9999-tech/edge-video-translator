// 本地质检：数字一致性、未翻译、长度异常、术语表一致性。
// 纯本地规则，不消耗 API。
//
// 注意：数字与单位必须分开处理。
// 早期版本把「数字 + 单位首字母」当成一个整体去比对，例如把
// "10 minutes" 抽成 "10m"，再要求译文里出现字面量 "10m"，
// 于是中文译文「10分钟」被误判为「数字 10m 未出现」，
// 既污染侧栏的 ⚠ 标记，又会白白触发一次自动修复的模型调用。

// 注意：计数必须用带 g 的版本。
// 早期版本用 /[A-Za-z]/ 直接 match()，不带 g 时只会匹配到第一处，
// 导致 latinCount 恒为 1，「译文疑似未翻译」这条规则形同虚设。
const LATIN = /[A-Za-z]/;
const CJK = /[\u4e00-\u9fff]/;
const LATIN_ALL = /[A-Za-z]/g;
const CJK_ALL = /[\u4e00-\u9fff]/g;

// 英文单词序列：用来识别「译文是不是把原文照抄了一遍」
const WORD_RE = /[A-Za-z][A-Za-z'’-]*/g;

/**
 * 归一化数字写法。
 * 字幕里同一个数字可能出现成不同的字符：Unicode 减号（− U+2212）、
 * 全角数字与全角标点等等。不归一化就会把同一个数字当成两个不同的值，
 * 例如原文「−0.94」与译文「-0.94」会被判成「数字丢失」。
 */
function normalizeNumeric(text) {
  return String(text == null ? '' : text)
    .replace(/[\u2212\u2013\u2014\u2015\uFF0D]/g, '-')
    .replace(/[\uFF10-\uFF19]/g, function (c) {
      return String.fromCharCode(c.charCodeAt(0) - 0xfee0);
    })
    .replace(/\uFF0E/g, '.')
    .replace(/\uFF0C/g, ',');
}

/** 取英文单词序列（已转小写）。 */
function latinWords(text) {
  return (String(text || '').match(WORD_RE) || []).map(function (w) {
    return w.toLowerCase();
  });
}

/** 最长公共连续词序列长度：用来识别「译文基本是原文照抄」。 */
function longestSharedRun(a, b) {
  var best = 0;
  for (var i = 0; i < a.length; i++) {
    for (var j = 0; j < b.length; j++) {
      if (a[i] !== b[j]) continue;
      var k = 0;
      while (i + k < a.length && j + k < b.length && a[i + k] === b[j + k]) k++;
      if (k > best) best = k;
      if (best >= 6) return best;
    }
  }
  return best;
}

// 英文单位 → 译文里可能出现的几种中文写法（任一命中即视为已译出）
const UNIT_HINTS = {
  minutes: ['分钟', '分'],
  minute: ['分钟', '分'],
  min: ['分钟', '分'],
  seconds: ['秒'],
  second: ['秒'],
  sec: ['秒'],
  secs: ['秒'],
  hours: ['小时', '时'],
  hour: ['小时', '时'],
  hr: ['小时', '时'],
  hrs: ['小时', '时'],
  h: ['小时', '时'],
  days: ['天'],
  day: ['天'],
  weeks: ['周'],
  week: ['周'],
  months: ['个月', '月'],
  month: ['个月', '月'],
  years: ['年'],
  year: ['年'],
  trillion: ['万亿'],
  billion: ['十亿'],
  million: ['百万'],
  thousand: ['千'],
  dollars: ['美元', '块'],
  dollar: ['美元', '块'],
  usd: ['美元'],
  rmb: ['人民币', '元'],
  cny: ['人民币', '元'],
  kilograms: ['公斤', '千克'],
  kilogram: ['公斤', '千克'],
  kg: ['公斤', '千克', 'kg'],
  grams: ['克'],
  gram: ['克'],
  meters: ['米'],
  meter: ['米'],
  metres: ['米'],
  metre: ['米'],
  m: ['米', 'm'],
  kilometers: ['公里', '千米'],
  kilometer: ['公里', '千米'],
  kilometres: ['公里', '千米'],
  kilometre: ['公里', '千米'],
  km: ['公里', '千米', 'km'],
  centimeters: ['厘米'],
  centimeter: ['厘米'],
  centimetres: ['厘米'],
  centimetre: ['厘米'],
  cm: ['厘米', 'cm'],
  millimeters: ['毫米'],
  millimeter: ['毫米'],
  millimetres: ['毫米'],
  millimetre: ['毫米'],
  mm: ['毫米', 'mm'],
  inches: ['英寸'],
  inch: ['英寸'],
  pounds: ['磅', '英镑'],
  pound: ['磅', '英镑'],
  litres: ['升'],
  litre: ['升'],
  liters: ['升'],
  liter: ['升'],
  gallons: ['加仑'],
  gallon: ['加仑'],
  miles: ['英里'],
  mile: ['英里'],
  tons: ['吨'],
  tonne: ['吨'],
  tonnes: ['吨'],
  euro: ['欧元'],
  euros: ['欧元'],
  yen: ['日元'],
  lb: ['磅'],
  degrees: ['度'],
  degree: ['度'],
  times: ['倍', '乘以', '乘'],
  percent: ['百分之', '%'],
  percentage: ['百分之', '%']
};

// 单位候选：长的排在前面，避免把普通单词的首字母当成单位
const UNIT_WORDS = [
  'per\\s+cent',
  'percent(?:age)?',
  'minutes?',
  'seconds?',
  'hours?',
  'days?',
  'weeks?',
  'months?',
  'years?',
  'trillion',
  'billion',
  'million',
  'thousand',
  'kilograms?',
  'kilometres?',
  'kilometers?',
  'centimetres?',
  'centimeters?',
  'millimetres?',
  'millimeters?',
  'grams?',
  'metres?',
  'meters?',
  'inches',
  'pounds',
  'litres?',
  'liters?',
  'gallons?',
  'miles',
  'tons',
  'tonnes?',
  'euros?',
  'yen',
  'degrees?',
  'times?',
  'dollars?',
  'usd',
  'rmb',
  'cny',
  'eur',
  'jpy',
  'kg',
  'mg',
  'µg',
  'ns',
  'ms',
  'µs',
  'μs',
  'hz',
  'khz',
  'mhz',
  'ghz',
  'km',
  'cm',
  'mm',
  'ml',
  'gb',
  'mb',
  'tb',
  'kb',
  'kw',
  'mw',
  '[kmbtsgwvdh]',
  '%',
  '％',
  '°[CF]?',
  '倍',
  '万',
  '亿',
  '元',
  '美元',
  '年',
  '月',
  '天',
  '小时',
  '分钟',
  '秒',
  '度'
].join('|');

const UNIT_RE = new RegExp('^\\s*(' + UNIT_WORDS + ')(?![A-Za-z])', 'i');
const NUM_RE = /(\d+(?:[.,]\d+)*)/g;

// 中文数字（一百二十三）→ 阿拉伯数字，避免「十分钟」这类写法被误判
const CN_DIGIT = {
  〇: 0, 零: 0, 一: 1, 壹: 1, 二: 2, 两: 2, 贰: 2, 三: 3, 叁: 3, 四: 4, 肆: 4,
  五: 5, 伍: 5, 六: 6, 陆: 6, 七: 7, 柒: 7, 八: 8, 捌: 8, 九: 9, 玖: 9
};
const CN_UNIT = { 十: 10, 拾: 10, 百: 100, 佰: 100, 千: 1000, 仟: 1000 };
const CN_BIG = { 万: 10000, 萬: 10000, 亿: 100000000 };
const CN_NUM_RE = /[〇零一壹二两贰三叁四肆五伍六陆七柒八捌九玖十拾百佰千仟万萬亿]+/g;

// 「5万」「3亿」「2千」这类「数字 + 中文单位」。
// 原文写 50,000、译文写「5万」时，必须认成同一个数字，
// 否则会被判成「数字 50000 未出现在译文中」。
const MIXED_CN_RE = /(\d+(?:[.,]\d+)?)\s*([万萬亿億千])/g;
const MIXED_CN_UNIT = { '万': 10000, '萬': 10000, '亿': 100000000, '億': 100000000, '千': 1000 };

function chineseNumber(text) {
  let total = 0;
  let section = 0;
  let digit = 0;
  let seen = false;
  for (const ch of String(text || '')) {
    if (CN_DIGIT[ch] != null) {
      digit = CN_DIGIT[ch];
      seen = true;
      continue;
    }
    if (CN_UNIT[ch]) {
      section += (digit || 1) * CN_UNIT[ch];
      digit = 0;
      seen = true;
      continue;
    }
    if (CN_BIG[ch]) {
      total += (section + digit) * CN_BIG[ch];
      section = 0;
      digit = 0;
      seen = true;
      continue;
    }
    return null;
  }
  const value = total + section + digit;
  return seen && value > 0 ? String(value) : null;
}

/**
 * 抽取文本中的数字与「数字 + 单位」。
 * 返回 { nums: Set<string>, units: Array<{num,unit}> }，数字与单位分开存放。
 */
export function extractNumbers(text) {
  const nums = new Set();
  const units = [];
  const src = String(text || '');

  NUM_RE.lastIndex = 0;
  let m;
  while ((m = NUM_RE.exec(src))) {
    const num = m[1].replace(/,/g, '');
    nums.add(num);
    const rest = src.slice(m.index + m[0].length);
    const um = UNIT_RE.exec(rest);
    if (um) {
      units.push({ num, unit: um[1].toLowerCase() });
      NUM_RE.lastIndex = m.index + m[0].length + um[0].length;
    }
  }

  // 「数字 + 中文单位」优先，命中范围不再按纯中文数字解析
  const mixed = [];
  MIXED_CN_RE.lastIndex = 0;
  let mm;
  while ((mm = MIXED_CN_RE.exec(src))) {
    const base = Number(mm[1].replace(/,/g, ''));
    const factor = MIXED_CN_UNIT[mm[2]] || 1;
    if (base > 0 && isFinite(base)) {
      nums.add(String(Math.round(base * factor)));
      mixed.push([mm.index, mm.index + mm[0].length]);
    }
  }

  CN_NUM_RE.lastIndex = 0;
  let cm;
  while ((cm = CN_NUM_RE.exec(src))) {
    let covered = false;
    for (let i = 0; i < mixed.length; i++) {
      if (cm.index >= mixed[i][0] && cm.index < mixed[i][1]) {
        covered = true;
        break;
      }
    }
    if (covered) continue;
    const value = chineseNumber(cm[0]);
    if (value) nums.add(value);
  }

  return { nums, units };
}

/** 单位是否在译文里出现过（原文写法或常见中文写法都算）。 */
function unitPresent(unit, target, lowerTarget) {
  if (lowerTarget.indexOf(unit) !== -1) return true;
  const hints = UNIT_HINTS[unit];
  if (!hints) return true; // 没有对应译法的单位不做要求
  for (const hint of hints) {
    if (target.indexOf(hint) !== -1) return true;
    if (lowerTarget.indexOf(hint.toLowerCase()) !== -1) return true;
  }
  return false;
}

export function checkSegment({ orig, trans, glossary, targetLang, numbersMustMatch = true }) {
  const issues = [];
  const source = normalizeNumeric(orig || '');
  const target = normalizeNumeric((trans || '').trim());

  if (!target) {
    issues.push({ type: 'empty', severity: 'high', detail: '译文为空' });
    return issues;
  }

  if (numbersMustMatch) {
    const src = extractNumbers(source);
    const dst = extractNumbers(target);
    const lowerTarget = target.toLowerCase();
    // 数字必须逐个对上（译文写成中文数字、写成「5万」也算对上）。
    // ASR 字幕常把「10-12」写成「1012」，译文写成「10 到 12」，
    // 只要把一边的数字按顺序拼起来等于另一边的数字，就当成同一个数。
    const srcList = [...src.nums];
    const dstList = [...dst.nums];
    const srcJoined = srcList.join('');
    const dstJoined = dstList.join('');
    const missing = srcList.filter(function (n) {
      return !dst.nums.has(n);
    });
    if (missing.length) {
      const srcMulti = srcList.length >= 2;
      const dstMulti = dstList.length >= 2;
      // 「10-12」被写成「1012」这类情况：把一边的数字按顺序拼起来，
      // 正好等于另一边的那个数字，就当成同一个数。
      const sameByJoin =
        (srcMulti && dstMulti && srcJoined === dstJoined) ||
        (dstMulti && srcList.length === 1 && dstJoined === srcList[0]) ||
        (srcMulti && dstList.length === 1 && srcJoined === dstList[0]);
      if (!sameByJoin) {
        for (const n of missing) {
          issues.push({ type: 'number', severity: 'high', detail: '数字 ' + n + ' 未出现在译文中' });
        }
      }
    }
    // 单位做宽松校验：原文写法或常见中文写法出现即可
    for (const u of src.units) {
      if (!unitPresent(u.unit, target, lowerTarget)) {
        issues.push({ type: 'unit', severity: 'medium', detail: '单位「' + u.unit + '」可能未翻译' });
      }
    }
  }

  const cjkCount = (target.match(CJK_ALL) || []).length;
  const latinCount = (target.match(LATIN_ALL) || []).length;
  const wantsChinese = (targetLang || '').startsWith('zh');
  if (wantsChinese && LATIN.test(source) && target.length > 6) {
    // 旧规则只看「汉字少于 2 个 + 拉丁字母多于 3 个」，
    // 于是 "MACD is −0.94." → "MACD 是 −0.94。" 这种专业缩写句被误判成未翻译
    // （MACD 本身就是 4 个字母）。现在改成看「是不是把英文整段照抄了」。
    const rawWords = String(source).match(WORD_RE) || [];
    const srcWords = rawWords.map(function (w) {
      return w.toLowerCase();
    });
    const dstWords = latinWords(target);
    const run = longestSharedRun(srcWords, dstWords);
    // 原文得是「有实词的句子」才谈得上没翻译：
    // 整行唱词、人名缩写、数学符号（x1、x2）、说话人姓名（"GILBERT STRANG:"）
    // 本来就没有可译的内容，不该被判成未翻译。
    const plainWords = rawWords.filter(function (w) {
      return /[a-z]/.test(w) && /[A-Za-z]{3,}/.test(w);
    }).length;
    const allLatin = cjkCount === 0 && latinCount >= 3;
    const mostlyCopied = cjkCount <= 1 && run >= 6 && latinCount >= 8;
    if (plainWords >= 2 && (allLatin || mostlyCopied)) {
      issues.push({ type: 'untranslated', severity: 'high', detail: '译文疑似未翻译' });
    }
  }

  const srcLen = source.trim().length;
  const dstLen = target.length;
  // 全大写的词多半是人名/缩写（GILBERT STRANG、MACD），
  // 一两个字母的词（An、a、is）也基本不承载内容，都不参与长度估算。
  const srcWordCount = (String(source).match(WORD_RE) || []).filter(function (w) {
    return /[a-z]/.test(w) && /[A-Za-z]{3,}/.test(w);
  }).length;
  const dstCjk = (target.match(CJK_ALL) || []).length;
  const cjkTarget = /^(zh|ja)/i.test(targetLang || '');
  let lengthIssue = null;
  if (cjkTarget && srcWordCount >= 4 && dstCjk >= srcWordCount * 0.5) {
    // 英文→中文：中文长度 ≈ 英文词数 × 1.5。
    // 用原始字符数比值非常不准——"That pullback is enough to take the fast average
    // below the slow one." 只有 16 个中文字符，但 16/68 = 0.235，
    // 会被 0.25 的阈值误判成「译文过短」。
    const expected = Math.max(4, srcWordCount * 1.5);
    if (dstCjk < expected * 0.45) {
      lengthIssue = '译文长度偏短（' + dstCjk + '/' + Math.round(expected) + ' 汉字）';
    } else if (dstCjk > expected * 2.8) {
      lengthIssue = '译文长度偏长（' + dstCjk + '/' + Math.round(expected) + ' 汉字）';
    }
  } else if (srcLen > 12 && (dstLen < srcLen * 0.25 || dstLen > srcLen * 2.6)) {
    lengthIssue = '译文长度比例异常（' + dstLen + '/' + srcLen + '）';
  }
  if (lengthIssue) {
    issues.push({ type: 'length', severity: 'medium', detail: lengthIssue });
  }

  for (const g of glossary || []) {
    if (!g || !g.src || !g.dst) continue;
    if (source.toLowerCase().includes(String(g.src).toLowerCase())) {
      if (!target.includes(g.dst)) {
        issues.push({
          type: 'glossary',
          severity: 'medium',
          detail: '术语「' + g.src + '」未使用指定译法「' + g.dst + '」'
        });
      }
    }
  }

  return issues;
}
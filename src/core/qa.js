// 本地质检：数字一致性、未翻译、长度异常、术语表一致性。
// 纯本地规则，不消耗 API。

const LATIN = /[A-Za-z]/;
const CJK = /[\u4e00-\u9fff]/;

export function extractNumbers(text) {
  const set = new Set();
  const re = /(\d+(?:[.,]\d+)*)\s*(%|％|percent|per cent|k|m|b|t|g|kg|mg|µg|ms|ns|s|m|h|hz|khz|mhz|ghz|usd|rmb|cny|eur|jpy|倍|万|亿|元|美元|年|月|天|小时|分钟|秒|度)?/gi;
  let m;
  while ((m = re.exec(text || ''))) {
    const num = m[1].replace(/,/g, '');
    set.add(num);
    if (m[2]) set.add(num + m[2].toLowerCase());
  }
  return set;
}

export function checkSegment({ orig, trans, glossary, targetLang, numbersMustMatch = true }) {
  const issues = [];
  const source = orig || '';
  const target = (trans || '').trim();

  if (!target) {
    issues.push({ type: 'empty', severity: 'high', detail: '译文为空' });
    return issues;
  }

  if (numbersMustMatch) {
    const srcNums = extractNumbers(source);
    const dstNums = extractNumbers(target);
    for (const n of srcNums) {
      if (!dstNums.has(n)) {
        issues.push({ type: 'number', severity: 'high', detail: '数字 ' + n + ' 未出现在译文中' });
      }
    }
  }

  const cjkCount = (target.match(CJK) || []).length;
  const latinCount = (target.match(LATIN) || []).length;
  const wantsChinese = (targetLang || '').startsWith('zh');
  if (wantsChinese && LATIN.test(source) && cjkCount < 2 && latinCount > 3 && target.length > 6) {
    issues.push({ type: 'untranslated', severity: 'high', detail: '译文疑似未翻译' });
  }

  const srcLen = source.trim().length;
  const dstLen = target.length;
  if (srcLen > 12 && (dstLen < srcLen * 0.25 || dstLen > srcLen * 2.6)) {
    issues.push({
      type: 'length',
      severity: 'medium',
      detail: '译文长度比例异常（' + dstLen + '/' + srcLen + '）'
    });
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

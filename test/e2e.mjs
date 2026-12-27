// 端到端验收：本地 Chrome 加载扩展 → 抓字幕 → 翻译 → 质检 → 渲染 → 导出。
import { createRequire } from 'node:module';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { startServer, chatRequests, counters } from './mock-server.mjs';

const require = createRequire(import.meta.url);
let chromium;
try {
  ({ chromium } = require('playwright'));
} catch (_) {
  ({ chromium } = require('/usr/local/lib/node_modules/playwright'));
}

const here = path.dirname(fileURLToPath(import.meta.url));
const EXT = process.env.EXTENSION_DIR ? path.resolve(process.env.EXTENSION_DIR) : path.resolve(here, '..');
const PORT = 8443;
const SHOTS = path.join(here, 'artifacts');
fs.mkdirSync(SHOTS, { recursive: true });

const results = [];
function check(name, ok, detail) {
  results.push({ name, ok: !!ok, detail: detail || '' });
  console.log((ok ? '  PASS  ' : '  FAIL  ') + name + (detail ? ' — ' + detail : ''));
}

const SETTINGS = {
  provider: {
    preset: 'custom',
    baseUrl: 'https://www.youtube.com/v1',
    apiKey: 'test-key',
    translateModel: 'mock-model',
    asrModel: 'whisper-1',
    temperature: 0.2,
    timeoutSec: 60
  },
  target: { lang: 'zh-Hans', autoTranslate: true },
  translation: {
    batchSize: 4,
    contextTurns: 4,
    twoPass: false,
    autoRepair: true,
    numbersMustMatch: true,
    glossaryEnabled: true
  },
  glossary: [{ src: 'transformer', dst: 'Transformer 架构' }],
  subtitle: {
    mode: 'bilingual',
    fontSize: 22,
    lineHeight: 1.45,
    position: 'bottom',
    bottomOffset: 78,
    maxWidth: 76,
    bgOpacity: 0.5,
    karaoke: true,
    highlightColor: '#ffd54f',
    originalColor: '#d7d7d7',
    translatedColor: '#ffffff',
    shadow: true,
    hideYouTubeCaption: true
  }
};

const server = await startServer(PORT);
const profileDir = path.join(here, '.profile');
fs.rmSync(profileDir, { recursive: true, force: true });
const chromePath = process.env.CHROME_PATH || (fs.existsSync('/usr/local/bin/chromium') ? '/usr/local/bin/chromium' : undefined);
const context = await chromium.launchPersistentContext(profileDir, {
  headless: true,
  executablePath: chromePath,
  acceptDownloads: true,
  args: [
    '--disable-extensions-except=' + EXT,
    '--load-extension=' + EXT,
    '--host-resolver-rules=MAP www.youtube.com 127.0.0.1:' + PORT,
    '--ignore-certificate-errors',
    '--no-sandbox',
    '--disable-dev-shm-usage',
    '--autoplay-policy=no-user-gesture-required'
  ]
});

let sw = context.serviceWorkers()[0];
if (!sw) sw = await context.waitForEvent('serviceworker', { timeout: 20000 });
check('扩展 Service Worker 已加载', !!sw, sw ? sw.url().split('/').pop() : '');

await sw.evaluate(async (settings) => {
  await chrome.storage.local.set({ 'vt.settings': settings });
}, SETTINGS);

const page = await context.newPage();
const pageErrors = [];
page.on('pageerror', (err) => pageErrors.push(String(err)));
page.on('console', (msg) => {
  if (msg.type() === 'error') pageErrors.push('console: ' + msg.text());
});

await page.goto('https://www.youtube.com/watch?v=TESTVID', { waitUntil: 'domcontentloaded' });

// 1. 内容脚本注入
let injected = true;
try {
  await page.waitForSelector('#vt-overlay', { timeout: 15000 });
} catch (_) {
  injected = false;
}
check('内容脚本已注入播放器', injected);

// 2. 字幕轨抓取
await page.waitForFunction(() => document.querySelectorAll('#vt-overlay').length > 0, { timeout: 10000 });

// 3. 翻译完成
let translated = true;
try {
  await page.waitForFunction(
    () => (document.querySelector('#vt-overlay .vt-badge')?.textContent || '').includes('已就绪'),
    { timeout: 40000 }
  );
} catch (_) {
  translated = false;
}
check('翻译任务完成（徽标提示就绪）', translated);

// 4. 翻译请求携带上下文与术语表
const hasContext = chatRequests.some((r) => Array.isArray(r.user.context) && r.user.context.some((c) => c.translation));
const hasGlossary = chatRequests.some((r) => Array.isArray(r.user.glossary) && r.user.glossary.length === 1);
const repairCalled = chatRequests.some((r) => r.system.includes('字幕修正助手'));
check('第二批请求带上了前文上下文与译文', hasContext);
check('翻译请求携带术语表', hasGlossary);
check('数字不一致触发自动修复流程', repairCalled);

// 同一个视频不能被翻译两遍（真实站点上 yt-navigate-finish 与 yt-page-data-updated 会连着触发）
const mainSegmentIds = [];
for (const r of chatRequests) {
  if (r.system.includes('字幕修正助手') || r.system.includes('字幕校对员')) continue;
  for (const seg of r.user.segments || []) mainSegmentIds.push(seg.id);
}
const duplicatedIds = mainSegmentIds.filter((id, i) => mainSegmentIds.indexOf(id) !== i);
check(
  '同一个视频不会被重复翻译（避免 API 费用翻倍）',
  duplicatedIds.length === 0,
  duplicatedIds.length ? '重复段 id: ' + [...new Set(duplicatedIds)].join(',') : '翻译请求 ' + mainSegmentIds.length + ' 段，无重复'
);

// 5. 渲染：跳到第 3 句（6-9s）检查双语字幕
await page.evaluate(() => {
  const v = document.querySelector('#movie_player video');
  v.currentTime = 7;
});
await page.waitForTimeout(800);
const overlay = await page.evaluate(() => ({
  orig: document.querySelector('#vt-overlay .vt-orig')?.textContent || '',
  trans: document.querySelector('#vt-overlay .vt-trans')?.textContent || '',
  hl: document.querySelectorAll('#vt-overlay .vt-hl').length
}));
check('播放器上显示原文', overlay.orig.includes('standard model has 80 layers'), overlay.orig.slice(0, 40));
check('播放器上显示译文', overlay.trans.startsWith('译文：'), overlay.trans.slice(0, 40));
check('译文渲染未丢空格', !/[A-Za-z][A-Za-z]{3,}[\u4e00-\u9fff]/.test(overlay.trans.replace(/\s/g, '')) || /\s/.test(overlay.trans), overlay.trans.slice(0, 46));
check('逐词高亮生效', overlay.hl > 0, overlay.hl + ' 个高亮片段');

// 6. 术语表替换
const glossaryUsed = chatRequests.some((r) => JSON.stringify(r.user).includes('Transformer 架构'));
check('术语表译法进入译文', glossaryUsed);

// 7. 侧栏面板与质检标记
await page.evaluate(() => document.dispatchEvent(new CustomEvent('vt:cmd', { detail: { cmd: 'panel' } })));
await page.waitForTimeout(600);
const panel = await page.evaluate(() => ({
  open: !!document.querySelector('#vt-panel.vt-open'),
  items: document.querySelectorAll('#vt-panel .vt-item').length,
  warns: document.querySelectorAll('#vt-panel .vt-warn:not([hidden])').length,
  translatedItems: document.querySelectorAll('#vt-panel .vt-item-trans').length
}));
check('字幕侧栏已打开', panel.open);
check('侧栏列出全部字幕句', panel.items === 10, panel.items + ' 条');
check('侧栏填入译文', panel.translatedItems === 10, panel.translatedItems + ' 条');
check('数字缺失句被标记为待确认', panel.warns >= 1, panel.warns + ' 条标记');

// 8. 导出 SRT
const downloadPromise = page.waitForEvent('download', { timeout: 15000 }).catch(() => null);
await page.evaluate(() => document.dispatchEvent(new CustomEvent('vt:cmd', { detail: { cmd: 'export:srt' } })));
const download = await downloadPromise;
let srt = '';
if (download) {
  const target = path.join(SHOTS, 'subtitle.srt');
  await download.saveAs(target);
  srt = fs.readFileSync(target, 'utf8');
}
check('导出 SRT 成功', srt.includes('-->') && srt.includes('译文：'), (srt.match(/\n\d+\n/g) || []).length + ' 条字幕');

check(
  '字幕通过带 PoToken 的地址取到（与真实 YouTube 一致）',
  counters.lastTimedtextUrl && /[?&]pot=/.test(counters.lastTimedtextUrl),
  counters.lastTimedtextUrl || '(无请求)'
);

// 9. 页面无脚本错误
check('页面无未捕获脚本错误', pageErrors.length === 0, pageErrors.slice(0, 3).join(' | '));

// 10. 缓存命中：重看同一视频不再调用 API
const requestsBefore = chatRequests.length;
await page.reload({ waitUntil: 'domcontentloaded' });
await page.waitForSelector('#vt-overlay', { timeout: 15000 });
let cached = true;
try {
  await page.waitForFunction(
    () => (document.querySelector('#vt-overlay .vt-badge')?.textContent || '').includes('已就绪'),
    { timeout: 20000 }
  );
} catch (_) {
  cached = false;
}
const requestsAfter = chatRequests.length;
check('重看视频命中缓存（无新增 API 请求）', cached && requestsAfter === requestsBefore, '新增请求 ' + (requestsAfter - requestsBefore) + ' 条');

// 11. 页面内没有字幕轨时，回退到 innertube 官方接口
const requestsBefore2 = chatRequests.length;
const page2 = await context.newPage();
await page2.goto('https://www.youtube.com/watch?v=TESTVID2&scenario=innertube', { waitUntil: 'domcontentloaded' });
let fallbackOk = true;
try {
  await page2.waitForFunction(
    () => (document.querySelector('#vt-overlay .vt-badge')?.textContent || '').includes('已就绪'),
    { timeout: 40000 }
  );
} catch (_) {
  fallbackOk = false;
}
check('页面无字幕轨时回退到 innertube 接口', fallbackOk && counters.innertube > 0, 'innertube 调用 ' + counters.innertube + ' 次');
check('回退路径同样完成翻译', chatRequests.length - requestsBefore2 > 0, '新增翻译请求 ' + (chatRequests.length - requestsBefore2) + ' 条');
await page2.screenshot({ path: path.join(SHOTS, 'youtube-innertube-fallback.png') });
await page2.close();

// 12. 冷启动：字幕接口先返回空体，退避重试后仍能取到字幕
const page3 = await context.newPage();
await page3.goto('https://www.youtube.com/watch?v=LATEVID', { waitUntil: 'domcontentloaded' });
let lateOk = true;
try {
  await page3.waitForFunction(
    () => (document.querySelector('#vt-overlay .vt-badge')?.textContent || '').includes('已就绪'),
    { timeout: 45000 }
  );
} catch (_) {
  lateOk = false;
}
check(
  '字幕接口先返回空体时，退避重试后仍能取到字幕',
  lateOk && (counters.lateEmpty || 0) >= 2,
  '空体 ' + (counters.lateEmpty || 0) + ' 次，第 ' + (counters.lateTotal || 0) + ' 次拿到内容'
);
await page3.close();

// 13. 切换视频时，上一个视频的任务应停止（不再继续消耗额度）
const page4 = await context.newPage();
const slowCount = () =>
  chatRequests.filter((r) => JSON.stringify(r.user).indexOf('[SLOWVID]') !== -1).length;
await page4.goto('https://www.youtube.com/watch?v=SLOWVID', { waitUntil: 'domcontentloaded' });
await page4.waitForTimeout(2500);
await page4.goto('https://www.youtube.com/watch?v=TESTVID', { waitUntil: 'domcontentloaded' });
const slowAtSwitch = slowCount();
await page4.waitForTimeout(9000);
const slowLater = slowCount();
check(
  '切换视频后，上一个视频的翻译任务会停止',
  slowLater - slowAtSwitch <= 2,
  '切换后旧视频新增请求 ' + (slowLater - slowAtSwitch) + ' 条（共 ' + slowLater + ' 条）'
);
await page4.close();

// 14. 直播页没有字幕轨时必须快速给出结论，而不是一直挂在「读取字幕中…」
const page5 = await context.newPage();
const requestsBefore3 = chatRequests.length;
const liveT0 = Date.now();
await page5.goto('https://www.youtube.com/watch?v=LIVEVID&scenario=live', { waitUntil: 'domcontentloaded' });
let liveErr = false;
let liveBadgeText = '';
try {
  await page5.waitForFunction(
    () => {
      const b = document.querySelector('#vt-overlay .vt-badge');
      if (!b || b.hidden) return false;
      return (b.textContent || '').includes('没有可用的字幕轨');
    },
    { timeout: 45000 }
  );
  liveErr = true;
} catch (_) {
  liveBadgeText = await page5.evaluate(() => {
    const b = document.querySelector('#vt-overlay .vt-badge');
    return b ? b.textContent || '(空)' : '(无徽标)';
  });
}
const liveMs = Date.now() - liveT0;
check(
  '直播没有字幕轨时快速给出结论（不再挂死）',
  liveErr && liveMs < 40000,
  liveErr ? liveMs + ' ms 内提示' : '超时，徽标显示：' + liveBadgeText
);
check(
  '直播无字幕时不会调用翻译接口（不烧额度）',
  chatRequests.length === requestsBefore3,
  '新增请求 ' + (chatRequests.length - requestsBefore3) + ' 条'
);
await page5.close();

// 15. 页面上混进了别的视频（广告）的字幕请求时，不能抓错
const page6 = await context.newPage();
await page6.goto('https://www.youtube.com/watch?v=ADVVID&scenario=advideo', { waitUntil: 'domcontentloaded' });
let adOk = false;
let adSample = '';
try {
  await page6.waitForFunction(
    () => (document.querySelector('#vt-overlay .vt-badge')?.textContent || '').includes('已就绪'),
    { timeout: 40000 }
  );
  adOk = true;
  adSample = await page6.evaluate(() => document.querySelector('#vt-overlay .vt-trans')?.textContent || '');
} catch (_) {}
check(
  '页面上有广告字幕请求时不会抓错视频的字幕',
  adOk && adSample.indexOf('[AD]') === -1,
  adSample.slice(0, 50) || '(未就绪)'
);
await page6.close();

await page.screenshot({ path: path.join(SHOTS, 'youtube-bilingual.png') });
await page.evaluate(() => document.dispatchEvent(new CustomEvent('vt:cmd', { detail: { cmd: 'mode:translated' } })));
await page.waitForTimeout(400);
await page.screenshot({ path: path.join(SHOTS, 'youtube-translated.png') });
await page.evaluate(() => document.dispatchEvent(new CustomEvent('vt:cmd', { detail: { cmd: 'panel' } })));
await page.waitForTimeout(300);
await page.screenshot({ path: path.join(SHOTS, 'youtube-panel.png') });

await context.close();
server.close();

const failed = results.filter((r) => !r.ok);
console.log('\n' + (results.length - failed.length) + '/' + results.length + ' 项通过');
if (failed.length) {
  console.log('失败项：' + failed.map((f) => f.name).join('、'));
  process.exit(1);
}

// 本地 HTTPS mock：模拟 YouTube 页面 + 字幕轨接口 + OpenAI 兼容接口。
import http from 'node:http';
import https from 'node:https';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
const fixtures = path.join(here, 'fixtures');

export const chatRequests = [];
export const counters = { innertube: 0, timedtext: 0 };

const CAPTIONS = [
  { tStartMs: 0, dDurationMs: 3000, text: 'Welcome to the third lecture of our series on modern machine learning.' },
  { tStartMs: 3000, dDurationMs: 3000, text: 'Today we dive into the transformer architecture and why it replaced recurrence.' },
  { tStartMs: 6000, dDurationMs: 3000, text: 'A standard model has 80 layers and 12 attention heads per block.' },
  { tStartMs: 9000, dDurationMs: 3000, text: 'Training cost scaled to 1.5 trillion tokens for the largest run.' },
  { tStartMs: 12000, dDurationMs: 3000, text: 'Each attention head learns a different relation over the sequence.' },
  { tStartMs: 15000, dDurationMs: 3000, text: 'Residual connections keep gradients stable across 80 layers.' },
  { tStartMs: 18000, dDurationMs: 3000, text: 'The key insight is that attention is permutation invariant by design.' },
  { tStartMs: 21000, dDurationMs: 3000, text: 'Position embeddings restore the order that attention discards.' },
  { tStartMs: 24000, dDurationMs: 3000, text: 'In practice, 64 heads give more parallel paths than 12 heads.' },
  { tStartMs: 27000, dDurationMs: 3000, text: 'Next time we will benchmark attention against convolutional models.' }
];

function json3(videoId) {
  // SLOWVID 加个标记并多给几段，用来验证「切换视频后旧任务会被取消」
  const slow = videoId === 'SLOWVID';
  // ADVIDEO 是「广告视频」的字幕，用来验证扩展不会抓错视频的字幕
  const ad = videoId === 'ADVIDEO';
  const prefix = slow ? '[SLOWVID] ' : ad ? '[AD] ' : '';
  const rows = slow ? CAPTIONS.concat(CAPTIONS, CAPTIONS, CAPTIONS) : CAPTIONS;
  return JSON.stringify({
    events: rows.map((c, i) => ({
      tStartMs: c.tStartMs + (slow ? i * 1000 : 0),
      dDurationMs: c.dDurationMs,
      segs: [{ utf8: prefix + c.text }]
    }))
  });
}

const GLOSSARY = { transformer: 'Transformer 架构' };

function translateSource(text) {
  let out = '译文：' + text;
  if (/transformer/i.test(text)) {
    out = out.replace(/transformers?/gi, GLOSSARY.transformer);
  }
  return out;
}

function readJson(req) {
  return new Promise((resolve, reject) => {
    let raw = '';
    req.on('data', (chunk) => (raw += chunk));
    req.on('end', () => {
      try {
        resolve(JSON.parse(raw || '{}'));
      } catch (err) {
        reject(err);
      }
    });
  });
}

async function handleChat(req, res) {
  const body = await readJson(req);
  const system = (body.messages && body.messages[0] && body.messages[0].content) || '';
  let user = {};
  try {
    user = JSON.parse((body.messages && body.messages[1] && body.messages[1].content) || '{}');
  } catch (_) {
    user = {};
  }
  chatRequests.push({ system, user, model: body.model });
  // 加一点延迟，模拟真实模型接口的耗时：
  // 这样「重复启动」会在第一个任务还没结束时发生，才能验证去重是否生效。
  // SLOWVID 的请求再慢一些，用来验证「切换视频后旧任务会被取消」。
  const slow = JSON.stringify(user).indexOf('[SLOWVID]') !== -1;
  await new Promise(function (r) {
    setTimeout(r, slow ? 2000 : 150);
  });

  let items = [];
  if (system.includes('字幕修正助手')) {
    // 修复：把缺失的数字补回去，但故意让 s2 保持错误，用于验证质检标记
    for (const item of user.items || []) {
      const src = item.source || '';
      const num = (src.match(/\d+/g) || []).join(' ');
      let text = item.translation || '';
      if (item.id !== 's3' && num && !text.includes(num)) {
        text = text + '（' + num + '）';
      }
      items.push({ id: item.id, text });
    }
  } else if (system.includes('字幕校对员')) {
    for (const seg of user.segments || []) {
      items.push({ id: seg.id, text: seg.translation });
    }
  } else {
    for (const seg of user.segments || []) {
      let text = translateSource(seg.source);
      if (seg.id === 's3') {
        // 故意丢掉数字 80，触发数字一致性质检
        text = text.replace(/\d+/g, '');
      }
      items.push({ id: seg.id, text });
    }
  }

  const payload = {
    id: 'mock-' + chatRequests.length,
    object: 'chat.completion',
    choices: [{ index: 0, message: { role: 'assistant', content: JSON.stringify({ items }) }, finish_reason: 'stop' }],
    usage: { prompt_tokens: 100, completion_tokens: 100 }
  };
  res.writeHead(200, { 'Content-Type': 'application/json' });
  res.end(JSON.stringify(payload));
}

// 直播场景的播放器控件：CC 按钮处于「无法显示字幕」状态
const LIVE_MARKUP = [
  '<div class="ytp-live-badge">LIVE</div>',
  '<button class="ytp-subtitles-button ytp-button" aria-label="无法显示字幕 键盘快捷键 c" aria-pressed="false"><span class="ytp-subtitles-button-icon">CC</span></button>'
].join('\n');

const CAPTIONS_BLOCK = [
  "captions: {",
  "  playerCaptionsTracklistRenderer: {",
  "    captionTracks: [",
  "      { baseUrl: 'https://www.youtube.com/api/timedtext?v=__VID__&ei=E1&exp=xpe&xoaf=5&xowf=1&signature=SIGTEST&key=yt8&kind=manual&lang=en', name: { simpleText: 'English' }, languageCode: 'en', kind: 'manual' },",
  "      { baseUrl: 'https://www.youtube.com/api/timedtext?v=__VID__&ei=E1&exp=xpe&xoaf=5&xowf=1&signature=SIGTEST&key=yt8&kind=asr&lang=en', name: { simpleText: 'English (auto-generated)' }, languageCode: 'en', kind: 'asr' }",
  "    ]",
  "  }",
  "}"
].join('\n');

function serveStatic(req, res) {
  const url = new URL(req.url, 'https://www.youtube.com');
  if (url.pathname === '/' || url.pathname === '/watch') {
    const raw = fs.readFileSync(path.join(here, 'mock-youtube.html'), 'utf8');
    const videoId = url.searchParams.get('v') || 'TESTVID';
    const scenario = url.searchParams.get('scenario') || 'page';
    // scenario=innertube 时，页面里不带字幕轨，模拟「只有 innertube 接口能拿到」
    const block = scenario === 'innertube' ? '' : CAPTIONS_BLOCK.replace(/__VID__/g, videoId);
    let html = raw.replace('/*__CAPTIONS__*/', block);
    html = html.replace('/*__SCENARIO__*/', scenario);
    // scenario=live 时模拟「正在直播且这个直播没有字幕」：
    // 播放器显示「无法显示字幕」，也不会发出任何字幕请求
    if (scenario === 'live') {
      html = html.replace('class="html5-video-player"', 'class="html5-video-player ytp-live"');
    }
    html = html.replace('<!--__LIVE__-->', scenario === 'live' ? LIVE_MARKUP : '');
    res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
    res.end(html);
    return;
  }
  if (url.pathname === '/api/timedtext' && url.searchParams.get('type') === 'list') {
    counters.timedtext += 1;
    // LIVEVID 模拟「这个直播根本没有字幕轨」
    if ((url.searchParams.get('v') || '') === 'LIVEVID') {
      res.writeHead(200, { 'Content-Type': 'text/xml' });
      res.end('<?xml version="1.0" encoding="utf-8" ?><transcript></transcript>');
      return;
    }
    const xml =
      '<?xml version="1.0" encoding="utf-8" ?><transcript>' +
      '<track id="0" name="" lang_code="en" lang_original="English" lang_translated="English (auto-generated)" is_default="true" is_automatic="true"/>' +
      '</transcript>';
    res.writeHead(200, { 'Content-Type': 'text/xml' });
    res.end(xml);
    return;
  }
  if (url.pathname === '/api/timedtext') {
    counters.timedtext += 1;
    counters.lastTimedtextUrl = url.search;
    // 模拟 YouTube 的签名校验：带 signature 的地址一旦追加额外参数即失效
    if (url.searchParams.get('signature') && url.searchParams.get('fmt') && !url.searchParams.get('pot')) {
      res.writeHead(403, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ error: { message: 'signature mismatch' } }));
      return;
    }
    // 缺少 PoToken 一律返回 200 + 空 body（与真实 YouTube 行为一致）
    if (!url.searchParams.get('pot')) {
      res.writeHead(200, { 'Content-Type': 'text/html; charset=UTF-8' });
      res.end('');
      return;
    }
    // 模拟真实 YouTube 的冷启动行为：自动字幕/pot 尚未就绪时，
    // 同一条带 pot 的地址会先返回 200 + 空 body，稍后重试才有内容。
    if ((url.searchParams.get('v') || '') === 'LATEVID') {
      counters.lateTotal = (counters.lateTotal || 0) + 1;
      if (counters.lateTotal <= 2) {
        counters.lateEmpty = (counters.lateEmpty || 0) + 1;
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end('');
        return;
      }
    }
    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.end(json3(url.searchParams.get('v') || ''));
    return;
  }
  if (url.pathname === '/media/sample.mp4') {
    const file = path.join(fixtures, 'sample.mp4');
    const stat = fs.statSync(file);
    res.writeHead(200, {
      'Content-Type': 'video/mp4',
      'Content-Length': stat.size,
      'Accept-Ranges': 'bytes'
    });
    fs.createReadStream(file).pipe(res);
    return;
  }
  if (url.pathname === '/v1/models') {
    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ object: 'list', data: [{ id: 'mock-model' }, { id: 'mock-mini' }] }));
    return;
  }
  if (url.pathname === '/favicon.ico') {
    res.writeHead(204);
    res.end();
    return;
  }
  if (url.pathname === '/__requests') {
    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify(chatRequests));
    return;
  }
  res.writeHead(404, { 'Content-Type': 'text/plain' });
  res.end('not found');
}

export function startServer(port = 8443) {
  const server = https.createServer(
    {
      cert: fs.readFileSync(path.join(fixtures, 'cert.pem')),
      key: fs.readFileSync(path.join(fixtures, 'key.pem'))
    },
    (req, res) => {
      if (req.method === 'POST' && req.url.startsWith('/youtubei/v1/player')) {
        counters.innertube += 1;
        readJson(req)
          .then((body) => {
            const videoId = body.videoId || 'TESTVID';
            const payload = {
              videoDetails: { videoId: videoId, title: 'Mock Lecture (innertube)' },
              // LIVEVID 模拟「这个直播根本没有字幕轨」：innertube 也拿不到
              captions: videoId === 'LIVEVID' ? undefined : {
                playerCaptionsTracklistRenderer: {
                  captionTracks: [
                    {
                      baseUrl:
                        'https://www.youtube.com/api/timedtext?v=' + videoId + '&signature=SIGTEST&exp=xpe&key=yt8&kind=asr&lang=en',
                      name: { simpleText: 'English (auto-generated)' },
                      languageCode: 'en',
                      kind: 'asr'
                    }
                  ]
                }
              }
            };
            res.writeHead(200, { 'Content-Type': 'application/json' });
            res.end(JSON.stringify(payload));
          })
          .catch(() => {
            res.writeHead(400);
            res.end('bad request');
          });
        return;
      }
      if (req.method === 'POST' && req.url === '/v1/chat/completions') {
        handleChat(req, res).catch(() => {
          res.writeHead(500);
          res.end('mock error');
        });
        return;
      }
      serveStatic(req, res);
    }
  );
  return new Promise((resolve) => {
    server.listen(port, '127.0.0.1', () => resolve(server));
  });
}

if (process.argv[1] && process.argv[1].endsWith('mock-server.mjs')) {
  const port = Number(process.env.PORT || 443);
  startServer(port).then(() => {
    console.log('mock server on https://127.0.0.1:' + port);
  });
}

// 后台服务：页面探针、字幕抓取、LLM 代理、翻译任务调度、缓存、导出。

import { loadSettings, saveSettings, publicSettings } from '../core/settings.js';
import { chat, listModels, testConnection } from '../core/llm.js';
import { transcribeBytes } from '../core/asr.js';
import { fetchCaptionBody, parseCaptionPayload, normalizeSegments, withJson3 } from '../core/captions.js';
import { translateJob, translateOne } from '../core/translator.js';
import * as cache from '../core/cache.js';
import { toSrt, toVtt, toPlainText, toMarkdown } from '../core/srt.js';

// ---- 页面探针（注入到 MAIN world 读取页面自有数据）----
const PROBES = {
  playerResponse: function () {
    const r = window.ytInitialPlayerResponse;
    const tracks =
      (r &&
        r.captions &&
        r.captions.playerCaptionsTracklistRenderer &&
        r.captions.playerCaptionsTracklistRenderer.captionTracks) ||
      [];
    return {
      videoId: (r && r.videoDetails && r.videoDetails.videoId) || null,
      title: (r && r.videoDetails && r.videoDetails.title) || null,
      lengthSeconds: (r && r.videoDetails && r.videoDetails.lengthSeconds) || null,
      captionTracks: tracks.map(function (t) {
        const name =
          (t.name && (t.name.simpleText || (t.name.runs || []).map(function (x) { return x.text; }).join(''))) ||
          t.name ||
          '';
        return {
          baseUrl: t.baseUrl,
          name: name,
          languageCode: t.languageCode || '',
          kind: t.kind || 'manual',
          isTranslatable: t.isTranslatable !== false
        };
      })
    };
  },
  ytplayer: function () {
    const cfg = (window.ytplayer && window.ytplayer.config) || {};
    const args = cfg.args || {};
    return {
      videoId: args.video_id || null,
      title: args.title || null,
      hasPlayerApi: typeof window.ytPlayer !== 'undefined',
      playerState:
        window.ytPlayer && typeof window.ytPlayer.getPlayerState === 'function'
          ? window.ytPlayer.getPlayerState()
          : null
    };
  },
  playerConfig: function () {
    var cfg = (window.ytplayer && window.ytplayer.config) || {};
    var args = cfg.args || {};
    var raw = args.player_response || args.playerResponse || '';
    var data = null;
    try {
      data = JSON.parse(raw);
    } catch (e) {
      data = null;
    }
    var tracks =
      (data &&
        data.captions &&
        data.captions.playerCaptionsTracklistRenderer &&
        data.captions.playerCaptionsTracklistRenderer.captionTracks) ||
      [];
    return {
      videoId:
        (data && data.videoDetails && data.videoDetails.videoId) || args.video_id || null,
      title: (data && data.videoDetails && data.videoDetails.title) || args.title || null,
      lengthSeconds:
        (data && data.videoDetails && data.videoDetails.lengthSeconds) || null,
      captionTracks: tracks.map(function (t) {
        var name =
          (t.name && (t.name.simpleText || (t.name.runs || []).map(function (x) { return x.text; }).join(''))) ||
          t.name ||
          '';
        return {
          baseUrl: t.baseUrl,
          name: name,
          languageCode: t.languageCode || '',
          kind: t.kind || 'manual',
          isTranslatable: t.isTranslatable !== false
        };
      })
    };
  },
  page: function () {
    return { href: location.href, title: document.title };
  }
};

const jobs = new Map(); // videoId -> job
const chains = new Map(); // videoId -> Promise（串行化同一视频的任务）
const statuses = new Map(); // tabId -> status snapshot

function ok(data) {
  return { ok: true, data: data };
}

function fail(message, extra) {
  return Object.assign({ ok: false, error: String(message && message.message ? message.message : message) }, extra || {});
}

function pushToTab(tabId, message) {
  if (!tabId) return Promise.resolve();
  return chrome.tabs.sendMessage(tabId, message).catch(() => {});
}

function setStatus(tabId, patch) {
  const cur = statuses.get(tabId) || {};
  statuses.set(tabId, Object.assign(cur, patch));
}

// ---- 探针 ----
async function runProbe(tabId, probe) {
  const func = PROBES[probe];
  if (!func) throw new Error('未知探针: ' + probe);
  const results = await chrome.scripting.executeScript({
    target: { tabId: tabId },
    world: 'MAIN',
    func: func
  });
  return results && results[0] ? results[0].result : null;
}

// ---- 字幕抓取 ----
async function loadCaptionTrack(url) {
  const raw = await fetchCaptionBody(withJson3(url));
  const parsed = parseCaptionPayload(raw);
  const segments = normalizeSegments(parsed);
  return { segments: segments, rawLength: raw.length };
}

// ---- 翻译任务 ----
function serialize(videoId, fn) {
  const prev = chains.get(videoId) || Promise.resolve();
  const next = prev.then(fn, fn);
  chains.set(
    videoId,
    next.catch(() => {})
  );
  return next;
}

async function cachePayload(job) {
  return job.segments
    .map(function (s) {
      return {
        id: s.id,
        start: s.start,
        end: s.end,
        original: s.text,
        translated: job.translations.get(s.id) || ''
      };
    })
    .filter(function (s) {
      return s.translated;
    });
}

async function runJob(job, tabId) {
  const settings = job.settings;
  setStatus(tabId, { status: 'translating', done: 0, total: job.segments.length, videoId: job.videoId });
  await pushToTab(tabId, {
    type: 'vt:status',
    videoId: job.videoId,
    status: 'translating',
    done: 0,
    total: job.segments.length
  });

  const result = await translateJob(job, {
    onBatch: async function (items, done, total) {
      setStatus(tabId, { status: 'translating', done: done, total: total });
      await pushToTab(tabId, { type: 'vt:segments', videoId: job.videoId, items: items, done: done, total: total });
      if (settings.cache && settings.cache.enabled) {
        await cache.put(cache.cacheKey(job.videoId, job.targetLang, settings.provider.translateModel), {
          videoId: job.videoId,
          title: job.title,
          targetLang: job.targetLang,
          segments: await cachePayload(job),
          updatedAt: Date.now()
        });
      }
    },
    onIssues: async function (issues) {
      const list = Array.from(issues.entries()).map(function (e) {
        return { id: e[0], list: e[1] };
      });
      setStatus(tabId, { issues: list.length });
      await pushToTab(tabId, { type: 'vt:issues', videoId: job.videoId, issues: list });
    },
    onWarn: async function (text) {
      await pushToTab(tabId, { type: 'vt:status', videoId: job.videoId, status: 'warn', message: text });
    }
  });

  setStatus(tabId, { status: 'done', done: result.done, total: result.total, videoId: job.videoId });
  await pushToTab(tabId, {
    type: 'vt:done',
    videoId: job.videoId,
    done: result.done,
    total: result.total,
    issues: result.issues.size
  });
  return result;
}

async function startTranslation(payload, tabId) {
  const settings = await loadSettings();
  const targetLang = payload.targetLang || settings.target.lang;
  const model = settings.provider.translateModel;
  const key = cache.cacheKey(payload.videoId, targetLang, model);

  if (settings.cache && settings.cache.enabled && !payload.force) {
    const hit = await cache.get(key);
    if (hit && hit.segments && hit.segments.length) {
      setStatus(tabId, { status: 'done', done: hit.segments.length, total: hit.segments.length, videoId: payload.videoId, cached: true });
      await pushToTab(tabId, {
        type: 'vt:segments',
        videoId: payload.videoId,
        items: hit.segments,
        done: hit.segments.length,
        total: hit.segments.length,
        cached: true
      });
      await pushToTab(tabId, { type: 'vt:done', videoId: payload.videoId, done: hit.segments.length, total: hit.segments.length, cached: true });
      return ok({ cached: true, total: hit.segments.length });
    }
  }

  const job = {
    videoId: payload.videoId,
    title: payload.title || '',
    sourceLang: payload.sourceLang || 'auto',
    sourceKind: payload.sourceKind || 'caption',
    targetLang: targetLang,
    segments: payload.segments || [],
    translations: new Map(),
    settings: settings,
    priorityIndex: payload.priorityIndex != null ? payload.priorityIndex : null,
    tabId: tabId
  };
  jobs.set(job.videoId, job);

  serialize(job.videoId, function () {
    return runJob(job, tabId);
  }).catch(function (err) {
    setStatus(tabId, { status: 'error', error: err.message });
    pushToTab(tabId, { type: 'vt:error', videoId: job.videoId, message: err.message });
  });

  return ok({ started: true, total: job.segments.length });
}

// ---- 音频兜底（Whisper）----
async function ensureOffscreen() {
  try {
    if (chrome.offscreen.hasDocument && (await chrome.offscreen.hasDocument())) return;
    await chrome.offscreen.createDocument({
      url: chrome.runtime.getURL('src/background/offscreen.html'),
      reasons: ['USER_MEDIA'],
      justification: '捕获标签页音频以进行语音识别兜底'
    });
  } catch (err) {
    if (!/already exists/i.test(err.message || '')) throw err;
  }
}

async function startAsr(tabId) {
  const streamId = await chrome.tabCapture.getMediaStreamId({ targetTabId: tabId });
  await ensureOffscreen();
  await chrome.runtime.sendMessage({ type: 'vt:asr:start', streamId: streamId });
  setStatus(tabId, { status: 'asr' });
  return ok({ started: true });
}

async function handleAsrChunk(msg, sender) {
  const settings = await loadSettings();
  const tabId = sender.tab ? sender.tab.id : null;
  const result = await transcribeBytes(msg.data, { mime: msg.mime, filename: 'chunk-' + msg.index + '.webm' });
  const segs = normalizeSegments(result.segments);
  if (!segs.length) return;

  const videoId = msg.videoId || (await currentVideoId(tabId));
  const job = jobs.get(videoId) || {
    videoId: videoId,
    title: '',
    sourceLang: settings.asr.language || 'auto',
    sourceKind: 'asr',
    targetLang: settings.target.lang,
    segments: [],
    translations: new Map(),
    settings: settings,
    tabId: tabId
  };
  job.settings = settings;
  jobs.set(videoId, job);

  const known = new Set(job.segments.map(function (s) { return s.text; }));
  for (const s of segs) {
    if (!known.has(s.text)) job.segments.push({ id: 'a' + (job.segments.length + 1), start: s.start, end: s.end, text: s.text });
  }
  job.segments.sort(function (a, b) { return a.start - b.start; });
  job.segments = job.segments.map(function (s, i) { return Object.assign({}, s, { id: 'a' + (i + 1) }); });

  await pushToTab(tabId, { type: 'vt:segments-original', videoId: videoId, items: job.segments });

  serialize(videoId, function () {
    return runJob(job, tabId);
  }).catch(function () {});
}

async function currentVideoId(tabId) {
  try {
    const info = await runProbe(tabId, 'playerResponse');
    return (info && info.videoId) || 'unknown';
  } catch (_) {
    return 'unknown';
  }
}

// ---- 导出 ----
async function buildExport(msg) {
  const settings = await loadSettings();
  const targetLang = msg.targetLang || settings.target.lang;
  const key = cache.cacheKey(msg.videoId, targetLang, settings.provider.translateModel);
  let segments = [];
  if (jobs.has(msg.videoId)) {
    segments = await cachePayload(jobs.get(msg.videoId));
  }
  if (!segments.length) {
    const hit = await cache.get(key);
    if (hit && hit.segments) segments = hit.segments;
  }
  if (!segments.length) throw new Error('没有可导出的字幕，请先完成翻译');

  const fmt = msg.format || 'srt';
  let content = '';
  let mime = 'text/plain';
  let ext = 'txt';
  if (fmt === 'srt') {
    content = toSrt(segments);
    ext = 'srt';
  } else if (fmt === 'vtt') {
    content = toVtt(segments);
    mime = 'text/vtt';
    ext = 'vtt';
  } else if (fmt === 'md') {
    content = toMarkdown(segments, msg.title || '');
    mime = 'text/markdown';
    ext = 'md';
  } else {
    content = toPlainText(segments);
    ext = 'txt';
  }
  const safeTitle = String(msg.title || msg.videoId || 'subtitle').replace(/[\\/:*?"<>|]/g, '_').slice(0, 60);
  return ok({ content: content, mime: mime, filename: safeTitle + '.' + ext });
}

// ---- 消息路由 ----
chrome.runtime.onMessage.addListener(function (msg, sender, sendResponse) {
  const tabId = sender.tab ? sender.tab.id : msg.tabId;
  handle(msg, tabId, sender)
    .then(function (result) {
      sendResponse(result);
    })
    .catch(function (err) {
      sendResponse(fail(err));
    });
  return true;
});

async function handle(msg, tabId, sender) {
  switch (msg.type) {
    case 'vt:probe':
      return ok(await runProbe(tabId, msg.probe));

    case 'vt:caption':
      return ok(await loadCaptionTrack(msg.url));

    case 'vt:settings:get':
      return ok(publicSettings(await loadSettings()));

    case 'vt:settings:save':
      return ok(publicSettings(await saveSettings(msg.patch || {})));

    case 'vt:llm:chat':
      return ok(await chat(msg));

    case 'vt:llm:models':
      return ok(await listModels());

    case 'vt:llm:test':
      return ok(await testConnection());

    case 'vt:translate:start':
      return await startTranslation(msg, tabId);

    case 'vt:translate:one': {
      const job = jobs.get(msg.videoId);
      if (!job) return fail('任务已结束，无法单条重译');
      const seg = job.segments.find(function (s) { return s.id === msg.id; });
      if (!seg) return fail('未找到字幕条目');
      const text = await translateOne(job, seg, msg.instruction);
      if (text) job.translations.set(msg.id, text);
      return ok({ id: msg.id, text: text });
    }

    case 'vt:cache:get':
      return ok(await cache.get(msg.key));

    case 'vt:cache:put':
      return ok(await cache.put(msg.key, msg.value));

    case 'vt:cache:clear':
      return ok(await cache.clearAll());

    case 'vt:export':
      return await buildExport(msg);

    case 'vt:status:get':
      return ok(statuses.get(tabId) || {});

    case 'vt:command': {
      // 来自 popup / 右键菜单：把命令转发给页面
      await pushToTab(tabId, { type: 'vt:cmd', cmd: msg.cmd, payload: msg.payload || {} });
      return ok({ forwarded: true });
    }

    case 'vt:asr:start':
      return await startAsr(tabId);

    case 'vt:asr:stop':
      await chrome.runtime.sendMessage({ type: 'vt:asr:stop' }).catch(function () {});
      return ok({ stopped: true });

    case 'vt:asr:chunk':
      await handleAsrChunk(msg, sender);
      return ok({ received: true });

    default:
      return fail('未知消息类型: ' + msg.type);
  }
}

// ---- 安装 / 右键菜单 ----
chrome.runtime.onInstalled.addListener(function () {
  chrome.contextMenus.removeAll(function () {
    chrome.contextMenus.create({
      id: 'vt-translate-video',
      title: '用「智译视频」翻译此视频',
      contexts: ['page', 'video', 'link'],
      documentUrlPatterns: ['https://*.youtube.com/*']
    });
  });
});

chrome.contextMenus.onClicked.addListener(function (info, tab) {
  if (info.menuItemId === 'vt-translate-video' && tab) {
    chrome.tabs.sendMessage(tab.id, { type: 'vt:cmd', cmd: 'start', payload: {} }).catch(function () {});
  }
});

chrome.runtime.onStartup.addListener(function () {
  statuses.clear();
});

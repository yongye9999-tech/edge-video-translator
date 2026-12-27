// 后台服务：页面探针、字幕轨多级回退、LLM 代理、翻译任务调度、缓存、导出、语音兜底。

import { loadSettings, saveSettings, publicSettings } from '../core/settings.js';
import { chat, listModels, testConnection } from '../core/llm.js';
import { transcribeBytes } from '../core/asr.js';
import { fetchCaptionBody, parseCaptionPayload, normalizeSegments, withJson3 } from '../core/captions.js';
import { checkSegment } from '../core/qa.js';
import { translateJob, translateOne } from '../core/translator.js';
import * as cache from '../core/cache.js';
import { toSrt, toVtt, toPlainText, toMarkdown, parseSubtitleFile } from '../core/srt.js';

const INNERTUBE_KEYS = [
  'AIzaSyC9XL3ZjWddXya6X74dJoCTL-WEYFDNX30',
  'AIzaSyAO_FJ2SlqU8Q4STEHLGCilw_Y9_11qcW8'
];

function mapTrack(t) {
  const name =
    (t.name && (t.name.simpleText || (t.name.runs || []).map((x) => x.text).join(''))) ||
    t.name ||
    '';
  return {
    baseUrl: t.baseUrl || '',
    name: name,
    languageCode: t.languageCode || '',
    kind: t.kind || 'manual',
    isTranslatable: t.isTranslatable !== false
  };
}

// ---- 页面探针（注入到 MAIN world 读取页面自有数据）----
// 一次性扫描页面上所有可能存放字幕轨的位置，合并去重。
const PROBES = {
  playerResponse: function () {
    var out = { videoId: null, title: null, lengthSeconds: null, isLive: false, captionTracks: [], sources: [], errors: [] };

    function collect(label, data) {
      if (!data) {
        // 只有在所有来源都不可用时才提示，避免「movie_player.getPlayerResponse 不可用」
        // 这种无碍的提示盖掉真正的原因（该视频本来就没有字幕轨）。
        if (!out.sources.length) out.errors.push(label + ' 不可用');
        return;
      }
      var tracks =
        (data.captions &&
          data.captions.playerCaptionsTracklistRenderer &&
          data.captions.playerCaptionsTracklistRenderer.captionTracks) ||
        [];
      var vid = (data.videoDetails && data.videoDetails.videoId) || null;
      out.sources.push({ label: label, videoId: vid, trackCount: tracks.length });
      if (!out.videoId && vid) out.videoId = vid;
      // 直播判定只能看 videoDetails.isLive：
      // 直播回放（归档直播）的页面上同样会留着「直播」徽标，
      // 只看徽标会把回放误判成真直播，走错取轨分支。
      if (data.videoDetails && data.videoDetails.isLive === true) out.isLive = true;
      if (!out.title && data.videoDetails && data.videoDetails.title) out.title = data.videoDetails.title;
      if (!out.lengthSeconds && data.videoDetails && data.videoDetails.lengthSeconds) {
        out.lengthSeconds = data.videoDetails.lengthSeconds;
      }
      for (var i = 0; i < tracks.length; i++) {
        var mapped = {
          baseUrl: tracks[i].baseUrl || '',
          name:
            (tracks[i].name &&
              (tracks[i].name.simpleText ||
                (tracks[i].name.runs || []).map(function (x) { return x.text; }).join(''))) ||
            tracks[i].name ||
            '',
          languageCode: tracks[i].languageCode || '',
          kind: tracks[i].kind || 'manual',
          isTranslatable: tracks[i].isTranslatable !== false,
          sourceVideoId: vid
        };
        var dup = false;
        for (var j = 0; j < out.captionTracks.length; j++) {
          if (out.captionTracks[j].baseUrl === mapped.baseUrl && mapped.baseUrl) {
            dup = true;
            break;
          }
        }
        if (!dup) out.captionTracks.push(mapped);
      }
    }

    try {
      collect('ytInitialPlayerResponse', window.ytInitialPlayerResponse);
    } catch (e) {
      out.errors.push('ytInitialPlayerResponse: ' + e.message);
    }
    function asObject(v) {
      if (!v) return null;
      if (typeof v === 'string') return JSON.parse(v);
      return v;
    }
    try {
      var mp = document.getElementById('movie_player');
      if (mp && typeof mp.getPlayerResponse === 'function') {
        collect('movie_player.getPlayerResponse', asObject(mp.getPlayerResponse()));
      }
    } catch (e) {
      out.errors.push('movie_player: ' + e.message);
    }
    try {
      var yp = document.querySelector('ytd-player');
      if (yp) {
        if (typeof yp.getPlayerResponse === 'function') {
          collect('ytd-player.getPlayerResponse', asObject(yp.getPlayerResponse()));
        } else if (yp.playerResponse) {
          collect('ytd-player.playerResponse', asObject(yp.playerResponse));
        }
      }
    } catch (e) {
      out.errors.push('ytd-player: ' + e.message);
    }
    try {
      var cfg = (window.ytplayer && window.ytplayer.config) || {};
      var args = cfg.args || {};
      var raw = args.player_response || args.playerResponse || '';
      if (raw) collect('ytplayer.config.args.player_response', JSON.parse(raw));
    } catch (e) {
      out.errors.push('ytplayer.config: ' + e.message);
    }

    return out;
  },
  // 字幕按钮状态：判断这个视频/直播到底有没有可用字幕，
  // 以及 CC 是否已经打开（直播的滚动字幕只有开着 CC 才会发请求）。
  ccState: function () {
    var out = {
      present: false,
      pressed: null,
      label: '',
      available: true,
      disabled: false,
      live: false,
      hasTrackList: false,
      trackCount: 0
    };
    try {
      var btn = document.querySelector('.ytp-subtitles-button');
      if (btn) {
        out.present = true;
        out.pressed = btn.getAttribute('aria-pressed');
        out.label = (btn.getAttribute('aria-label') || btn.title || '').trim();
        // 没有字幕轨时 YouTube 会把按钮标成「无法显示字幕 / Subtitles unavailable」
        out.available = !/unavailable|无法显示字幕|不可用|暂无字幕/i.test(out.label);
        out.disabled = btn.disabled === true || btn.hasAttribute('disabled');
      }
    } catch (e) {
      out.error = e.message;
    }
    try {
      var mp = document.getElementById('movie_player');
      if (mp) {
        try {
          out.live = typeof mp.getLiveState === 'function' ? mp.getLiveState() === 'isLive' : false;
        } catch (e2) {
          // ignore
        }
        try {
          var pr = typeof mp.getPlayerResponse === 'function' ? mp.getPlayerResponse() : null;
          if (typeof pr === 'string') pr = JSON.parse(pr);
          var list = pr && pr.captions && pr.captions.playerCaptionsTracklistRenderer;
          out.hasTrackList = !!list;
          out.trackCount = list && list.captionTracks ? list.captionTracks.length : 0;
          out.isLive = !!(pr && pr.videoDetails && pr.videoDetails.isLive === true);
        } catch (e3) {
          // ignore
        }
      }
    } catch (e4) {
      // ignore
    }
    if (!out.live) {
      out.live = !!document.querySelector('.ytp-live-badge, ytd-live-badge-renderer');
    }
    return out;
  },
  ytplayer: function () {
    var cfg = (window.ytplayer && window.ytplayer.config) || {};
    var args = cfg.args || {};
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
  page: function () {
    return { href: location.href, title: document.title };
  }
};

const jobs = new Map();
const chains = new Map();
const inflight = new Map(); // 正在启动中的任务，避免同一视频被重复启动
const tabJobs = new Map(); // tabId -> 当前任务，换视频时用来停掉上一个任务
const statuses = new Map();
const asrState = new Map();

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

// ---- MAIN world：复用播放器自己发出的（带 PoToken 的）字幕请求 ----
// YouTube 现在的 timedtext 必须携带 PoToken(pot)，否则返回 200 + 空 body；
// 且任何参数增删都会破坏签名，所以只能原封不动复用播放器请求过的那个 URL。
async function mainWorldCollectCaptionUrls(tabId, mode) {
  const func = function (m) {
    function collect() {
      var out = [];
      // 主来源：net-hook.js 在 document_start 挂上的监听（不会因为
      // 资源计时缓冲区被挤掉而丢失）
      try {
        var hooked = window.__VT_CAPTION_URLS__;
        if (hooked && hooked.length) {
          for (var h = 0; h < hooked.length; h++) {
            if (hooked[h] && hooked[h].indexOf('/api/timedtext') !== -1) out.push(hooked[h]);
          }
        }
      } catch (err) {
        // ignore
      }
      // 兜底：资源计时记录（钩子没装上的旧页面也能用）
      try {
        performance.getEntriesByType('resource').forEach(function (e) {
          var u = e.name;
          if (u.indexOf('/api/timedtext') !== -1 && u.indexOf('pot=') !== -1) out.push(u);
        });
      } catch (err2) {
        // ignore
      }
      var seen = {};
      var res = [];
      for (var i = 0; i < out.length; i++) {
        if (out[i] && !seen[out[i]]) {
          seen[out[i]] = true;
          res.push(out[i]);
        }
      }
      return res;
    }
    var result = { urls: collect(), triggered: false, ccState: null };
    try {
      var btn = document.querySelector('.ytp-subtitles-button');
      if (btn) {
        result.ccState = btn.getAttribute('aria-pressed');
        var wasOn = result.ccState === 'true';
        if (m === 'refresh') {
          // 关掉再打开，逼播放器用新签名重新发起一条带 pot 的请求。
          // 原本就是关闭状态时只需打开一次；两种情况结束后字幕都保持开启。
          btn.click();
          if (wasOn) {
            setTimeout(function () {
              try {
                btn.click();
              } catch (err) {
                // ignore
              }
            }, 900);
          }
          result.triggered = true;
        } else if (m === 'ensure' && !result.urls.length) {
          btn.click();
          result.triggered = true;
        }
      }
    } catch (err) {
      // ignore
    }
    result.urls = collect();
    return result;
  };
  const results = await chrome.scripting.executeScript({
    target: { tabId: tabId },
    world: 'MAIN',
    func: func,
    args: [mode || 'collect']
  });
  return results && results[0] ? results[0].result : { urls: [], triggered: false };
}

async function mainWorldFetchCaption(tabId, url) {
  // 必须带超时：直播字幕是长连接，服务端可能一直不结束响应，
  // 没有超时的话整个扩展会永久卡住。
  const func = async function (target) {
    const ctrl = new AbortController();
    const timer = setTimeout(function () {
      ctrl.abort();
    }, 15000);
    try {
      const res = await fetch(target, { credentials: 'include', signal: ctrl.signal });
      const text = await res.text();
      return { status: res.status, text: text };
    } catch (err) {
      return { status: 0, text: '', error: String(err && err.message) };
    } finally {
      clearTimeout(timer);
    }
  };
  const results = await chrome.scripting.executeScript({
    target: { tabId: tabId },
    world: 'MAIN',
    func: func,
    args: [url]
  });
  return results && results[0] ? results[0].result : { status: 0, text: '', error: '无响应' };
}

// 带超时的 fetch：任何取轨请求都不允许无限期挂住
function fetchWithTimeout(url, options, timeoutMs) {
  const ctrl = new AbortController();
  const timer = setTimeout(function () {
    ctrl.abort();
  }, timeoutMs || 10000);
  const opts = Object.assign({}, options || {});
  opts.signal = ctrl.signal;
  return fetch(url, opts).finally(function () {
    clearTimeout(timer);
  });
}

// ---- 字幕轨：innertube 官方接口（自动字幕最可靠的来源）----
async function innertubeTracks(videoId) {
  if (!videoId) return { tracks: [], client: null, errors: ['缺少 videoId'] };
  const clients = [
    { clientName: 'ANDROID', clientVersion: '19.09.37', androidSdkVersion: 30 },
    { clientName: 'WEB', clientVersion: '2.20240726.00.00' }
  ];
  const errors = [];
  for (const key of INNERTUBE_KEYS) {
    for (const client of clients) {
      try {
        const body = {
          context: {
            client: {
              clientName: client.clientName,
              clientVersion: client.clientVersion,
              hl: 'en',
              gl: 'US'
            },
            user: { lockedSafetyMode: false }
          },
          videoId: videoId,
          contentCheckOk: true,
          racyCheckOk: true
        };
        const res = await fetchWithTimeout(
          'https://www.youtube.com/youtubei/v1/player?key=' + key + '&prettyPrint=false',
          {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify(body)
          },
          10000
        );
        if (!res.ok) {
          errors.push(client.clientName + ' HTTP ' + res.status);
          continue;
        }
        const data = await res.json();
        const tracks =
          (data &&
            data.captions &&
            data.captions.playerCaptionsTracklistRenderer &&
            data.captions.playerCaptionsTracklistRenderer.captionTracks) ||
          [];
        if (tracks.length) {
          return {
            tracks: tracks.map(function (t) {
              const mapped = mapTrack(t);
              mapped.sourceVideoId = videoId;
              return mapped;
            }),
            client: client.clientName,
            errors: errors
          };
        }
        errors.push(client.clientName + ' 无字幕轨');
      } catch (err) {
        errors.push(client.clientName + ': ' + err.message);
      }
    }
  }
  return { tracks: [], client: null, errors: errors };
}

// ---- 字幕轨：timedtext 列表接口（列出人工字幕语言）----
async function timedtextList(videoId) {
  if (!videoId) return { tracks: [], errors: ['缺少 videoId'] };
  const url = 'https://www.youtube.com/api/timedtext?type=list&v=' + encodeURIComponent(videoId);
  try {
    const res = await fetchWithTimeout(url, { credentials: 'include' }, 10000);
    const text = await res.text();
    const tracks = [];
    const re = /<track\s([^>]*)\/?>/g;
    let m;
    while ((m = re.exec(text))) {
      const attrs = m[1];
      const lang = (attrs.match(/lang_code="([^"]*)"/) || [])[1] || '';
      const name = (attrs.match(/lang_translated="([^"]*)"/) || [])[1] || lang;
      const auto = /is_automatic="true"/.test(attrs);
      if (!lang) continue;
      tracks.push({
        baseUrl:
          'https://www.youtube.com/api/timedtext?v=' +
          encodeURIComponent(videoId) +
          '&lang=' +
          encodeURIComponent(lang) +
          '&fmt=json3',
        name: name,
        languageCode: lang,
        kind: auto ? 'asr' : 'manual',
        isTranslatable: true,
        sourceVideoId: videoId
      });
    }
    return { tracks: tracks, errors: [] };
  } catch (err) {
    return { tracks: [], errors: [err.message] };
  }
}

// ---- 字幕抓取 ----
async function loadCaptionTrack(url) {
  // YouTube 现在的字幕地址带 signature/key/exp 等签名参数，
  // 一旦追加任何额外参数（如 fmt=json3）签名就会失效并被拒绝。
  // 因此必须「原样请求」优先，只有原样失败时才尝试带 fmt 的旧格式地址。
  const attempts = [];
  const seen = {};
  const push = (u) => {
    if (u && !seen[u]) {
      seen[u] = true;
      attempts.push(u);
    }
  };
  push(url);
  push(withJson3(url));
  push(url.replace(/[?&]fmt=[^&]*/, '').replace(/[?&]+$/, ''));

  const errors = [];
  for (const target of attempts) {
    try {
      const raw = await fetchCaptionBody(target);
      const segments = normalizeSegments(parseCaptionPayload(raw));
      if (segments.length) {
        return { segments: segments, rawLength: raw.length, usedUrl: target };
      }
      errors.push('空响应');
    } catch (err) {
      errors.push(err.message);
    }
  }
  return { segments: [], rawLength: 0, error: errors.join(' / ') || '字幕响应为空' };
}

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
      // 缓存只在整篇翻译完成后统一写入（见 runJob 末尾），避免半成品缓存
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

  // 只有翻译完整后才写缓存，并校验条目数，避免旧版本留下的半成品缓存
  if (settings.cache && settings.cache.enabled) {
    const payload = await cachePayload(job);
    if (payload.length >= Math.max(1, Math.floor(job.segments.length * 0.9))) {
      await cache.put(cache.cacheKey(job.videoId, job.targetLang, settings.provider.translateModel), {
        videoId: job.videoId,
        title: job.title,
        targetLang: job.targetLang,
        segments: payload,
        updatedAt: Date.now()
      });
    }
  }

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
  // 第一道闸：在 await 之前同步挡住重复启动。
  // 页面里 yt-navigate-finish 与 yt-page-data-updated 连着触发时，
  // 两次启动请求几乎同时到达，不挡住就会把整个视频翻译两遍、费用翻倍。
  const inflightKey = [payload.videoId, payload.targetLang || ''].join('|');
  if (!payload.force && inflight.has(inflightKey)) {
    return ok({ running: true, deduped: true, total: inflight.get(inflightKey) });
  }
  inflight.set(inflightKey, (payload.segments || []).length);
  try {
    return await startTranslationCore(payload, tabId);
  } finally {
    inflight.delete(inflightKey);
  }
}

async function startTranslationCore(payload, tabId) {
  // 切换视频时停掉上一个视频的任务：否则它会继续烧额度，
  // 而且它的进度还会串到新页面的徽标上。必须在缓存判断之前做。
  const prevJob = tabJobs.get(tabId);
  if (prevJob && prevJob.videoId !== payload.videoId) {
    prevJob.cancelled = true;
  }
  const settings = await loadSettings();
  const targetLang = payload.targetLang || settings.target.lang;
  const model = settings.provider.translateModel;
  const key = cache.cacheKey(payload.videoId, targetLang, model);

  if (settings.cache && settings.cache.enabled && !payload.force) {
    const hit = await cache.get(key);
    const expected = (payload.segments || []).length;
    const ratio = hit && hit.segments ? hit.segments.length / Math.max(1, expected) : 0;
    // 缓存不完整（多半是旧版本留下的半成品）时直接重新翻译
    if (hit && hit.segments && hit.segments.length && ratio >= 0.9) {
      setStatus(tabId, { status: 'done', done: hit.segments.length, total: hit.segments.length, videoId: payload.videoId, cached: true });
      await pushToTab(tabId, {
        type: 'vt:segments-original',
        videoId: payload.videoId,
        items: payload.segments || []
      });
      await pushToTab(tabId, {
        type: 'vt:segments',
        videoId: payload.videoId,
        items: hit.segments,
        done: hit.segments.length,
        total: hit.segments.length,
        cached: true
      });
      // 命中缓存时也重算一次本地质检标记，
      // 否则「待确认」数会因走缓存而变成 0，和实时翻译对不上。
      const cachedIssues = [];
      const cachedGlossary =
        settings.translation && settings.translation.glossaryEnabled ? settings.glossary || [] : [];
      for (const item of hit.segments) {
        const found = checkSegment({
          orig: item.original || '',
          trans: item.translated || '',
          glossary: cachedGlossary,
          targetLang: targetLang,
          numbersMustMatch:
            settings.translation ? settings.translation.numbersMustMatch !== false : true
        });
        if (found.length) cachedIssues.push({ id: item.id, list: found });
      }
      await pushToTab(tabId, { type: 'vt:issues', videoId: payload.videoId, issues: cachedIssues });
      await pushToTab(tabId, { type: 'vt:done', videoId: payload.videoId, done: hit.segments.length, total: hit.segments.length, cached: true });
      return ok({ cached: true, total: hit.segments.length, issues: cachedIssues.length });
    }
  }

  // 同一个视频重复触发时不要再跑一遍，否则 API 费用直接翻倍。
  // 页面里 yt-navigate-finish 与 yt-page-data-updated 会连着触发，
  // 内容脚本侧已做去重，这里是第二道保险（按 视频+目标语言+模型 区分）。
  const compositeKey = [payload.videoId, targetLang, model].join('|');
  const existing = jobs.get(payload.videoId);
  if (existing && !payload.force && existing.compositeKey === compositeKey) {
    if (existing.running) {
      return ok({ running: true, deduped: true, total: existing.segments.length });
    }
    if (existing.translations && existing.translations.size) {
      // 已经翻过一遍了：把译文推回页面即可，不再调用模型
      const items = existing.segments
        .map(function (s) {
          return { id: s.id, text: existing.translations.get(s.id) || '', start: s.start, end: s.end };
        })
        .filter(function (s) {
          return !!s.text;
        });
      await pushToTab(tabId, { type: 'vt:segments-original', videoId: existing.videoId, items: existing.segments });
      await pushToTab(tabId, {
        type: 'vt:segments',
        videoId: existing.videoId,
        items: items,
        done: items.length,
        total: existing.segments.length
      });
      setStatus(tabId, {
        status: 'done',
        done: items.length,
        total: existing.segments.length,
        videoId: existing.videoId
      });
      await pushToTab(tabId, {
        type: 'vt:done',
        videoId: existing.videoId,
        done: items.length,
        total: existing.segments.length
      });
      return ok({ deduped: true, total: items.length });
    }
  }

  const job = {
    compositeKey: compositeKey,
    running: false,
    cancelled: false,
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
  tabJobs.set(tabId, job);

  // 把原始字幕同步给页面（手动导入 / ASR 兜底都依赖这一步）
  await pushToTab(tabId, {
    type: 'vt:segments-original',
    videoId: job.videoId,
    items: job.segments
  });

  job.running = true;
  serialize(job.videoId, function () {
    return runJob(job, tabId);
  })
    .catch(function (err) {
      setStatus(tabId, { status: 'error', error: err.message });
      pushToTab(tabId, { type: 'vt:error', videoId: job.videoId, message: err.message });
    })
    .finally(function () {
      job.running = false;
      if (tabJobs.get(tabId) === job) tabJobs.delete(tabId);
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

async function startAsr(msg, tabId) {
  const streamId = await chrome.tabCapture.getMediaStreamId({ targetTabId: tabId });
  await ensureOffscreen();
  asrState.set(tabId, {
    wall: Date.now() - (Number(msg.currentTime) || 0) * 1000,
    videoId: msg.videoId || null,
    index: 0
  });
  await chrome.runtime.sendMessage({ type: 'vt:asr:start', streamId: streamId });
  setStatus(tabId, { status: 'asr', videoId: msg.videoId });
  await pushToTab(tabId, { type: 'vt:status', status: 'asr', videoId: msg.videoId, message: '语音识别兜底已开启，正在听取音轨…' });
  return ok({ started: true });
}

async function handleAsrChunk(msg, sender) {
  const settings = await loadSettings();
  const tabId = sender.tab ? sender.tab.id : null;
  const state = asrState.get(tabId) || { wall: Date.now(), videoId: null, index: 0 };

  const result = await transcribeBytes(msg.data, {
    mime: msg.mime,
    filename: 'chunk-' + msg.index + '.webm',
    prompt: msg.prompt || ''
  });
  const segs = normalizeSegments(result.segments);
  if (!segs.length) return;

  // chunk 时间戳是相对该块起点的，换算成视频时间轴
  const chunkWall = Number(msg.startWall) || Date.now();
  const offset = Math.max(0, (chunkWall - state.wall) / 1000);

  const videoId = msg.videoId || state.videoId || (await currentVideoId(tabId));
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
  job.sourceKind = 'asr';
  jobs.set(videoId, job);

  const known = new Set(job.segments.map(function (s) { return s.text; }));
  for (const s of segs) {
    if (!known.has(s.text)) {
      job.segments.push({
        id: 'a' + (job.segments.length + 1),
        start: s.start + offset,
        end: s.end + offset,
        text: s.text
      });
    }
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

    case 'vt:caption': {
      const data = await loadCaptionTrack(msg.url);
      return ok({
        segments: data.segments,
        count: data.segments.length,
        usedUrl: data.usedUrl || null,
        error: data.error || null
      });
    }

    case 'vt:caption:player-urls':
      return ok(
        await mainWorldCollectCaptionUrls(tabId, msg.mode || (msg.trigger ? 'ensure' : 'collect'))
      );

    case 'vt:caption:fetch': {
      const res = await mainWorldFetchCaption(tabId, msg.url);
      return ok(res);
    }

    case 'vt:caption:parse-raw': {
      const segments = normalizeSegments(parseCaptionPayload(msg.text || ''));
      return ok({ segments: segments, count: segments.length });
    }

    case 'vt:caption:parse': {
      const segments = normalizeSegments(parseSubtitleFile(msg.text || '', msg.format));
      return ok({ segments: segments, count: segments.length });
    }

    case 'vt:selftest': {
      const ids = (msg.videoIds || []).slice(0, 30);
      const results = [];
      for (const videoId of ids) {
        const item = { videoId: videoId, steps: [], ok: false };
        const t0 = Date.now();
        try {
          const it = await innertubeTracks(videoId);
          item.steps.push({
            source: 'innertube',
            tracks: it.tracks.length,
            client: it.client,
            error: it.errors && it.errors.length ? it.errors[0] : null
          });
          let tracks = it.tracks || [];
          if (!tracks.length) {
            const list = await timedtextList(videoId);
            item.steps.push({
              source: 'timedtext-list',
              tracks: list.tracks.length,
              error: list.errors && list.errors.length ? list.errors[0] : null
            });
            tracks = list.tracks || [];
          }
          if (tracks.length) {
            const track = tracks.filter((t) => t.kind !== 'asr')[0] || tracks[0];
            const cap = await loadCaptionTrack(track.baseUrl);
            item.steps.push({
              source: 'caption-fetch',
              segments: cap.segments.length,
              error: cap.error || null,
              usedUrl: cap.usedUrl ? cap.usedUrl.slice(0, 120) : null
            });
            item.ok = cap.segments.length > 0;
            item.sample = cap.segments.slice(0, 1);
          }
        } catch (err) {
          item.error = err.message;
        }
        item.ms = Date.now() - t0;
        results.push(item);
      }
      return ok({ results: results });
    }

    case 'vt:innertube':
      return ok(await innertubeTracks(msg.videoId));

    case 'vt:caption-list':
      return ok(await timedtextList(msg.videoId));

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
      await pushToTab(tabId, { type: 'vt:cmd', cmd: msg.cmd, payload: msg.payload || {} });
      return ok({ forwarded: true });
    }

    case 'vt:asr:start':
      return await startAsr(msg, tabId);

    case 'vt:asr:stop':
      await chrome.runtime.sendMessage({ type: 'vt:asr:stop' }).catch(function () {});
      asrState.delete(tabId);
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
    chrome.contextMenus.create({
      id: 'vt-asr-video',
      title: '用「智译视频」语音识别兜底（无字幕轨时）',
      contexts: ['page', 'video'],
      documentUrlPatterns: ['https://*.youtube.com/*']
    });
  });
});

chrome.contextMenus.onClicked.addListener(function (info, tab) {
  if (!tab) return;
  if (info.menuItemId === 'vt-translate-video') {
    chrome.tabs.sendMessage(tab.id, { type: 'vt:cmd', cmd: 'start', payload: {} }).catch(function () {});
  }
  if (info.menuItemId === 'vt-asr-video') {
    chrome.tabs.sendMessage(tab.id, { type: 'vt:cmd', cmd: 'asr', payload: {} }).catch(function () {});
  }
});

chrome.runtime.onStartup.addListener(function () {
  statuses.clear();
});

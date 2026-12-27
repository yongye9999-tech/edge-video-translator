// 内容脚本主控：初始化、字幕轨回退与等待、翻译触发、消息处理、快捷键。
(function () {
  var VT = window.VT;
  var initialized = false;
  var loadedVideoId = null; // 已加载完成的视频，同一个视频不重复加载
  var inflightVideoId = null; // 正在加载中的视频
  var loadSeq = 0; // 加载序号，避免旧的那一轮覆盖新一轮的状态
  var navTimer = null;

  function setStatus(status, message) {
    VT.state.status = status;
    if (message !== undefined) VT.state.message = message;
    VT.overlay.setStatus(VT.state);
    if (VT.panel.el) VT.panel.renderFoot();
  }

  function sleep(ms) {
    return new Promise(function (resolve) { setTimeout(resolve, ms); });
  }

  function resetState() {
    VT.state.segments = [];
    VT.state.translations = new Map();
    VT.state.issues = new Map();
    VT.state.done = 0;
    VT.state.total = 0;
    VT.state.activeIndex = -1;
    VT.state.sourceLabel = '';
    VT.state.diag = null;
    VT.overlay.clear();
    VT.overlay.setStatus(VT.state);
    if (VT.panel.el) {
      VT.panel.items.clear();
      VT.panel.render();
    }
  }

  function applyItems(items) {
    (items || []).forEach(function (it) {
      if (!it || !it.id) return;
      var text = it.text || it.translated || '';
      if (it.original) {
        for (var i = 0; i < VT.state.segments.length; i++) {
          if (VT.state.segments[i].id === it.id && !VT.state.segments[i].text) {
            VT.state.segments[i].text = it.original;
          }
        }
      }
      if (text) VT.state.translations.set(it.id, text);
    });
    if (VT.panel.el) VT.panel.render();
  }

  function noCaptionMessage(info) {
    var diag = (info && info.diag) || {};
    var cc = diag.cc || null;
    if (VT.player.isLive()) {
      if (cc && cc.present && cc.available === false) {
        return '该直播没有可用的字幕轨（YouTube 播放器显示「无法显示字幕」），无法翻译。可改用「语音识别兜底」。';
      }
      return '直播字幕需要先在播放器里手动打开 CC（点右下角的字幕按钮），字幕出现后再点右上角徽标重试。';
    }
    if (diag.probeError) {
      return '读取页面字幕数据失败（' + diag.probeError + '）。点右上角徽标可重试，或用「语音识别兜底」。';
    }
    var it = diag.innertube;
    if (it && it.errors && it.errors.length) {
      return 'YouTube 未提供字幕轨（该视频可能关闭了字幕）。点右上角徽标可重试，或用「语音识别兜底」。';
    }
    return 'YouTube 暂无字幕轨（自动字幕可能仍在生成）。点右上角徽标可重试，或用「语音识别兜底」。';
  }

  // YouTube 的自动字幕是点「字幕」后才异步生成的，这里轮询等待一小段时间
  async function waitForCaptions(firstInfo, rounds) {
    var total = rounds == null ? 6 : rounds;
    for (var i = 1; i <= total; i++) {
      setStatus('loading', '等待 YouTube 生成字幕…（' + i + '/' + total + '）');
      await sleep(5000);
      var info = await VT.captions.detect();
      if (info && info.tracks.length) return info;
    }
    return null;
  }

  // 一次导航里 yt-navigate-finish 与 yt-page-data-updated 会连着触发，
  // 不做去重就会把同一个视频加载两次、翻译两遍，API 费用直接翻倍。
  function scheduleLoad() {
    if (navTimer) clearTimeout(navTimer);
    navTimer = setTimeout(function () {
      navTimer = null;
      loadVideo();
    }, 300);
  }

  async function loadVideo(options) {
    var opts = options || {};
    var vid = VT.player.videoId();
    if (vid && !opts.force) {
      if (vid === loadedVideoId) return; // 这个视频已经加载过
      if (vid === inflightVideoId) return; // 这个视频正在加载中
    }
    var seq = ++loadSeq;
    inflightVideoId = vid;
    try {
      await doLoad(opts);
      if (seq === loadSeq) loadedVideoId = VT.state.videoId || vid;
    } finally {
      if (seq === loadSeq) inflightVideoId = null;
    }
  }

  // 直播字幕：滚动生成，既不在 captionTracks 列表里，
  // 也只有玩家打开 CC 之后才会发出那条带 PoToken 的请求。
  // 而 YouTube 的 CC 按钮只认真人点击（脚本合成的 click 无效），
  // 所以这里先判断「这个直播到底有没有字幕」，没有就立刻给结论，
  // 否则用户只能对着「读取字幕中…」干等好几分钟。
  async function loadLive(info) {
    var cc = (info.diag && info.diag.cc) || null;
    var ccOn = !!(cc && cc.pressed === 'true');
    var unavailable = !!(cc && cc.present && cc.available === false);
    setStatus('loading', ccOn ? '正在读取直播字幕…' : '正在等待直播字幕请求（需先在播放器里打开 CC）…');
    // 「无法显示字幕」只是提示，不能直接当结论：
    // 直播的滚动字幕本来就常常不在轨列表里，
    // 所以先真的去找那条带 PoToken 的请求，找不到再下结论。
    var segments = await VT.captions.loadFromPlayer({
      bailIfNoUrl: true,
      noUrlGraceMs: unavailable ? 20000 : 30000,
      deadlineMs: 90000
    });
    if (segments.length) return segments;
    var stats = VT.captions.stats || {};
    if (unavailable) {
      setStatus('error', '该直播没有可用的字幕轨（YouTube 播放器显示「无法显示字幕」）。可改用「语音识别兜底」。');
    } else if (!ccOn) {
      setStatus('error', '没检测到直播字幕请求。请在播放器右下角点开字幕按钮（CC），等字幕出现后再点右上角徽标重试。');
    } else if (stats.sawUrl) {
      setStatus('error', '已打开 CC 但字幕响应为空，直播字幕可能还在生成。稍等片刻点右上角徽标重试。');
    } else {
      setStatus('error', '已打开 CC 但还没看到字幕请求，稍等片刻点右上角徽标重试。');
    }
    return [];
  }

  async function doLoad(opts) {
    resetState();
    setStatus('loading', '正在读取视频字幕…');
    var info = null;
    try {
      info = await VT.captions.detect();
    } catch (err) {
      setStatus('error', '读取页面字幕数据失败：' + err.message);
      return;
    }
    VT.state.diag = info.diag;
    VT.state.videoId = info.videoId;
    VT.state.title = info.title;

    var segments = [];
    var track = info.chosen;
    var live = VT.player.isLive() || !!(info.diag && info.diag.isLive);

    if (track) {
      VT.state.sourceLang = track.languageCode;
      VT.state.sourceKind = track.kind;
      VT.state.sourceLabel =
        (track.name || track.languageCode) + (track.kind === 'asr' ? '（自动字幕）' : '（人工字幕）');
      segments = await VT.captions.load(track, VT.state.videoId);
    }

    if (!segments.length && !info.tracks.length && live) {
      // 直播走专门的分支：滚动字幕 + CC 状态判断
      segments = await loadLive(info);
      if (segments.length) {
        VT.state.sourceLang = 'auto';
        VT.state.sourceKind = 'caption';
        VT.state.sourceLabel = '直播字幕轨';
      } else {
        return;
      }
    }

    if (!segments.length && !info.tracks.length && !live) {
      // Shorts 这类页面常常拿不到轨列表，
      // 但播放器已经发过带 PoToken 的字幕请求，
      // 所以没有轨列表时也要直接复用播放器的请求试一次。
      segments = await VT.captions.loadFromPlayer();
      if (segments.length) {
        VT.state.sourceLang = 'auto';
        VT.state.sourceKind = 'caption';
        VT.state.sourceLabel = '播放器字幕轨';
      }
    }

    if (!segments.length && !info.tracks.length && !live) {
      var waited = opts.noWait ? null : await waitForCaptions(info, opts.waitRounds);
      if (waited) {
        info = waited;
        VT.state.diag = info.diag;
        VT.state.videoId = info.videoId || VT.state.videoId;
        track = info.chosen;
        if (track) {
          VT.state.sourceLang = track.languageCode;
          VT.state.sourceKind = track.kind;
          VT.state.sourceLabel =
            (track.name || track.languageCode) + (track.kind === 'asr' ? '（自动字幕）' : '（人工字幕）');
        }
        segments = await VT.captions.load(track, VT.state.videoId);
      }
    }

    if (!segments.length) {
      // 冷启动时 YouTube 可能先返回空体，自动再试一次
      if (!opts.retried) {
        setStatus('loading', '字幕内容为空，正在重新获取…');
        await sleep(5000);
        return doLoad(Object.assign({}, opts, { retried: true }));
      }
      setStatus('error', '字幕轨拿到了但内容为空，可能是 YouTube 尚未生成完成。点徽标重试或用语音识别兜底。');
      return;
    }
    VT.state.segments = segments;
    VT.state.total = segments.length;
    loadedVideoId = VT.state.videoId;
    setStatus('ready', '已获取 ' + segments.length + ' 条字幕');
    if (VT.panel.el) VT.panel.render();
    if (VT.state.settings && VT.state.settings.target.autoTranslate) {
      startTranslation(false);
    }
  }

  async function startTranslation(force) {
    if (!VT.state.segments.length) {
      await loadVideo();
      if (!VT.state.segments.length) return;
    }
    setStatus('translating', '正在翻译…');
    try {
      await VT.util.send({
        type: 'vt:translate:start',
        videoId: VT.state.videoId,
        title: VT.state.title,
        sourceLang: VT.state.sourceLang,
        sourceKind: VT.state.sourceKind,
        targetLang: VT.state.settings.target.lang,
        segments: VT.state.segments,
        priorityIndex: VT.player.currentTime(),
        force: !!force
      });
    } catch (err) {
      setStatus('error', err.message);
    }
  }

  async function startAsr() {
    setStatus('asr', '正在启动语音识别（需要允许捕获本标签页声音）…');
    try {
      await VT.util.send({
        type: 'vt:asr:start',
        videoId: VT.state.videoId,
        currentTime: VT.player.currentTime()
      });
    } catch (err) {
      setStatus('error', '语音识别启动失败：' + err.message + '（请改用扩展图标上的「语音识别兜底」按钮）');
    }
  }

  function handleCommand(cmd, payload) {
    switch (cmd) {
      case 'start':
        startTranslation(!!(payload && payload.force));
        break;
      case 'restart':
        startTranslation(true);
        break;
      case 'reload':
        loadVideo({ noWait: false, force: true });
        break;
      case 'asr':
        startAsr();
        break;
      case 'mode:bilingual':
        VT.overlay.setMode('bilingual');
        break;
      case 'mode:translated':
        VT.overlay.setMode('translated');
        break;
      case 'mode:off':
        VT.overlay.setMode('off');
        break;
      case 'panel':
        VT.panel.toggle();
        break;
      case 'export:srt':
        VT.panel.exportFile('srt');
        break;
      case 'export:md':
        VT.panel.exportFile('md');
        break;
      case 'export:txt':
        VT.panel.exportFile('txt');
        break;
      case 'settings':
        chrome.runtime.openOptionsPage();
        break;
      default:
        break;
    }
  }

  function onRuntimeMessage(msg) {
    if (!msg || !msg.type) return undefined;
    switch (msg.type) {
      case 'vt:status':
        if (msg.done != null) VT.state.done = msg.done;
        if (msg.total != null) VT.state.total = msg.total;
        if (msg.status === 'asr') setStatus('asr', msg.message || '语音识别中…');
        else if (msg.status === 'warn') setStatus('translating', msg.message);
        else setStatus(msg.status, msg.message);
        break;
      case 'vt:segments':
        applyItems(msg.items);
        if (msg.done != null) VT.state.done = msg.done;
        if (msg.total != null) VT.state.total = msg.total;
        setStatus('translating');
        break;
      case 'vt:segments-original':
        if (Array.isArray(msg.items) && msg.items.length) {
          VT.state.segments = msg.items;
          VT.state.total = msg.items.length;
          if (VT.panel.el) VT.panel.render();
        }
        break;
      case 'vt:issues':
        VT.state.issues = new Map();
        (msg.issues || []).forEach(function (i) { VT.state.issues.set(i.id, i.list); });
        if (VT.panel.el) VT.panel.render();
        break;
      case 'vt:done':
        if (msg.done != null) VT.state.done = msg.done;
        if (msg.total != null) VT.state.total = msg.total;
        setStatus('done', msg.cached ? '已从缓存恢复字幕' : '字幕翻译完成');
        if (VT.panel.el) VT.panel.render();
        break;
      case 'vt:error':
        setStatus('error', msg.message);
        break;
      case 'vt:cmd':
        handleCommand(msg.cmd, msg.payload);
        break;
      case 'vt:state':
        return snapshot();
      default:
        break;
    }
    return undefined;
  }

  function snapshot() {
    return {
      videoId: VT.state.videoId,
      title: VT.state.title,
      status: VT.state.status,
      message: VT.state.message,
      done: VT.state.done,
      total: VT.state.total,
      mode: VT.state.mode,
      segments: VT.state.segments.length,
      translated: VT.state.translations.size,
      issues: VT.state.issues.size,
      sourceLabel: VT.state.sourceLabel,
      hasKey: !!(VT.state.settings && VT.state.settings.provider && VT.state.settings.provider.hasKey),
      targetLang: VT.state.settings ? VT.state.settings.target.lang : '',
      currentTime: VT.player.currentTime(),
      diag: VT.state.diag
    };
  }

  function onKey(event) {
    if (!event.altKey || event.ctrlKey || event.metaKey) return;
    var tag = (event.target && event.target.tagName) || '';
    if (tag === 'INPUT' || tag === 'TEXTAREA') return;
    var key = String(event.key || '').toLowerCase();
    if (key === 't') {
      event.preventDefault();
      handleCommand(VT.state.mode === 'translated' ? 'mode:bilingual' : 'mode:translated');
    } else if (key === 's') {
      event.preventDefault();
      handleCommand('panel');
    } else if (key === 'e') {
      event.preventDefault();
      handleCommand('export:srt');
    }
  }

  function renderLoop() {
    VT.overlay.update(VT.player.currentTime());
    if (VT.panel.el) VT.panel.highlight(VT.state.activeIndex);
    requestAnimationFrame(renderLoop);
  }

  async function init() {
    if (initialized) return;
    initialized = true;
    try {
      VT.state.settings = await VT.util.send({ type: 'vt:settings:get' });
    } catch (err) {
      VT.state.settings = { subtitle: {}, target: { lang: 'zh-Hans' }, provider: {}, asr: {} };
    }
    VT.state.mode = (VT.state.settings.subtitle && VT.state.settings.subtitle.mode) || 'bilingual';
    VT.overlay.applyStyle(VT.state.settings);
    VT.player.onNavigate(function () {
      scheduleLoad();
    });
    chrome.runtime.onMessage.addListener(onRuntimeMessage);
    document.addEventListener('vt:cmd', function (event) {
      var detail = event.detail || {};
      handleCommand(detail.cmd, detail.payload || {});
    });
    document.addEventListener('keydown', onKey);
    await loadVideo();
    renderLoop();
  }

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', init);
  } else {
    init();
  }
})();

// 内容脚本主控：初始化、翻译触发、消息处理、快捷键。
(function () {
  var VT = window.VT;
  var initialized = false;

  function setStatus(status, message) {
    VT.state.status = status;
    if (message !== undefined) VT.state.message = message;
    VT.overlay.setStatus(VT.state);
    if (VT.panel.el) VT.panel.renderFoot();
  }

  function resetState() {
    VT.state.segments = [];
    VT.state.translations = new Map();
    VT.state.issues = new Map();
    VT.state.done = 0;
    VT.state.total = 0;
    VT.state.activeIndex = -1;
    VT.state.sourceLabel = '';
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
        // 缓存命中：补齐原文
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

  async function loadVideo() {
    resetState();
    setStatus('loading', '正在读取视频字幕…');
    try {
      var info = await VT.captions.detect();
      VT.state.videoId = info.videoId;
      VT.state.title = info.title;
      if (!info.tracks.length) {
        setStatus('error', '该视频没有可用字幕轨。可在「设置」里开启语音识别兜底');
        return;
      }
      var track = info.chosen;
      VT.state.sourceLang = track.languageCode;
      VT.state.sourceKind = track.kind;
      VT.state.sourceLabel = (track.name || track.languageCode) + (track.kind === 'asr' ? '（自动）' : '');
      var segments = await VT.captions.load(track, VT.state.videoId);
      if (!segments.length) {
        setStatus('error', '字幕轨解析为空，换一个语言再试');
        return;
      }
      VT.state.segments = segments;
      VT.state.total = segments.length;
      setStatus('ready', '已获取 ' + segments.length + ' 条字幕');
      if (VT.panel.el) VT.panel.render();
      if (VT.state.settings && VT.state.settings.target.autoTranslate) {
        startTranslation(false);
      }
    } catch (err) {
      setStatus('error', err.message);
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

  function handleCommand(cmd, payload) {
    switch (cmd) {
      case 'start':
        startTranslation(!!(payload && payload.force));
        break;
      case 'restart':
        startTranslation(true);
        break;
      case 'reload':
        loadVideo();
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
        setStatus(msg.status === 'warn' ? 'translating' : msg.status, msg.message);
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
      targetLang: VT.state.settings ? VT.state.settings.target.lang : ''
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
      VT.state.settings = { subtitle: {}, target: { lang: 'zh-Hans' }, provider: {} };
    }
    VT.state.mode = (VT.state.settings.subtitle && VT.state.settings.subtitle.mode) || 'bilingual';
    VT.overlay.applyStyle(VT.state.settings);
    VT.player.onNavigate(function () {
      loadVideo();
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

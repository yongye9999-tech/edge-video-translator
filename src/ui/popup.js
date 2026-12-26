import { LANGUAGES, loadSettings, saveSettings } from '../core/settings.js';

let activeTab = null;
let currentState = null;

function $(id) {
  return document.getElementById(id);
}

function setStatus(text, kind) {
  const el = $('vt-status');
  el.textContent = text;
  el.style.color = kind === 'err' ? '#fca5a5' : kind === 'ok' ? '#86efac' : '';
}

async function refresh() {
  if (!activeTab || !/youtube\.com/.test(activeTab.url || '')) {
    setStatus('当前不是 YouTube 页面，切到视频页后再用。', 'err');
    return;
  }
  let state = null;
  try {
    state = await chrome.tabs.sendMessage(activeTab.id, { type: 'vt:state' });
  } catch (_) {
    state = null;
  }
  if (!state) {
    setStatus('扩展还没注入当前页面，刷新一下网页即可。', 'err');
    return;
  }
  currentState = state;
  $('vt-video-title').textContent = state.title || state.videoId || '未命名视频';

  const label = {
    idle: '待命',
    loading: '读取字幕中…',
    ready: '字幕已就绪',
    translating: '翻译中…',
    done: '翻译完成',
    error: '出错'
  }[state.status] || state.status;

  const detail = state.total ? '（' + state.done + '/' + state.total + ' 句）' : '';
  setStatus(label + detail + (state.message ? ' · ' + state.message : ''), state.status === 'error' ? 'err' : state.status === 'done' ? 'ok' : '');

  const pct = state.total ? Math.round((state.done / state.total) * 100) : 0;
  $('vt-bar-fill').style.width = pct + '%';
  $('vt-progress-text').textContent = pct + '%';

  $('btn-mode').textContent = state.mode === 'translated' ? '仅译文' : state.mode === 'off' ? '已隐藏' : '双语';
}

async function init() {
  const tabs = await chrome.tabs.query({ active: true, currentWindow: true });
  activeTab = tabs[0];

  const settings = await loadSettings();
  const select = $('vt-lang');
  LANGUAGES.forEach((lang) => {
    const opt = document.createElement('option');
    opt.value = lang.code;
    opt.textContent = lang.label;
    if (lang.code === settings.target.lang) opt.selected = true;
    select.appendChild(opt);
  });
  $('vt-key-hint').textContent = settings.provider.apiKey ? '模型已配置' : '未配置 API Key';

  $('btn-start').addEventListener('click', async () => {
    if (!activeTab) return;
    await chrome.tabs.sendMessage(activeTab.id, { type: 'vt:cmd', cmd: 'start' }).catch(() => {});
    setTimeout(refresh, 400);
  });
  $('btn-panel').addEventListener('click', () => {
    if (!activeTab) return;
    chrome.tabs.sendMessage(activeTab.id, { type: 'vt:cmd', cmd: 'panel' }).catch(() => {});
  });
  $('btn-mode').addEventListener('click', () => {
    if (!activeTab) return;
    const next = currentState && currentState.mode === 'translated' ? 'bilingual' : 'translated';
    chrome.tabs.sendMessage(activeTab.id, { type: 'vt:cmd', cmd: 'mode:' + next }).catch(() => {});
    setTimeout(refresh, 250);
  });
  $('btn-export').addEventListener('click', () => {
    if (!activeTab) return;
    chrome.tabs.sendMessage(activeTab.id, { type: 'vt:cmd', cmd: 'export:srt' }).catch(() => {});
  });
  $('btn-retry').addEventListener('click', async () => {
    if (!activeTab) return;
    await chrome.tabs.sendMessage(activeTab.id, { type: 'vt:cmd', cmd: 'reload' }).catch(() => {});
    setTimeout(refresh, 600);
  });
  $('btn-asr').addEventListener('click', async () => {
    if (!activeTab) return;
    setStatus('正在启动语音识别（需允许捕获本标签页声音）…', '');
    const res = await chrome.runtime.sendMessage({
      type: 'vt:asr:start',
      tabId: activeTab.id,
      videoId: currentState ? currentState.videoId : null,
      currentTime: currentState && currentState.currentTime ? currentState.currentTime : 0
    });
    if (res && res.ok === false) {
      setStatus('语音识别启动失败：' + (res.error || '未知错误'), 'err');
    } else {
      setStatus('语音识别兜底已开启，正在听取音轨并翻译…', 'ok');
    }
  });
  $('btn-diag').addEventListener('click', async () => {
    if (!activeTab) return;
    setStatus('正在收集诊断信息…', '');
    const grab = async (msg) => {
      try {
        const res = await chrome.runtime.sendMessage(Object.assign({ tabId: activeTab.id }, msg));
        return res && res.ok ? res.data : { error: (res && res.error) || '无返回' };
      } catch (err) {
        return { error: err.message };
      }
    };
    const probe = await grab({ type: 'vt:probe', probe: 'playerResponse' });
    const videoId =
      (currentState && currentState.videoId) ||
      (probe && probe.videoId) ||
      new URL(activeTab.url || '').searchParams.get('v');
    // 实测抓取：拿探针给出的字幕地址真的去请求一次，看服务器怎么回
    const track = probe && probe.captionTracks && probe.captionTracks[0];
    let captionFetch = null;
    if (track && track.baseUrl) {
      const res = await grab({ type: 'vt:caption', url: track.baseUrl });
      captionFetch = {
        segments: res && res.segments ? res.segments.length : 0,
        usedUrl: res && res.usedUrl ? res.usedUrl.slice(0, 160) : null,
        error: res && res.error ? res.error : null,
        sample: res && res.segments ? res.segments.slice(0, 2) : []
      };
    } else {
      captionFetch = { error: '探针没有返回任何字幕地址' };
    }
    const report = {
      when: new Date().toISOString(),
      page: activeTab.url,
      state: currentState,
      stateNote: currentState ? '' : '内容脚本未响应：可能该页面需要刷新（扩展更新后旧页面里的内容脚本会失效）',
      videoId: videoId,
      probe: probe,
      captionFetch: captionFetch,
      innertube: await grab({ type: 'vt:innertube', videoId: videoId }),
      captionList: await grab({ type: 'vt:caption-list', videoId: videoId })
    };
    const text = JSON.stringify(report, null, 2);
    try {
      await navigator.clipboard.writeText(text);
      setStatus('诊断信息已复制，直接粘贴到聊天窗口发我即可', 'ok');
    } catch (_) {
      console.log(text);
      setStatus('复制失败，信息已输出到控制台', 'err');
    }
  });
  $('btn-tools').addEventListener('click', () => {
    chrome.tabs.create({ url: chrome.runtime.getURL('src/ui/diagnostics.html') });
  });
  $('btn-settings').addEventListener('click', () => chrome.runtime.openOptionsPage());
  select.addEventListener('change', async () => {
    await saveSettings({ target: { lang: select.value } });
    if (activeTab) {
      chrome.tabs.sendMessage(activeTab.id, { type: 'vt:cmd', cmd: 'restart' }).catch(() => {});
    }
  });

  await refresh();
  setInterval(refresh, 1000);
}

init();

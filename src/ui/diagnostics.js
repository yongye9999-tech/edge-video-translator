// 诊断页：批量取轨自检 + 手动字幕源导入

const $ = (id) => document.getElementById(id);

const PRESET = [
  'dQw4w9WgXcQ',
  'jNQXAC9IVRw',
  '9bZkp7q19f0',
  'BaW_jenozKc',
  'kJQP7kiw5Fk',
  'YQHsXMglC9A',
  'fJ9rUzIMcZQ',
  'ZbZSe6N_BXs',
  'RgKAFK5djSk',
  'hTWKbfoikeg'
];

function show(el, text, kind) {
  el.hidden = false;
  el.className = 'notice ' + (kind || 'info');
  el.textContent = text;
}

function parseIds(text) {
  return String(text || '')
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter(Boolean)
    .map((line) => {
      const m = line.match(/[?&]v=([A-Za-z0-9_-]{6,})/) || line.match(/youtu\.be\/([A-Za-z0-9_-]{6,})/);
      if (m) return m[1];
      return /^[A-Za-z0-9_-]{6,}$/.test(line) ? line : null;
    })
    .filter(Boolean);
}

let lastReport = null;

async function runSelfTest() {
  const ids = parseIds($('ids').value);
  if (!ids.length) {
    show($('run-status'), '请先填入至少一个视频 ID 或链接', 'warn');
    return;
  }
  show($('run-status'), '正在对 ' + ids.length + ' 个视频跑取轨自检，请稍候…', 'info');
  $('run-table').innerHTML = '';
  const res = await chrome.runtime.sendMessage({ type: 'vt:selftest', videoIds: ids });
  if (!res || res.ok === false) {
    show($('run-status'), '自检失败：' + ((res && res.error) || '未知错误'), 'err');
    return;
  }
  const results = res.data.results;
  lastReport = { when: new Date().toISOString(), results: results };
  const okCount = results.filter((r) => r.ok).length;
  show(
    $('run-status'),
    '完成：' + okCount + '/' + results.length + ' 个视频成功取到字幕轨。' + (okCount === results.length ? '取轨链路正常。' : '存在失败项，详见下表。'),
    okCount === results.length ? 'ok' : 'warn'
  );

  const rows = results
    .map((r) => {
      const innertube = r.steps.find((s) => s.source === 'innertube');
      const list = r.steps.find((s) => s.source === 'timedtext-list');
      const fetchStep = r.steps.find((s) => s.source === 'caption-fetch');
      const detail = fetchStep
        ? '抓取 ' + fetchStep.segments + ' 条' + (fetchStep.error ? '（' + fetchStep.error + '）' : '')
        : innertube && innertube.tracks
        ? 'innertube ' + innertube.tracks + ' 轨，未抓到内容'
        : list && list.tracks
        ? '列表 ' + list.tracks + ' 条，未抓到内容'
        : r.error || '无字幕轨';
      return (
        '<tr class="' + (r.ok ? 'vt-ok' : 'vt-bad') + '"><td>' + r.videoId + '</td>' +
        '<td>' + (innertube ? innertube.tracks : '-') + '</td>' +
        '<td>' + (list ? list.tracks : '-') + '</td>' +
        '<td>' + (fetchStep ? fetchStep.segments : 0) + '</td>' +
        '<td>' + r.ms + 'ms</td>' +
        '<td class="vt-detail">' + detail + '</td></tr>'
      );
    })
    .join('');
  $('run-table').innerHTML =
    '<table class="vt-table"><thead><tr><th>视频 ID</th><th>innertube 轨</th><th>列表</th><th>抓到字幕</th><th>耗时</th><th>说明</th></tr></thead><tbody>' +
    rows +
    '</tbody></table>';
}

async function importSubtitle() {
  let text = $('text').value;
  let format = 'auto';
  const file = $('file').files[0];
  if (file) {
    text = await file.text();
    format = (file.name.split('.').pop() || 'auto').toLowerCase();
  }
  if (!String(text || '').trim()) {
    show($('import-status'), '请选择字幕文件或粘贴字幕文本', 'warn');
    return;
  }
  show($('import-status'), '正在解析字幕…', 'info');
  const parsed = await chrome.runtime.sendMessage({ type: 'vt:caption:parse', text: text, format: format });
  if (!parsed || parsed.ok === false) {
    show($('import-status'), '解析失败：' + ((parsed && parsed.error) || '未知错误'), 'err');
    return;
  }
  const segments = parsed.data.segments;
  if (!segments.length) {
    show($('import-status'), '没有解析出字幕行，请检查格式', 'err');
    return;
  }
  const tabs = await chrome.tabs.query({ active: true, currentWindow: true });
  const tab = tabs[0];
  if (!tab || !/youtube\.com/.test(tab.url || '')) {
    show($('import-status'), '解析出 ' + segments.length + ' 条字幕。请切到已打开的 YouTube 视频页再点一次，就会渲染到播放器上。', 'warn');
    return;
  }
  const settings = await chrome.runtime.sendMessage({ type: 'vt:settings:get' });
  const videoId = (tab.url.match(/[?&]v=([A-Za-z0-9_-]+)/) || [])[1] || 'manual-' + Date.now();
  show($('import-status'), '解析出 ' + segments.length + ' 条字幕，正在翻译…', 'info');
  const res = await chrome.runtime.sendMessage({
    type: 'vt:translate:start',
    videoId: 'manual:' + videoId,
    title: '手动导入字幕',
    sourceLang: 'auto',
    sourceKind: 'manual',
    targetLang: settings.data.target.lang,
    segments: segments,
    force: true
  });
  if (!res || res.ok === false) {
    show($('import-status'), '翻译启动失败：' + ((res && res.error) || '未知错误'), 'err');
    return;
  }
  show($('import-status'), '已提交翻译（' + segments.length + ' 条），字幕会直接出现在播放器上。', 'ok');
}

async function fillFromCurrent() {
  const tabs = await chrome.tabs.query({ active: true, currentWindow: true });
  const tab = tabs[0];
  const url = tab && tab.url ? tab.url : '';
  const id = (url.match(/[?&]v=([A-Za-z0-9_-]+)/) || [])[1];
  if (!id) {
    show($('import-status'), '当前标签页不是 YouTube 视频页', 'warn');
    return;
  }
  const list = $('ids').value.split(/\r?\n/).filter(Boolean);
  list.push(id);
  $('ids').value = list.join('\n');
  show($('import-status'), '已加入当前视频 ' + id, 'ok');
}

$('btn-run').addEventListener('click', runSelfTest);
$('btn-import').addEventListener('click', importSubtitle);
$('btn-fill-current').addEventListener('click', fillFromCurrent);
$('btn-current').addEventListener('click', fillFromCurrent);
$('btn-preset').addEventListener('click', () => {
  $('ids').value = PRESET.join('\n');
  show($('run-status'), '已载入示例清单（' + PRESET.length + ' 个），点「开始自检」运行。', 'info');
});
$('btn-copy').addEventListener('click', async () => {
  if (!lastReport) {
    show($('run-status'), '还没有结果可复制', 'warn');
    return;
  }
  await navigator.clipboard.writeText(JSON.stringify(lastReport, null, 2));
  show($('run-status'), '结果已复制到剪贴板。', 'ok');
});

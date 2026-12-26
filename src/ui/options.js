import { LANGUAGES, PROVIDER_PRESETS, loadSettings, saveSettings } from '../core/settings.js';

let settings = null;

function $(id) {
  return document.getElementById(id);
}

function show(el, text, kind) {
  el.hidden = false;
  el.className = 'notice ' + (kind || 'info');
  el.textContent = text;
}

async function persist(patch) {
  settings = await saveSettings(patch);
}

function renderGlossary() {
  const box = $('glossary-rows');
  box.innerHTML = '';
  (settings.glossary || []).forEach((term, index) => {
    const row = document.createElement('div');
    row.className = 'vt-glossary-row';
    const src = document.createElement('input');
    src.type = 'text';
    src.placeholder = '原文术语，如 transformer';
    src.value = term.src || '';
    const dst = document.createElement('input');
    dst.type = 'text';
    dst.placeholder = '指定译法，如 Transformer 架构';
    dst.value = term.dst || '';
    const del = document.createElement('button');
    del.className = 'btn ghost';
    del.textContent = '删除';
    src.addEventListener('input', () => {
      settings.glossary[index].src = src.value;
      persist({ glossary: settings.glossary });
    });
    dst.addEventListener('input', () => {
      settings.glossary[index].dst = dst.value;
      persist({ glossary: settings.glossary });
    });
    del.addEventListener('click', async () => {
      settings.glossary.splice(index, 1);
      await persist({ glossary: settings.glossary });
      renderGlossary();
    });
    row.appendChild(src);
    row.appendChild(dst);
    row.appendChild(del);
    box.appendChild(row);
  });
  if (!settings.glossary.length) {
    const empty = document.createElement('p');
    empty.className = 'hint';
    empty.textContent = '暂无术语，点击「添加术语」开始。';
    box.appendChild(empty);
  }
}

function updatePreview() {
  const sub = settings.subtitle;
  const prev = $('preview');
  const orig = prev.querySelector('.vt-preview-orig');
  const trans = prev.querySelector('.vt-preview-trans');
  orig.style.color = sub.originalColor;
  trans.style.color = sub.translatedColor;
  trans.style.background = 'rgba(0,0,0,' + sub.bgOpacity + ')';
  trans.style.fontSize = Math.round(sub.fontSize * 0.9) + 'px';
  orig.style.fontSize = Math.round(sub.fontSize * 0.72) + 'px';
  prev.style.setProperty('--vt-hl', sub.highlightColor);
  if (sub.mode === 'translated') orig.style.display = 'none';
  else orig.style.display = '';
  if (sub.mode === 'off') {
    trans.style.opacity = '0.35';
    trans.textContent = '（字幕已隐藏）';
  } else {
    trans.style.opacity = '1';
    trans.textContent = '这是视频字幕的译文效果预览';
  }
}

function bindProvider() {
  $('preset').addEventListener('change', async (event) => {
    const preset = PROVIDER_PRESETS.find((p) => p.id === event.target.value);
    if (!preset) return;
    await persist({
      provider: { preset: preset.id, baseUrl: preset.baseUrl, translateModel: preset.translateModel, asrModel: preset.asrModel }
    });
    $('baseUrl').value = settings.provider.baseUrl;
    $('translateModel').value = settings.provider.translateModel;
    $('asrModel').value = settings.provider.asrModel;
  });

  $('baseUrl').addEventListener('change', (e) => persist({ provider: { baseUrl: e.target.value.trim() } }));
  $('apiKey').addEventListener('change', (e) => persist({ provider: { apiKey: e.target.value.trim() } }));
  $('translateModel').addEventListener('change', (e) => persist({ provider: { translateModel: e.target.value.trim() } }));
  $('asrModel').addEventListener('change', (e) => persist({ provider: { asrModel: e.target.value.trim() } }));
  $('temperature').addEventListener('change', (e) => persist({ provider: { temperature: Number(e.target.value) } }));
  $('timeoutSec').addEventListener('change', (e) => persist({ provider: { timeoutSec: Number(e.target.value) } }));
  $('targetLang').addEventListener('change', (e) => persist({ target: { lang: e.target.value } }));

  $('btn-test').addEventListener('click', async () => {
    const el = $('conn-result');
    show(el, '正在连接…', 'info');
    const res = await chrome.runtime.sendMessage({ type: 'vt:llm:test' });
    if (res && res.ok) {
      show(el, '连接正常 · 模型 ' + settings.provider.translateModel + ' · 可用模型 ' + res.data.models.length + ' 个 · 回显：' + (res.data.echo || 'ok'), 'ok');
    } else {
      show(el, '连接失败：' + ((res && res.error) || '未知错误'), 'err');
    }
  });

  $('btn-models').addEventListener('click', async () => {
    const el = $('conn-result');
    show(el, '正在拉取模型列表…', 'info');
    const res = await chrome.runtime.sendMessage({ type: 'vt:llm:models' });
    if (res && res.ok) {
      show(el, '可用模型：' + res.data.slice(0, 30).join('、'), 'ok');
    } else {
      show(el, '拉取失败：' + ((res && res.error) || '未知错误'), 'err');
    }
  });
}

function bindTranslation() {
  $('autoTranslate').addEventListener('change', (e) => persist({ target: { autoTranslate: e.target.checked } }));
  $('twoPass').addEventListener('change', (e) => persist({ translation: { twoPass: e.target.checked } }));
  $('autoRepair').addEventListener('change', (e) => persist({ translation: { autoRepair: e.target.checked } }));
  $('numbersMustMatch').addEventListener('change', (e) => persist({ translation: { numbersMustMatch: e.target.checked } }));
  $('glossaryEnabled').addEventListener('change', (e) => persist({ translation: { glossaryEnabled: e.target.checked } }));
  $('batchSize').addEventListener('change', (e) => persist({ translation: { batchSize: Number(e.target.value) } }));
  $('contextTurns').addEventListener('change', (e) => persist({ translation: { contextTurns: Number(e.target.value) } }));

  $('asrFallback').addEventListener('change', (e) => persist({ asr: { fallbackEnabled: e.target.checked } }));
  $('asrChunk').addEventListener('change', (e) => persist({ asr: { chunkSeconds: Number(e.target.value) } }));
  $('asrLanguage').addEventListener('change', (e) => persist({ asr: { language: e.target.value.trim() } }));
}

function bindSubtitle() {
  const map = {
    mode: 'mode',
    position: 'position',
    fontSize: 'fontSize',
    bottomOffset: 'bottomOffset',
    bgOpacity: 'bgOpacity',
    originalColor: 'originalColor',
    translatedColor: 'translatedColor',
    highlightColor: 'highlightColor',
    karaoke: 'karaoke',
    hideYouTubeCaption: 'hideYouTubeCaption'
  };
  Object.keys(map).forEach((id) => {
    const el = $(id);
    const handler = () => {
      const key = map[id];
      let value = el.type === 'checkbox' ? el.checked : el.value;
      if (['fontSize', 'bottomOffset', 'bgOpacity'].includes(key)) value = Number(value);
      persist({ subtitle: { [key]: value } }).then(updatePreview);
    };
    el.addEventListener('change', handler);
  });
}

function bindGlossary() {
  $('btn-add-term').addEventListener('click', async () => {
    settings.glossary = settings.glossary || [];
    settings.glossary.push({ src: '', dst: '' });
    await persist({ glossary: settings.glossary });
    renderGlossary();
  });

  $('btn-export-glossary').addEventListener('click', () => {
    const blob = new Blob([JSON.stringify(settings.glossary || [], null, 2)], { type: 'application/json' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = 'vt-glossary.json';
    a.click();
    setTimeout(() => URL.revokeObjectURL(url), 2000);
  });

  $('btn-import-glossary').addEventListener('click', () => $('file-glossary').click());
  $('file-glossary').addEventListener('change', async (event) => {
    const file = event.target.files[0];
    if (!file) return;
    try {
      const parsed = JSON.parse(await file.text());
      const list = Array.isArray(parsed) ? parsed : parsed.glossary || [];
      settings.glossary = list.filter((t) => t && (t.src || t.dst));
      await persist({ glossary: settings.glossary });
      renderGlossary();
    } catch (err) {
      show($('data-result'), '导入失败：' + err.message, 'err');
    }
  });
}

function bindData() {
  $('btn-clear-cache').addEventListener('click', async () => {
    const res = await chrome.runtime.sendMessage({ type: 'vt:cache:clear' });
    show($('data-result'), res && res.ok ? '缓存已清空。' : '清空失败：' + ((res && res.error) || ''), res && res.ok ? 'ok' : 'err');
  });

  $('btn-export-settings').addEventListener('click', () => {
    const safe = JSON.parse(JSON.stringify(settings));
    if (safe.provider) safe.provider.apiKey = '';
    const blob = new Blob([JSON.stringify(safe, null, 2)], { type: 'application/json' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = 'vt-settings.json';
    a.click();
    setTimeout(() => URL.revokeObjectURL(url), 2000);
  });

  $('btn-import-settings').addEventListener('click', () => $('file-settings').click());
  $('file-settings').addEventListener('change', async (event) => {
    const file = event.target.files[0];
    if (!file) return;
    try {
      const parsed = JSON.parse(await file.text());
      settings = await saveSettings(parsed);
      show($('data-result'), '设置已导入。', 'ok');
      await init();
    } catch (err) {
      show($('data-result'), '导入失败：' + err.message, 'err');
    }
  });
}

async function init() {
  settings = await loadSettings();

  const presetSel = $('preset');
  if (!presetSel.options.length) {
    PROVIDER_PRESETS.forEach((p) => {
      const opt = document.createElement('option');
      opt.value = p.id;
      opt.textContent = p.label;
      presetSel.appendChild(opt);
    });
  }
  presetSel.value = settings.provider.preset || 'openai';

  const langSel = $('targetLang');
  if (!langSel.options.length) {
    LANGUAGES.forEach((l) => {
      const opt = document.createElement('option');
      opt.value = l.code;
      opt.textContent = l.label;
      langSel.appendChild(opt);
    });
  }
  langSel.value = settings.target.lang;

  $('baseUrl').value = settings.provider.baseUrl;
  $('apiKey').value = settings.provider.apiKey || '';
  $('translateModel').value = settings.provider.translateModel;
  $('asrModel').value = settings.provider.asrModel;
  $('temperature').value = settings.provider.temperature;
  $('timeoutSec').value = settings.provider.timeoutSec;

  $('autoTranslate').checked = !!settings.target.autoTranslate;
  $('twoPass').checked = settings.translation.twoPass !== false;
  $('autoRepair').checked = settings.translation.autoRepair !== false;
  $('numbersMustMatch').checked = settings.translation.numbersMustMatch !== false;
  $('glossaryEnabled').checked = settings.translation.glossaryEnabled !== false;
  $('batchSize').value = settings.translation.batchSize;
  $('contextTurns').value = settings.translation.contextTurns;

  const asr = settings.asr || {};
  $('asrFallback').checked = asr.fallbackEnabled !== false;
  $('asrChunk').value = asr.chunkSeconds || 20;
  $('asrLanguage').value = asr.language || '';

  const sub = settings.subtitle;
  $('mode').value = sub.mode;
  $('position').value = sub.position;
  $('fontSize').value = sub.fontSize;
  $('bottomOffset').value = sub.bottomOffset;
  $('bgOpacity').value = sub.bgOpacity;
  $('originalColor').value = sub.originalColor;
  $('translatedColor').value = sub.translatedColor;
  $('highlightColor').value = sub.highlightColor;
  $('karaoke').checked = !!sub.karaoke;
  $('hideYouTubeCaption').checked = !!sub.hideYouTubeCaption;

  renderGlossary();
  updatePreview();
}

init();

bindProvider();
bindTranslation();
bindSubtitle();
bindGlossary();
bindData();

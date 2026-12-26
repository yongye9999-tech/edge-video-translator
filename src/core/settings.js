// 设置模型：存储于 chrome.storage.local，API Key 只保留在后台（background）读取。

export const SETTINGS_KEY = 'vt.settings';

export const LANGUAGES = [
  { code: 'zh-Hans', label: '简体中文' },
  { code: 'zh-Hant', label: '繁体中文' },
  { code: 'en', label: '英语' },
  { code: 'ja', label: '日语' },
  { code: 'ko', label: '韩语' },
  { code: 'fr', label: '法语' },
  { code: 'de', label: '德语' },
  { code: 'es', label: '西班牙语' },
  { code: 'ru', label: '俄语' },
  { code: 'pt', label: '葡萄牙语' },
  { code: 'it', label: '意大利语' },
  { code: 'ar', label: '阿拉伯语' }
];

export const PROVIDER_PRESETS = [
  {
    id: 'openai',
    label: 'OpenAI',
    baseUrl: 'https://api.openai.com/v1',
    translateModel: 'gpt-4o-mini',
    asrModel: 'whisper-1'
  },
  {
    id: 'deepseek',
    label: 'DeepSeek',
    baseUrl: 'https://api.deepseek.com/v1',
    translateModel: 'deepseek-chat',
    asrModel: 'whisper-1'
  },
  {
    id: 'zhipu',
    label: '智谱 GLM',
    baseUrl: 'https://open.bigmodel.cn/api/paas/v4',
    translateModel: 'glm-4-flash',
    asrModel: 'whisper-1'
  },
  {
    id: 'siliconflow',
    label: 'SiliconFlow',
    baseUrl: 'https://api.siliconflow.cn/v1',
    translateModel: 'Qwen/Qwen2.5-7B-Instruct',
    asrModel: 'FunAudioLLM/SenseVoiceSmall'
  },
  {
    id: 'custom',
    label: '自定义 / 本地（Ollama、LM Studio 等）',
    baseUrl: 'http://localhost:11434/v1',
    translateModel: 'qwen2.5:7b',
    asrModel: 'whisper-1'
  }
];

export const DEFAULT_SETTINGS = {
  version: 1,
  provider: {
    preset: 'openai',
    baseUrl: 'https://api.openai.com/v1',
    apiKey: '',
    translateModel: 'gpt-4o-mini',
    asrModel: 'whisper-1',
    temperature: 0.2,
    timeoutSec: 120
  },
  target: {
    lang: 'zh-Hans',
    autoTranslate: true
  },
  subtitle: {
    mode: 'bilingual',            // bilingual | translated | off
    fontSize: 22,
    lineHeight: 1.45,
    position: 'bottom',           // bottom | top
    bottomOffset: 78,
    maxWidth: 76,
    bgOpacity: 0.5,
    karaoke: true,
    highlightColor: '#ffd54f',
    originalColor: '#d7d7d7',
    translatedColor: '#ffffff',
    shadow: true,
    hideYouTubeCaption: true
  },
  translation: {
    batchSize: 24,
    contextTurns: 8,
    twoPass: true,
    autoRepair: true,
    numbersMustMatch: true,
    glossaryEnabled: true
  },
  asr: {
    chunkSeconds: 20,
    language: '',
    fallbackEnabled: true
  },
  glossary: [],
  cache: {
    enabled: true
  }
};

export function deepMerge(base, patch) {
  if (!patch || typeof patch !== 'object') return base;
  const out = Array.isArray(base) ? base.slice() : { ...base };
  for (const [key, value] of Object.entries(patch)) {
    if (value && typeof value === 'object' && !Array.isArray(value) && base && typeof base[key] === 'object' && base[key] !== null && !Array.isArray(base[key])) {
      out[key] = deepMerge(base[key], value);
    } else if (value !== undefined) {
      out[key] = value;
    }
  }
  return out;
}

export async function loadSettings() {
  const store = await chrome.storage.local.get(SETTINGS_KEY);
  return deepMerge(DEFAULT_SETTINGS, store[SETTINGS_KEY] || {});
}

export async function saveSettings(patch) {
  const current = await loadSettings();
  const next = deepMerge(current, patch);
  await chrome.storage.local.set({ [SETTINGS_KEY]: next });
  return next;
}

/** 去掉密钥后的设置，用于内容脚本与设置页展示。 */
export function publicSettings(settings) {
  const copy = JSON.parse(JSON.stringify(settings));
  if (copy.provider) copy.provider.apiKey = '';
  copy.provider = copy.provider || {};
  copy.provider.hasKey = Boolean(settings?.provider?.apiKey);
  return copy;
}

export function langLabel(code) {
  const hit = LANGUAGES.find((l) => l.code === code);
  return hit ? hit.label : code;
}

export function providerLabel(settings) {
  const preset = PROVIDER_PRESETS.find((p) => p.id === settings?.provider?.preset);
  return preset ? preset.label : '自定义';
}

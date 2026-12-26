// OpenAI 兼容的 LLM 客户端（仅在 background 中运行，API Key 不进入页面上下文）。

import { loadSettings } from './settings.js';

export class LlmError extends Error {
  constructor(message, status, code) {
    super(message);
    this.name = 'LlmError';
    this.status = status;
    this.code = code;
  }
}

function endpoint(base, path) {
  return (base || '').replace(/\/+$/, '') + path;
}

async function request(url, init, timeoutMs) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs || 120000);
  try {
    const res = await fetch(url, { ...init, signal: controller.signal });
    const raw = await res.text();
    let data = null;
    try {
      data = raw ? JSON.parse(raw) : null;
    } catch (_) {
      data = null;
    }
    if (!res.ok) {
      const msg =
        (data && (data.error?.message || data.message)) ||
        (raw || '').slice(0, 400) ||
        'HTTP ' + res.status;
      throw new LlmError(msg, res.status, 'http_' + res.status);
    }
    return { data, raw };
  } catch (err) {
    if (err instanceof LlmError) throw err;
    if (err && err.name === 'AbortError') {
      throw new LlmError('请求超时，请检查网络或调大「超时秒数」设置', 0, 'timeout');
    }
    throw new LlmError((err && err.message) || '网络错误', 0, 'network');
  } finally {
    clearTimeout(timer);
  }
}

function extractContent(data) {
  const choice = data && data.choices && data.choices[0];
  if (!choice) return '';
  const content = choice.message ? choice.message.content : choice.text;
  if (typeof content === 'string') return content;
  if (Array.isArray(content)) {
    return content.map((part) => (typeof part === 'string' ? part : part?.text || '')).join('');
  }
  return '';
}

function authHeaders(key, json) {
  const headers = { Authorization: 'Bearer ' + key };
  if (json) headers['Content-Type'] = 'application/json';
  return headers;
}

/**
 * 发起一次对话补全，返回纯文本内容。
 * 兼容 OpenAI / DeepSeek / 智谱 / Ollama 等 /v1/chat/completions 端点。
 */
export async function chat({ messages, temperature, jsonMode = true, model, maxTokens }) {
  const settings = await loadSettings();
  const key = (settings.provider.apiKey || '').trim();
  if (!key) {
    throw new LlmError('尚未配置 API Key，请打开扩展「设置」页填写', 401, 'no_api_key');
  }
  const body = {
    model: model || settings.provider.translateModel || 'gpt-4o-mini',
    messages,
    temperature: temperature ?? settings.provider.temperature ?? 0.2
  };
  if (maxTokens) body.max_tokens = maxTokens;
  if (jsonMode) body.response_format = { type: 'json_object' };

  const url = endpoint(settings.provider.baseUrl, '/chat/completions');
  const timeout = (settings.provider.timeoutSec || 120) * 1000;

  try {
    const { data } = await request(
      url,
      { method: 'POST', headers: authHeaders(key, true), body: JSON.stringify(body) },
      timeout
    );
    return { text: extractContent(data), raw: data };
  } catch (err) {
    // 部分兼容端点不支持 response_format，去掉后重试一次。
    if (jsonMode && err instanceof LlmError && err.status === 400 && /response_format|json_object/i.test(err.message || '')) {
      delete body.response_format;
      const { data } = await request(
        url,
        { method: 'POST', headers: authHeaders(key, true), body: JSON.stringify(body) },
        timeout
      );
      return { text: extractContent(data), raw: data, degraded: true };
    }
    throw err;
  }
}

export async function listModels() {
  const settings = await loadSettings();
  const key = (settings.provider.apiKey || '').trim();
  if (!key) throw new LlmError('尚未配置 API Key', 401, 'no_api_key');
  const { data } = await request(
    endpoint(settings.provider.baseUrl, '/models'),
    { method: 'GET', headers: authHeaders(key, false) },
    30000
  );
  const ids = (data && data.data ? data.data : [])
    .map((m) => m.id)
    .filter(Boolean)
    .sort();
  return ids;
}

/** 连通性自检：拉模型列表 + 发一条极短消息。 */
export async function testConnection() {
  const models = await listModels();
  const { text } = await chat({
    messages: [{ role: 'user', content: 'reply with the single word: ok' }],
    jsonMode: false,
    maxTokens: 16
  });
  return { models, echo: (text || '').trim().slice(0, 40) };
}

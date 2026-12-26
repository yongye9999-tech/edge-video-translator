// Whisper 兼容接口：仅在没有官方字幕轨时用于实时听写兜底。

import { loadSettings } from './settings.js';

function endpoint(base, path) {
  return (base || '').replace(/\/+$/, '') + path;
}

export function base64ToBytes(b64) {
  const binary = atob(b64);
  const out = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) out[i] = binary.charCodeAt(i);
  return out;
}

export async function transcribeBytes(base64, options) {
  const opts = options || {};
  const settings = await loadSettings();
  const key = (settings.provider.apiKey || '').trim();
  if (!key) throw new Error('尚未配置 API Key，无法使用语音识别兜底');

  const url = endpoint(settings.provider.baseUrl, '/audio/transcriptions');
  const build = (verbose) => {
    const form = new FormData();
    form.append('file', new Blob([base64ToBytes(base64)], { type: opts.mime || 'audio/webm' }), opts.filename || 'chunk.webm');
    form.append('model', settings.provider.asrModel || 'whisper-1');
    if (verbose) {
      form.append('response_format', 'verbose_json');
      form.append('timestamp_granularities[]', 'segment');
    } else {
      form.append('response_format', 'json');
    }
    if (settings.asr && settings.asr.language) form.append('language', settings.asr.language);
    if (opts.prompt) form.append('prompt', String(opts.prompt).slice(-700));
    return form;
  };

  const send = async (verbose) => {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), (settings.provider.timeoutSec || 120) * 1000);
    try {
      const res = await fetch(url, {
        method: 'POST',
        headers: { Authorization: 'Bearer ' + key },
        body: build(verbose),
        signal: controller.signal
      });
      const raw = await res.text();
      let data = null;
      try {
        data = raw ? JSON.parse(raw) : null;
      } catch (_) {
        data = null;
      }
      if (!res.ok) {
        const msg = (data && (data.error && data.error.message ? data.error.message : data.message)) || raw.slice(0, 300) || 'HTTP ' + res.status;
        const err = new Error(msg);
        err.status = res.status;
        throw err;
      }
      return data;
    } finally {
      clearTimeout(timer);
    }
  };

  let data;
  try {
    data = await send(true);
  } catch (err) {
    if (err.status === 400 && /verbose_json|timestamp/i.test(err.message || '')) {
      data = await send(false);
    } else {
      throw err;
    }
  }

  const segments = [];
  if (data && Array.isArray(data.segments)) {
    for (const s of data.segments) {
      const text = String(s.text || '').trim();
      if (!text) continue;
      segments.push({ start: Number(s.start) || 0, end: Number(s.end) || 0, text });
    }
  }
  const text = data && data.text ? String(data.text).trim() : segments.map((s) => s.text).join(' ');
  return { segments, text };
}

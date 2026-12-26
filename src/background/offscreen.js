// 离屏文档：捕获标签页音频并切块送回后台（仅在没有官方字幕时使用）。

let recorder = null;
let pending = [];
let chunkIndex = 0;
let timer = null;
const CHUNK_MS = 20000;

chrome.runtime.onMessage.addListener(function (msg, sender, sendResponse) {
  if (msg.type === 'vt:asr:start') {
    start(msg.streamId).catch(function (err) {
      chrome.runtime.sendMessage({ type: 'vt:asr:error', message: err.message });
    });
    sendResponse({ ok: true });
    return true;
  }
  if (msg.type === 'vt:asr:stop') {
    stop();
    sendResponse({ ok: true });
    return true;
  }
});

function encodeBase64(buffer) {
  const bytes = new Uint8Array(buffer);
  let binary = '';
  const step = 0x8000;
  for (let i = 0; i < bytes.length; i += step) {
    binary += String.fromCharCode.apply(null, bytes.subarray(i, i + step));
  }
  return btoa(binary);
}

async function start(streamId) {
  stop();
  const stream = await navigator.mediaDevices.getUserMedia({
    audio: { mandatory: { chromeMediaSource: 'tab', chromeMediaSourceId: streamId } },
    video: false
  });
  const mime = MediaRecorder.isTypeSupported('audio/webm;codecs=opus') ? 'audio/webm;codecs=opus' : 'audio/webm';
  recorder = new MediaRecorder(stream, { mimeType: mime });
  pending = [];
  chunkIndex = 0;
  recorder.ondataavailable = function (event) {
    if (event.data && event.data.size > 0) pending.push(event.data);
  };
  recorder.start(500);
  timer = setInterval(flush, CHUNK_MS);
  chrome.runtime.sendMessage({ type: 'vt:asr:started' });
}

async function flush() {
  if (!recorder || recorder.state !== 'recording' || !pending.length) return;
  const data = pending;
  pending = [];
  const blob = new Blob(data, { type: recorder.mimeType });
  const buffer = await blob.arrayBuffer();
  chrome.runtime.sendMessage({
    type: 'vt:asr:chunk',
    data: encodeBase64(buffer),
    mime: recorder.mimeType,
    index: chunkIndex++
  });
}

function stop() {
  if (timer) {
    clearInterval(timer);
    timer = null;
  }
  if (recorder && recorder.state !== 'inactive') {
    try {
      recorder.stop();
    } catch (_) {
      // ignore
    }
  }
  if (recorder) {
    recorder.stream.getTracks().forEach(function (t) { t.stop(); });
    recorder = null;
  }
  pending = [];
}

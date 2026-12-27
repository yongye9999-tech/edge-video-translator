// MAIN world（document_start 注入）：在页面最早阶段挂上网络监听，
// 把播放器发出的字幕请求地址记下来。
//
// 为什么必须有它：扩展原本靠 performance.getEntriesByType('resource')
// 去找那条带 PoToken 的 timedtext 请求，但资源计时缓冲区默认只有 250 条，
// YouTube 页面很快就会把它挤掉——实测同一条字幕请求几十秒后就查不到了。
// 直播流尤其致命：要等十几秒才出现的滚动字幕请求正好在这期间被挤掉。
(function () {
  if (window.__VT_CAPTION_URLS__) return;
  var urls = [];
  var MAX = 300;
  window.__VT_CAPTION_URLS__ = urls;

  function record(u) {
    if (typeof u !== 'string') return;
    if (u.indexOf('/api/timedtext') === -1) return;
    if (urls.indexOf(u) !== -1) return;
    urls.push(u);
    if (urls.length > MAX) urls.splice(0, urls.length - MAX);
  }

  try {
    var origFetch = window.fetch;
    if (typeof origFetch === 'function') {
      window.fetch = function (input) {
        try {
          record(typeof input === 'string' ? input : input && input.url);
        } catch (e) {
          // ignore
        }
        return origFetch.apply(this, arguments);
      };
    }
  } catch (e) {
    // ignore
  }

  try {
    var origOpen = XMLHttpRequest.prototype.open;
    XMLHttpRequest.prototype.open = function (method, url) {
      try {
        record(url);
      } catch (e) {
        // ignore
      }
      return origOpen.apply(this, arguments);
    };
  } catch (e) {
    // ignore
  }

  try {
    var origSendBeacon = navigator.sendBeacon && navigator.sendBeacon.bind(navigator);
    if (origSendBeacon) {
      navigator.sendBeacon = function (url) {
        try {
          record(url);
        } catch (e) {
          // ignore
        }
        return origSendBeacon(url);
      };
    }
  } catch (e) {
    // ignore
  }
})();

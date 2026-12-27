// 内容脚本共享命名空间与工具函数。
(function () {
  var VT = (window.VT = window.VT || {});

  VT.state = {
    videoId: null,
    title: '',
    sourceLang: '',
    sourceKind: '',
    sourceLabel: '',
    segments: [],
    translations: new Map(),
    issues: new Map(),
    status: 'idle',
    done: 0,
    total: 0,
    message: '',
    mode: 'bilingual',
    settings: null,
    activeIndex: -1,
    panelOpen: false
  };

  // 给每个后台请求加超时：网络不稳时请求可能一直不返回，
  // 没有超时整个界面就会永久卡住，用户只能刷新页面。
  function withTimeout(promise, ms, message) {
    return new Promise(function (resolve, reject) {
      var settled = false;
      var timer = setTimeout(function () {
        if (settled) return;
        settled = true;
        reject(new Error(message || '请求超时'));
      }, ms);
      promise.then(
        function (value) {
          if (settled) return;
          settled = true;
          clearTimeout(timer);
          resolve(value);
        },
        function (err) {
          if (settled) return;
          settled = true;
          clearTimeout(timer);
          reject(err);
        }
      );
    });
  }

  VT.util = {
    send: function (msg) {
      return withTimeout(chrome.runtime.sendMessage(msg), 40000, '后台响应超时，请点徽标重试').then(function (res) {
        if (!res) throw new Error('后台无响应');
        if (res.ok === false) throw new Error(res.error || '后台返回错误');
        return res.data;
      });
    },
    fmtTime: function (sec) {
      sec = Math.max(0, Number(sec) || 0);
      var h = Math.floor(sec / 3600);
      var m = Math.floor((sec % 3600) / 60);
      var s = Math.floor(sec % 60);
      var pad = function (n) { return String(n).padStart(2, '0'); };
      return (h > 0 ? pad(h) + ':' : '') + pad(m) + ':' + pad(s);
    },
    escapeHtml: function (text) {
      return String(text == null ? '' : text)
        .replace(/&/g, '&amp;')
        .replace(/</g, '&lt;')
        .replace(/>/g, '&gt;')
        .replace(/"/g, '&quot;');
    },
    download: function (filename, content, mime) {
      var blob = new Blob([content], { type: (mime || 'text/plain') + ';charset=utf-8' });
      var url = URL.createObjectURL(blob);
      var a = document.createElement('a');
      a.href = url;
      a.download = filename;
      a.style.display = 'none';
      document.body.appendChild(a);
      a.click();
      setTimeout(function () {
        document.body.removeChild(a);
        URL.revokeObjectURL(url);
      }, 2000);
    },
    isCJKTarget: function () {
      var lang = (VT.state.settings && VT.state.settings.target && VT.state.settings.target.lang) || '';
      return lang.indexOf('zh') === 0;
    }
  };
})();

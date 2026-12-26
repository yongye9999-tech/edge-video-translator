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

  VT.util = {
    send: function (msg) {
      return chrome.runtime.sendMessage(msg).then(function (res) {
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

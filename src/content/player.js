// YouTube 播放器适配层：播放时间、视频元素、跳转、SPA 导航监听。
(function () {
  var VT = window.VT;
  var navListeners = [];

  function videoEl() {
    return (
      document.querySelector('#movie_player video') ||
      document.querySelector('video.html5-main-video') ||
      document.querySelector('video')
    );
  }

  VT.player = {
    video: videoEl,
    container: function () {
      return document.getElementById('movie_player') || document.querySelector('.html5-video-player');
    },
    currentTime: function () {
      var v = videoEl();
      return v ? v.currentTime : 0;
    },
    duration: function () {
      var v = videoEl();
      return v && isFinite(v.duration) ? v.duration : 0;
    },
    isPlaying: function () {
      var v = videoEl();
      return !!v && !v.paused && !v.ended;
    },
    isAdShowing: function () {
      var v = videoEl();
      if (v && v.classList.contains('ytp-ad-video')) return true;
      return !!document.querySelector('.ytp-ad-player-overlay, .ytp-ad-module, .ytp-ad-preview-container');
    },
    seek: function (t) {
      var v = videoEl();
      if (v) {
        try {
          v.currentTime = t;
        } catch (e) {
          // ignore
        }
      }
    },
    title: function () {
      var el =
        document.querySelector('h1.ytd-watch-metadata yt-formatted-string') ||
        document.querySelector('#title h1') ||
        document.querySelector('h1.title');
      return (el && el.textContent ? el.textContent.trim() : document.title) || '';
    },
    onNavigate: function (cb) {
      navListeners.push(cb);
    }
  };

  function fire() {
    navListeners.forEach(function (cb) {
      try { cb(); } catch (e) { /* ignore */ }
    });
  }

  window.addEventListener('yt-navigate-finish', fire);
  window.addEventListener('yt-page-data-updated', fire);
  window.addEventListener('popstate', fire);

  var lastHref = location.href;
  setInterval(function () {
    if (location.href !== lastHref) {
      lastHref = location.href;
      fire();
    }
  }, 600);
})();

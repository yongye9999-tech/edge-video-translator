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
      // 注意：.ytp-ad-module / .ytp-ad-preview-container 在没有广告时也常驻 DOM，
      // 用它们判断会把整段视频误判成广告，导致字幕一直不显示。
      var container = document.getElementById('movie_player');
      if (container && container.classList.contains('ad-showing')) return true;
      var v = videoEl();
      if (v && v.classList.contains('ytp-ad-video')) return true;
      var overlay = document.querySelector('.ytp-ad-player-overlay');
      if (overlay && overlay.getClientRects().length > 0) return true;
      return false;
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
    isLive: function () {
      try {
        var mp = document.getElementById('movie_player');
        if (mp) {
          // 播放器自己报告的直播状态最准。
          // 注意：页面上的「直播」徽标在直播回放（归档直播）里也会出现，
          // 只看徽标会把回放误判成真直播。
          try {
            if (typeof mp.getPlayerResponse === 'function') {
              var pr = mp.getPlayerResponse();
              if (typeof pr === 'string') pr = JSON.parse(pr);
              if (pr && pr.videoDetails && pr.videoDetails.isLive === true) return true;
              if (pr && pr.videoDetails && pr.videoDetails.isLive === false) return false;
            }
          } catch (e) {
            // ignore
          }
          if (mp.classList.contains('ytp-live')) return true;
        }
        var badge = document.querySelector('#vt-live-badge, .ytp-title-live');
        if (badge) return true;
      } catch (e) {
        // ignore
      }
      return false;
    },
    videoId: function () {
      try {
        var v = new URLSearchParams(location.search).get('v');
        if (v) return v;
      } catch (e) {
        // ignore
      }
      try {
        // /shorts/<id>、/live/<id>、/embed/<id> 的视频 ID 在路径里，没有 ?v=
        var m = location.pathname.match(/^\/(?:shorts|live|embed|v)\/([^/?]+)/);
        if (m && m[1]) return m[1];
      } catch (e) {
        // ignore
      }
      try {
        var meta = document.querySelector('meta[itemprop="videoId"]');
        if (meta && meta.content) return meta.content;
      } catch (e) {
        // ignore
      }
      return null;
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

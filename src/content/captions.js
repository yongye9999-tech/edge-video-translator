// 字幕轨获取：五级回退 + 逐级诊断。
// 1) 页面播放器对象 / ytInitialPlayerResponse / ytplayer 配置
// 2) innertube 官方 player 接口（自动字幕最可靠来源）
// 3) timedtext 列表接口（人工字幕语言枚举）
(function () {
  var VT = window.VT;

  function pickTrack(tracks) {
    if (!tracks || !tracks.length) return null;
    var manual = tracks.filter(function (t) { return t.kind !== 'asr'; });
    var asr = tracks.filter(function (t) { return t.kind === 'asr'; });
    var pool = manual.length ? manual : asr;
    var english = pool.filter(function (t) { return /^en/i.test(t.languageCode || ''); });
    return english[0] || pool[0];
  }

  // 拼接只属于当前视频的字幕地址，避免 SPA 切换后拿到上一个视频的字幕
  function trackUrlFor(track, videoId) {
    var url = track.baseUrl || '';
    if (!videoId) return url;
    if (url.indexOf('v=' + videoId) !== -1) return url;
    var rebuilt = url.replace(/([?&])v=[^&]*/, '$1v=' + videoId);
    rebuilt = rebuilt.replace(/([?&])(sig|pot|potc|signature)=[^&]*/g, '$1').replace(/[?&]+$/, '');
    return rebuilt;
  }

  VT.captions = {
    detect: async function () {
      var urlId = new URLSearchParams(location.search).get('v');
      var tracks = [];
      var diag = { sources: [], probeError: null, innertube: null, list: null };

      function add(list, origin) {
        (list || []).forEach(function (t) {
          if (!t || !t.baseUrl) return;
          for (var i = 0; i < tracks.length; i++) {
            if (tracks[i].baseUrl === t.baseUrl) return;
          }
          t.origin = origin;
          tracks.push(t);
        });
      }

      // 第 1 级：页面内数据
      try {
        var probe = await VT.util.send({ type: 'vt:probe', probe: 'playerResponse' });
        diag.sources = (probe && probe.sources) || [];
        if (probe && probe.errors && probe.errors.length) diag.probeError = probe.errors.join('；');
        var owner = (probe && probe.videoId) || null;
        ((probe && probe.captionTracks) || []).forEach(function (t) {
          var trackOwner = t.sourceVideoId || owner;
          if (!urlId || !trackOwner || trackOwner === urlId) add([t], 'page');
        });
      } catch (err) {
        diag.probeError = err.message;
      }

      // 第 2 级：innertube 官方接口
      if (!tracks.length && urlId) {
        try {
          var it = await VT.util.send({ type: 'vt:innertube', videoId: urlId });
          diag.innertube = it;
          add(it && it.tracks, 'innertube:' + ((it && it.client) || '?'));
        } catch (err) {
          diag.innertube = { error: err.message };
        }
      }

      // 第 3 级：timedtext 列表
      if (!tracks.length && urlId) {
        try {
          var list = await VT.util.send({ type: 'vt:caption-list', videoId: urlId });
          diag.list = list;
          add(list && list.tracks, 'list');
        } catch (err) {
          diag.list = { error: err.message };
        }
      }

      var videoId = urlId || (diag.sources[0] && diag.sources[0].videoId) || null;
      return {
        videoId: videoId,
        title: VT.player.title(),
        tracks: tracks,
        chosen: pickTrack(tracks),
        diag: diag
      };
    },

    load: async function (track, videoId) {
      var url = trackUrlFor(track, videoId);
      var data = await VT.util.send({ type: 'vt:caption', url: url });
      var segments = (data && data.segments) || [];
      if (!segments.length && videoId && track.languageCode) {
        // 兜底：直接按语言请求（部分人工字幕无需签名即可取到）
        var fallback =
          'https://www.youtube.com/api/timedtext?v=' +
          encodeURIComponent(videoId) +
          '&lang=' +
          encodeURIComponent(track.languageCode) +
          '&fmt=json3';
        try {
          var alt = await VT.util.send({ type: 'vt:caption', url: fallback });
          segments = (alt && alt.segments) || [];
        } catch (_) {
          // ignore
        }
      }
      return segments;
    },

    loadByUrl: async function (url) {
      var data = await VT.util.send({ type: 'vt:caption', url: url });
      return (data && data.segments) || [];
    }
  };
})();

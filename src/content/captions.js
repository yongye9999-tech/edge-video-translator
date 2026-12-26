// 字幕轨选择：优先人工字幕，其次自动字幕；同语言优先。
(function () {
  var VT = window.VT;

  function pickTrack(tracks) {
    if (!tracks || !tracks.length) return null;
    var manual = tracks.filter(function (t) { return t.kind !== 'asr'; });
    var auto = tracks.filter(function (t) { return t.kind === 'asr'; });
    var pool = manual.length ? manual : auto;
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
      var sources = [];
      try {
        var a = await VT.util.send({ type: 'vt:probe', probe: 'playerResponse' });
        if (a && (!urlId || a.videoId === urlId)) sources.push(a);
      } catch (_) {
        // ignore
      }
      try {
        var b = await VT.util.send({ type: 'vt:probe', probe: 'playerConfig' });
        if (b && b.captionTracks && b.captionTracks.length && (!urlId || b.videoId === urlId)) sources.push(b);
      } catch (_) {
        // ignore
      }

      var tracks = [];
      sources.forEach(function (src) {
        (src.captionTracks || []).forEach(function (t) {
          for (var i = 0; i < tracks.length; i++) {
            if (tracks[i].baseUrl === t.baseUrl) return;
          }
          tracks.push(t);
        });
      });

      var videoId = urlId || (sources[0] && sources[0].videoId) || null;
      var title = (sources[0] && sources[0].title) || VT.player.title();
      return {
        videoId: videoId,
        title: title,
        lengthSeconds: (sources[0] && sources[0].lengthSeconds) || 0,
        tracks: tracks,
        chosen: pickTrack(tracks)
      };
    },
    load: async function (track, videoId) {
      var url = trackUrlFor(track, videoId);
      var data = await VT.util.send({ type: 'vt:caption', url: url });
      var segments = (data && data.segments) || [];
      if (!segments.length && videoId) {
        // 兜底：直接请求人工字幕轨（部分视频无需签名即可取到）
        var lang = track.languageCode || 'en';
        var fallback = 'https://www.youtube.com/api/timedtext?v=' + videoId + '&lang=' + lang + '&fmt=json3';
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

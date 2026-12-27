// 字幕轨获取：优先复用播放器自己发出的带 PoToken 请求（唯一在真实站点验证可行的方式），
// 其次才走签名地址 / innertube / timedtext 列表。
(function () {
  var VT = window.VT;

  function sleep(ms) {
    return new Promise(function (resolve) { setTimeout(resolve, ms); });
  }

  function pickTrack(tracks) {
    if (!tracks || !tracks.length) return null;
    var manual = tracks.filter(function (t) { return t.kind !== 'asr'; });
    var asr = tracks.filter(function (t) { return t.kind === 'asr'; });
    var pool = manual.length ? manual : asr;
    var english = pool.filter(function (t) { return /^en/i.test(t.languageCode || ''); });
    return english[0] || pool[0];
  }

  function trackUrlFor(track, videoId) {
    var url = track.baseUrl || '';
    if (!videoId) return url;
    if (url.indexOf('v=' + videoId) !== -1) return url;
    var rebuilt = url.replace(/([?&])v=[^&]*/, '$1v=' + videoId);
    rebuilt = rebuilt.replace(/([?&])(sig|pot|potc|signature)=[^&]*/g, '$1').replace(/[?&]+$/, '');
    return rebuilt;
  }

  // 过滤掉不属于当前视频的字幕地址。
  // 页面上经常同时出现广告视频、预加载视频的字幕请求，
  // 抓错会把别的视频的字幕当成当前视频的字幕翻译出来。
  function filterByVideo(urls, videoId) {
    if (!videoId) return urls;
    var own = [];
    for (var i = 0; i < urls.length; i++) {
      var m = urls[i].match(/[?&]v=([^&]+)/);
      if (!m || m[1] === videoId) own.push(urls[i]);
    }
    return own;
  }

  // 排序：优先原始轨（无 tlang）、优先带 fmt=json3
  function sortPlayerUrls(urls) {
    return urls.slice().sort(function (a, b) {
      var at = a.indexOf('tlang=') !== -1 ? 1 : 0;
      var bt = b.indexOf('tlang=') !== -1 ? 1 : 0;
      if (at !== bt) return at - bt;
      var af = a.indexOf('fmt=json3') !== -1 ? 0 : 1;
      var bf = b.indexOf('fmt=json3') !== -1 ? 0 : 1;
      return af - bf;
    });
  }

  VT.captions = {
    // 复用播放器的字幕请求：抓取 → 解析。
    // 实测 YouTube 冷启动时，同一条带 pot 的地址可能先返回 200 + 空 body
    // （自动字幕还没就绪 / pot 尚未生效），稍后重试同一地址即可拿到完整内容，
    // 所以这里对空体做退避重试；仍不行再让播放器重新签一条新地址。
    // 最近一次取轨的统计信息，供上层判断「是不是根本没拿到播放器的字幕请求」
    stats: null,

    loadFromPlayer: async function (opts) {
      opts = opts || {};
      // 直播的字幕是滚动生成的，请求会晚十几秒才出现，预算放宽一些
      var live = VT.player.isLive();
      var deadline = Date.now() + (opts.deadlineMs || (live ? 90000 : 25000));
      var refreshed = false;
      var dead = {};
      var round = 0;
      var sawUrl = false;
      var noUrlSince = Date.now();
      var stats = { sawUrl: false, rounds: 0, bailedNoUrl: false, live: live };

      while (Date.now() < deadline) {
        round += 1;
        var info = await VT.util.send({ type: 'vt:caption:player-urls', mode: 'collect' });
        var rawUrls = (info && info.urls) || [];
        var urls = sortPlayerUrls(filterByVideo(rawUrls, VT.player.videoId()));
        if (urls.length) {
          sawUrl = true;
          stats.sawUrl = true;
          noUrlSince = Date.now();
        } else if (rawUrls.length && round === 1) {
          // 页面上只有别的视频（广告/预加载）的字幕请求，记下来便于排查
          stats.otherVideoUrls = rawUrls.slice(0, 3);
        }
        // 最新的地址优先（pot 越新越可能已生效）；其余地址只在前两轮补充尝试
        var candidates = [];
        if (urls.length) candidates.push(urls[urls.length - 1]);
        if (round <= 2) {
          for (var i = urls.length - 1; i >= 0 && candidates.length < 2; i--) {
            if (!dead[urls[i]] && candidates.indexOf(urls[i]) === -1) candidates.push(urls[i]);
          }
        }
        for (var j = 0; j < candidates.length; j++) {
          var url = candidates[j];
          var res = await VT.util.send({ type: 'vt:caption:fetch', url: url });
          var text = res && res.text ? String(res.text) : '';
          if (text && text.trim().charAt(0) === '{') {
            var parsed = await VT.util.send({ type: 'vt:caption:parse-raw', text: text });
            if (parsed && parsed.segments && parsed.segments.length) {
              return parsed.segments;
            }
          }
          dead[url] = true;
        }
        // 仍是空的：让播放器重新签一条地址（pot 可能已失效），之后按退避重试
        // 直播页的字幕按钮不吃合成点击，点了也没用，跳过
        if (!refreshed && !live) {
          refreshed = true;
          await VT.util.send({ type: 'vt:caption:player-urls', mode: 'refresh' });
          await sleep(1500);
        } else {
          await sleep(2500);
        }
        // 早退：一直连一条播放器的字幕请求都没看到，说明这条路根本没数据。
        // 直播页典型场景是 CC 没打开（YouTube 的字幕按钮只认真人点击，脚本点不动），
        // 再等下去只是白等，直接返回让上层提示用户去开 CC。
        if (opts.bailIfNoUrl && !sawUrl && Date.now() - noUrlSince > (opts.noUrlGraceMs || 25000)) {
          stats.bailedNoUrl = true;
          break;
        }
      }
      stats.rounds = round;
      VT.captions.stats = stats;
      return [];
    },

    detect: async function () {
      var urlId = VT.player.videoId();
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

      try {
        var probe = await VT.util.send({ type: 'vt:probe', probe: 'playerResponse' });
        diag.sources = (probe && probe.sources) || [];
        // 字幕按钮状态：直播要靠它判断「这个直播有没有字幕 / CC 开没开」
        try {
          diag.cc = await VT.util.send({ type: 'vt:probe', probe: 'ccState' });
        } catch (ccErr) {
          diag.cc = null;
        }
        if (probe && probe.errors && probe.errors.length) diag.probeError = probe.errors.join('；');
        var owner = (probe && probe.videoId) || null;
        ((probe && probe.captionTracks) || []).forEach(function (t) {
          var trackOwner = t.sourceVideoId || owner;
          if (!urlId || !trackOwner || trackOwner === urlId) add([t], 'page');
        });
      } catch (err) {
        diag.probeError = err.message;
      }

      if (!tracks.length && urlId) {
        try {
          var it = await VT.util.send({ type: 'vt:innertube', videoId: urlId });
          diag.innertube = it;
          add(it && it.tracks, 'innertube:' + ((it && it.client) || '?'));
        } catch (err) {
          diag.innertube = { error: err.message };
        }
      }

      if (!tracks.length && urlId) {
        try {
          var list = await VT.util.send({ type: 'vt:caption-list', videoId: urlId });
          diag.list = list;
          add(list && list.tracks, 'list');
        } catch (err) {
          diag.list = { error: err.message };
        }
      }

      return {
        videoId: urlId,
        title: VT.player.title(),
        tracks: tracks,
        chosen: pickTrack(tracks),
        diag: diag
      };
    },

    load: async function (track, videoId) {
      // 第 1 优先：播放器实际使用的带 pot 地址（真实站点唯一可行路径）
      // bailIfNoUrl：一直拿不到播放器的字幕请求就别死等（直播页尤其明显）
      try {
        var viaPlayer = await VT.captions.loadFromPlayer({ bailIfNoUrl: true, noUrlGraceMs: 20000 });
        if (viaPlayer.length) return viaPlayer;
      } catch (err) {
        // 继续走后备路径
      }

      // 第 2 优先：签名地址原样请求
      if (track) {
        var url = trackUrlFor(track, videoId);
        try {
          var data = await VT.util.send({ type: 'vt:caption', url: url });
          var segments = (data && data.segments) || [];
          if (segments.length) return segments;
        } catch (err) {
          // ignore
        }
      }

      // 第 3 优先：按语言直接请求（部分人工字幕无需签名）
      if (videoId && track && track.languageCode) {
        var fallback =
          'https://www.youtube.com/api/timedtext?v=' +
          encodeURIComponent(videoId) +
          '&lang=' +
          encodeURIComponent(track.languageCode) +
          '&fmt=json3';
        try {
          var alt = await VT.util.send({ type: 'vt:caption', url: fallback });
          if (alt && alt.segments && alt.segments.length) return alt.segments;
        } catch (err) {
          // ignore
        }
      }
      return [];
    },

    loadByUrl: async function (url) {
      var data = await VT.util.send({ type: 'vt:caption', url: url });
      return (data && data.segments) || [];
    }
  };
})();

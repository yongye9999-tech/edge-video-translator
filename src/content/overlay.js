// 播放器内字幕渲染：双语/纯译文、逐词高亮、进度徽标、样式配置。
(function () {
  var VT = window.VT;

  function isCJK(text) {
    return /[\u4e00-\u9fff]/.test(text || '');
  }

  var CJK_RE = /[\u4e00-\u9fff\u3040-\u30ff\uac00-\ud7af]/;

  // 中英混排分词：CJK 逐字、拉丁词整体保留（词内空格不被吞掉）
  function tokenize(text) {
    var src = String(text);
    var tokens = [];
    var i = 0;
    while (i < src.length) {
      var ch = src.charAt(i);
      if (/\s/.test(ch)) {
        if (tokens.length) tokens[tokens.length - 1].text += ch;
        else tokens.push({ text: ch, weight: 0 });
        i++;
        continue;
      }
      if (CJK_RE.test(ch)) {
        tokens.push({ text: ch, weight: 1 });
        i++;
        continue;
      }
      var j = i;
      while (j < src.length && !/\s/.test(src.charAt(j)) && !CJK_RE.test(src.charAt(j))) j++;
      var word = src.slice(i, j);
      tokens.push({ text: word, weight: Math.max(1, word.replace(/\s/g, '').length) });
      i = j;
    }
    return tokens;
  }

  function renderKaraoke(el, text, progress) {
    var tokens = tokenize(text);
    if (!tokens.length) {
      el.textContent = text;
      return;
    }
    var total = 0;
    tokens.forEach(function (t) { total += t.weight; });
    total = total || 1;
    var limit = progress * total;
    var acc = 0;
    var html = '';
    for (var i = 0; i < tokens.length; i++) {
      var t = tokens[i];
      var on = acc < limit;
      html += '<span class="vt-word' + (on ? ' vt-hl' : '') + '">' + VT.util.escapeHtml(t.text) + '</span>';
      acc += t.weight;
    }
    el.innerHTML = html;
  }

  var Overlay = {
    el: null,
    origEl: null,
    transEl: null,
    badgeEl: null,

    ensure: function () {
      var container = VT.player.container();
      if (!container) return null;
      if (this.el && this.el.isConnected && this.el.parentElement === container) return this.el;

      var el = document.createElement('div');
      el.id = 'vt-overlay';
      el.className = 'vt-overlay vt-mode-bilingual vt-pos-bottom';
      el.innerHTML =
        '<div class="vt-badge" hidden></div>' +
        '<div class="vt-orig"></div>' +
        '<div class="vt-trans"></div>';
      container.appendChild(el);
      this.el = el;
      this.badgeEl = el.querySelector('.vt-badge');
      this.badgeEl.addEventListener('click', function () {
        document.dispatchEvent(new CustomEvent('vt:cmd', { detail: { cmd: 'reload' } }));
      });
      this.origEl = el.querySelector('.vt-orig');
      this.transEl = el.querySelector('.vt-trans');
      return el;
    },

    applyStyle: function (settings) {
      var sub = (settings && settings.subtitle) || {};
      var el = this.ensure();
      if (!el) return;
      var container = VT.player.container();
      var width = container ? container.clientWidth : 1280;
      var scale = Math.min(1.6, Math.max(0.72, width / 1280));
      el.style.setProperty('--vt-font', (sub.fontSize || 22) + 'px');
      el.style.setProperty('--vt-scale', String(scale));
      el.style.setProperty('--vt-line', String(sub.lineHeight || 1.45));
      el.style.setProperty('--vt-offset', (sub.bottomOffset || 78) + 'px');
      el.style.setProperty('--vt-maxw', (sub.maxWidth || 76) + '%');
      el.style.setProperty('--vt-bg', String(sub.bgOpacity != null ? sub.bgOpacity : 0.5));
      el.style.setProperty('--vt-orig-color', sub.originalColor || '#d7d7d7');
      el.style.setProperty('--vt-trans-color', sub.translatedColor || '#ffffff');
      el.style.setProperty('--vt-hl-color', sub.highlightColor || '#ffd54f');
      el.classList.toggle('vt-no-shadow', sub.shadow === false);
      this.setMode(VT.state.mode);
      document.body.classList.toggle('vt-hide-yt-caption', !!sub.hideYouTubeCaption);
    },

    setMode: function (mode) {
      VT.state.mode = mode || 'bilingual';
      if (!this.el) return;
      this.el.classList.remove('vt-mode-bilingual', 'vt-mode-translated', 'vt-mode-off');
      this.el.classList.add('vt-mode-' + VT.state.mode);
    },

    setStatus: function (state) {
      if (!this.badgeEl) return;
      var text = '';
      if (state.status === 'translating') {
        text = '翻译中 ' + (state.total ? Math.round((state.done / state.total) * 100) : 0) + '%';
      } else if (state.status === 'loading') {
        text = '读取字幕中…';
      } else if (state.status === 'error') {
        text = '⚠ ' + (state.message || '出错了');
      } else if (state.status === 'done') {
        text = '✓ 字幕已就绪';
      }
      if (!text) {
        this.badgeEl.hidden = true;
        return;
      }
      this.badgeEl.hidden = false;
      this.badgeEl.textContent = text;
      this.badgeEl.classList.toggle('vt-badge-error', state.status === 'error');
    },

    clear: function () {
      VT.state.activeIndex = -1;
      if (this.origEl) this.origEl.textContent = '';
      if (this.transEl) this.transEl.textContent = '';
    },

    update: function (currentTime) {
      var el = this.ensure();
      if (!el) return;
      var segs = VT.state.segments;
      if (!segs || !segs.length) return;

      if (VT.player.isAdShowing()) {
        el.classList.add('vt-hidden');
        return;
      }
      el.classList.remove('vt-hidden');

      // 二分查找当前字幕
      var lo = 0;
      var hi = segs.length - 1;
      var idx = -1;
      while (lo <= hi) {
        var mid = (lo + hi) >> 1;
        if (segs[mid].start <= currentTime) {
          idx = mid;
          lo = mid + 1;
        } else {
          hi = mid - 1;
        }
      }
      if (idx === -1) {
        this.clear();
        return;
      }
      var seg = segs[idx];
      if (currentTime > seg.end + 1.5) {
        this.clear();
        return;
      }

      VT.state.activeIndex = idx;
      var trans = VT.state.translations.get(seg.id) || '';

      if (this.origEl) {
        this.origEl.textContent = seg.text || '';
        this.origEl.style.display = seg.text ? '' : 'none';
      }
      if (this.transEl) {
        if (!trans) {
          this.transEl.textContent = '';
          this.transEl.style.display = 'none';
        } else {
          this.transEl.style.display = '';
          var karaoke = VT.state.settings && VT.state.settings.subtitle && VT.state.settings.subtitle.karaoke;
          var span = Math.max(0.2, seg.end - seg.start);
          var progress = Math.min(1, Math.max(0, (currentTime - seg.start) / span));
          if (karaoke) {
            renderKaraoke(this.transEl, trans, progress);
          } else {
            this.transEl.textContent = trans;
          }
        }
      }
    }
  };

  VT.overlay = Overlay;
})();

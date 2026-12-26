// 双语字幕侧栏：逐句对照、搜索、跳转、问题标记、导出。
(function () {
  var VT = window.VT;

  var Panel = {
    el: null,
    bodyEl: null,
    inputEl: null,
    items: new Map(),
    activeId: '',

    ensure: function () {
      if (this.el && this.el.isConnected) return this.el;
      var el = document.createElement('div');
      el.id = 'vt-panel';
      el.innerHTML =
        '<div class="vt-panel-head">' +
        '<span class="vt-panel-title">智译字幕</span>' +
        '<div class="vt-panel-btns">' +
        '<button data-act="srt" title="导出 SRT 字幕">SRT</button>' +
        '<button data-act="md" title="导出 Markdown 学习笔记">笔记</button>' +
        '<button data-act="txt" title="导出纯文本">文本</button>' +
        '<button data-act="close" title="关闭面板">✕</button>' +
        '</div></div>' +
        '<div class="vt-panel-search"><input type="search" placeholder="搜索字幕 / 译文…" /></div>' +
        '<div class="vt-panel-body"></div>' +
        '<div class="vt-panel-foot"></div>';
      document.body.appendChild(el);
      this.el = el;
      this.bodyEl = el.querySelector('.vt-panel-body');
      this.inputEl = el.querySelector('input');
      this.footEl = el.querySelector('.vt-panel-foot');

      var self = this;
      el.addEventListener('click', function (event) {
        var btn = event.target.closest('button[data-act]');
        if (btn) {
          var act = btn.getAttribute('data-act');
          if (act === 'close') self.toggle(false);
          else self.exportFile(act);
          return;
        }
        var item = event.target.closest('.vt-item');
        if (item) {
          var start = parseFloat(item.getAttribute('data-start') || '0');
          VT.player.seek(start);
        }
      });
      this.inputEl.addEventListener('input', function () {
        self.query = self.inputEl.value || '';
        self.render();
      });
      return el;
    },

    toggle: function (force) {
      var el = this.ensure();
      var open = force === undefined ? !VT.state.panelOpen : !!force;
      VT.state.panelOpen = open;
      el.classList.toggle('vt-open', open);
      if (open) this.render();
      return open;
    },

    render: function () {
      var el = this.ensure();
      var segs = VT.state.segments || [];
      var query = (this.query || '').trim().toLowerCase();
      var frag = document.createDocumentFragment();

      for (var i = 0; i < segs.length; i++) {
        var seg = segs[i];
        var trans = VT.state.translations.get(seg.id) || '';
        var item = this.items.get(seg.id);
        if (!item) {
          item = document.createElement('div');
          item.className = 'vt-item';
          item.setAttribute('data-id', seg.id);
          item.innerHTML =
            '<span class="vt-time"></span>' +
            '<div class="vt-item-text"><div class="vt-item-orig"></div><div class="vt-item-trans"></div></div>' +
            '<span class="vt-warn" hidden title="质检发现问题">!</span>';
          this.items.set(seg.id, item);
        }
        item.setAttribute('data-start', String(seg.start));
        var timeEl = item.querySelector('.vt-time');
        var origEl = item.querySelector('.vt-item-orig');
        var transEl = item.querySelector('.vt-item-trans');
        if (timeEl.textContent !== VT.util.fmtTime(seg.start)) timeEl.textContent = VT.util.fmtTime(seg.start);
        if (origEl.textContent !== seg.text) origEl.textContent = seg.text;
        if (transEl.textContent !== trans) transEl.textContent = trans;
        var warn = VT.state.issues.get(seg.id);
        var warnEl = item.querySelector('.vt-warn');
        warnEl.hidden = !warn;
        if (warn) warnEl.title = warn.map(function (w) { return w.detail; }).join('；');
        item.classList.toggle('vt-pending', !trans);
        if (query) {
          var hay = (seg.text + ' ' + trans).toLowerCase();
          item.style.display = hay.indexOf(query) === -1 ? 'none' : '';
        } else {
          item.style.display = '';
        }
        frag.appendChild(item);
      }

      // 清理已经不存在的条目
      var alive = new Set(segs.map(function (s) { return s.id; }));
      this.items.forEach(function (el, id) {
        if (!alive.has(id)) {
          el.remove();
          this.items.delete(id);
        }
      }, this);

      this.bodyEl.appendChild(frag);
      this.renderFoot();
    },

    renderFoot: function () {
      if (!this.footEl) return;
      var state = VT.state;
      var issues = state.issues ? state.issues.size : 0;
      var parts = [];
      parts.push(state.total ? state.done + '/' + state.total + ' 句已翻译' : '暂无字幕');
      if (issues) parts.push(issues + ' 句待确认');
      if (state.sourceLabel) parts.push('源：' + state.sourceLabel);
      this.footEl.textContent = parts.join(' · ');
    },

    highlight: function (index) {
      var segs = VT.state.segments || [];
      var seg = segs[index];
      if (!seg) return;
      if (this.activeId === seg.id) return;
      this.activeId = seg.id;
      var prev = this.el.querySelector('.vt-item.vt-active');
      if (prev) prev.classList.remove('vt-active');
      var next = this.items.get(seg.id);
      if (next) {
        next.classList.add('vt-active');
        if (VT.state.panelOpen) {
          var rect = next.getBoundingClientRect();
          var box = this.bodyEl.getBoundingClientRect();
          if (rect.top < box.top || rect.bottom > box.bottom) {
            next.scrollIntoView({ block: 'center', behavior: 'smooth' });
          }
        }
      }
    },

    exportFile: function (format) {
      var self = this;
      return VT.util
        .send({
          type: 'vt:export',
          videoId: VT.state.videoId,
          title: VT.state.title,
          targetLang: VT.state.settings ? VT.state.settings.target.lang : undefined,
          format: format
        })
        .then(function (data) {
          VT.util.download(data.filename, data.content, data.mime);
        })
        .catch(function (err) {
          self.renderFoot();
          alert('导出失败：' + err.message);
        });
    }
  };

  VT.panel = Panel;
})();

// ported from the app at eba94f103fd20819fcc5034138e695e823416993: assets/js/bg-menu.js, comments removed (tools/port-app-css.mjs)

(function () {
  'use strict';

  var GUTTER = 8;
  var OFFSET = 8;
  var SHEET_BELOW = 220;

  function placeAt(t, panel, p) {
    var vw = document.documentElement.clientWidth;
    var vh = document.documentElement.clientHeight;

    var below = vh - t.bottom - OFFSET - GUTTER;
    var above = t.top - OFFSET - GUTTER;
    var natural = Math.max(p.height, panel.scrollHeight);
    var flip  = natural > below && above > below;
    var room  = flip ? above : below;
    var sheet = natural > room && room < SHEET_BELOW;
    var h     = Math.min(natural, room);
    panel.style.maxHeight = !sheet && natural > room ? Math.floor(room) + 'px' : '';
    panel.dataset.sheet = sheet ? 'true' : 'false';
    var top   = flip ? t.top - OFFSET - h : t.bottom + OFFSET;
    var left = panel._alignStart ? t.left : t.right - p.width;
    left = Math.min(Math.max(left, GUTTER), Math.max(GUTTER, vw - p.width - GUTTER));
    top  = Math.min(Math.max(top, GUTTER), Math.max(GUTTER, vh - h - GUTTER));
    panel.style.left = Math.round(left) + 'px';
    panel.style.top  = Math.round(top) + 'px';
    panel.dataset.flipped = flip ? 'true' : 'false';
  }
  function place(trigger, panel) {
    panel._alignStart = trigger.dataset.menuAlign === 'start';
    placeAt(trigger.getBoundingClientRect(), panel, panel.getBoundingClientRect());
  }

  function wire(trigger) {
    var panel = document.querySelector(trigger.dataset.menu);
    if (!panel || typeof panel.showPopover !== 'function') return;

    trigger.setAttribute('aria-expanded', 'false');

    trigger.addEventListener('click', function () { panel._active = trigger; }, true);
    function mine() { return !panel._active || panel._active === trigger; }

    var role = panel.getAttribute('role');
    if (role === 'menu' || role === 'dialog') trigger.setAttribute('aria-haspopup', role);

    if (trigger.tagName === 'BUTTON') {
      trigger.setAttribute('popovertarget', panel.id);
      trigger.setAttribute('popovertargetaction', 'toggle');
    } else {
      trigger.addEventListener('click', function (e) {
        e.preventDefault();
        if (panel.matches(':popover-open')) panel.hidePopover(); else panel.showPopover();
      });
    }

    var pre = null;

    function recheck() {
      requestAnimationFrame(function () {
        if (!panel.matches(':popover-open')) return;
        var r = panel.getBoundingClientRect();
        var t = trigger.getBoundingClientRect();
        var changed = !panel._size || Math.abs(r.width - panel._size.width) > 1 || Math.abs(r.height - panel._size.height) > 1;

        var moved = !pre || Math.abs(t.left - pre.left) > 0.5 || Math.abs(t.top - pre.top) > 0.5 ||
                    Math.abs(t.right - pre.right) > 0.5 || Math.abs(t.bottom - pre.bottom) > 0.5;
        panel._size = { width: r.width, height: r.height };
        pre = t;
        if (changed || moved) placeAt(t, panel, panel._size);

        if (!panel.hasAttribute('data-menu-focus') && !panel.contains(document.activeElement)) {
          var first = panel.querySelector('a, button');
          if (first) first.focus({ preventScroll: true });
        }
      });
    }

    panel.addEventListener('beforetoggle', function (e) {
      if (e.newState !== 'open' || !mine()) return;
      panel._alignStart = trigger.dataset.menuAlign === 'start';
      pre = trigger.getBoundingClientRect();
      if (panel._size) {
        placeAt(pre, panel, panel._size);
        panel.dataset.placed = 'true';
        recheck();
      } else {
        panel.dataset.placed = 'false';
      }
    });
    panel.addEventListener('toggle', function (e) {
      if (!mine()) return;
      var open = e.newState === 'open';
      trigger.setAttribute('aria-expanded', String(open));

      if (open) {
        window.addEventListener('resize', follow, { passive: true });
        window.addEventListener('scroll', follow, { passive: true, capture: true });
      } else {
        window.removeEventListener('resize', follow, { passive: true });
        window.removeEventListener('scroll', follow, { passive: true, capture: true });
        if (raf) { cancelAnimationFrame(raf); raf = 0; }
        return;
      }

      if (panel.dataset.placed === 'true') return;
      place(trigger, panel);
      panel.dataset.placed = 'true';
      recheck();
    });

    var raf = 0;
    function follow(e) {
      if (!mine()) return;
      if (e && e.type === 'scroll' && e.target !== document && panel.contains(e.target)) return;
      if (raf) return;
      raf = requestAnimationFrame(function () {
        raf = 0;
        if (!panel.matches(':popover-open')) return;
        var t = trigger.getBoundingClientRect();
        var vh = document.documentElement.clientHeight;

        var bar = document.querySelector('.bg-topbar'), nav = document.querySelector('.bg-nav');
        var topEdge = bar && !bar.contains(trigger) ? bar.getBoundingClientRect().bottom : 0;

        if (nav && document.body.hasAttribute('data-nav-stuck') && !nav.contains(trigger)) topEdge = Math.max(topEdge, nav.getBoundingClientRect().bottom);
        if (t.bottom < topEdge || t.top > vh || !trigger.getClientRects().length) { panel.hidePopover(); return; }
        place(trigger, panel);
      });
    }
  }

  function boot() {
    var t = document.querySelectorAll('[data-menu]');
    for (var i = 0; i < t.length; i++) wire(t[i]);
  }
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', boot);
  else boot();

  window.bgAnchor = place;
})();

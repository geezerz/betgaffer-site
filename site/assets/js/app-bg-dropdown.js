// ported from the app at eba94f103fd20819fcc5034138e695e823416993: assets/js/bg-dropdown.js, comments removed (tools/port-app-css.mjs)

(function () {
  'use strict';

  var GUTTER = 8, OFFSET = 8, MAXH = 520, MINH = 240;
  var wide = window.matchMedia('(min-width:1024px)');

  function roots() { return [].slice.call(document.querySelectorAll('[data-dd][data-open]')); }

  function mount(root) {
    if (root.bgDropdown) return root.bgDropdown;
    var trig = root.querySelector('[data-dd-trigger]'), panel = root.querySelector('[data-dd-panel]');
    if (!trig || !panel) return null;
    var floats = root.hasAttribute('data-dd-float');

    var layered = floats && !root.hasAttribute('data-dd-sheet') && typeof panel.showPopover === 'function';
    if (layered) panel.setAttribute('popover', 'manual');
    function isOpen() { return !panel.hidden; }

    function place() {
      if (!isOpen()) return;
      panel.style.left = panel.style.top = panel.style.bottom = ''; panel.style.removeProperty('--dd-maxh'); panel.removeAttribute('data-flip');
      if (!wide.matches && root.hasAttribute('data-dd-sheet')) return;
      if (!wide.matches && !floats) return;
      var vw = document.documentElement.clientWidth, vh = document.documentElement.clientHeight, bb = document.querySelector('[data-bottombar]');
      if (bb && bb.getClientRects().length) vh = Math.min(vh, bb.getBoundingClientRect().top - (parseFloat(getComputedStyle(document.documentElement).getPropertyValue('--disc-rise')) || 0));
      var t = trig.getBoundingClientRect(), r = root.getBoundingClientRect(), w = panel.offsetWidth;
      var below = vh - t.bottom - OFFSET - GUTTER, above = t.top - OFFSET - GUTTER;
      var flip = below < MINH && above > below;
      panel.style.setProperty('--dd-maxh', Math.max(MINH, Math.min(MAXH, flip ? above : below)) + 'px');
      if (flip) panel.setAttribute('data-flip', '');
      var left = Math.min(Math.max(t.left, GUTTER), Math.max(GUTTER, vw - w - GUTTER));
      if (!layered && !root.closest('[data-dd-fixed]')) { panel.style.left = Math.round(left - r.left) + 'px'; return; }

      panel.style.left = Math.round(left) + 'px';
      if (flip) panel.style.bottom = Math.round(document.documentElement.clientHeight - t.top + OFFSET) + 'px'; else panel.style.top = Math.round(t.bottom + OFFSET) + 'px';
    }

    function open() {
      if (isOpen()) return;
      roots().forEach(function (o) { if (o !== root && !o.contains(root)) o.bgDropdown.close(false); });
      panel.hidden = false; if (layered) panel.showPopover();
      root.setAttribute('data-open', ''); trig.setAttribute('aria-expanded', 'true');
      root.dispatchEvent(new CustomEvent('bg:dd-open', { bubbles: true }));
      place();
      if (!wide.matches && !floats) panel.scrollIntoView({ block: 'nearest' });
    }
    function close(returnFocus) {
      if (!isOpen()) return;
      if (layered) panel.hidePopover();
      panel.hidden = true; root.removeAttribute('data-open'); trig.setAttribute('aria-expanded', 'false');
      roots().forEach(function (o) { if (o !== root && root.contains(o)) o.bgDropdown.close(false); });
      root.dispatchEvent(new CustomEvent('bg:dd-close', { bubbles: true }));
      if (returnFocus) trig.focus();
    }
    function toggle() { if (isOpen()) close(false); else open(); }

    root.addEventListener('click', function (e) {
      var t = e.target.closest('[data-dd-trigger]');
      if (!t || t.closest('[data-dd]') !== root) return;
      if (t === trig) { toggle(); return; }
      close(false); trig = t; open();
    });

    panel.addEventListener('click', function (e) { var c = e.target.closest('[data-dd-close]'); if (c && c.closest('[data-dd]') === root) close(true); });
    return (root.bgDropdown = { open: open, close: close, toggle: toggle, isOpen: isOpen, place: place, layered: layered, trigger: function () { return trig; } });
  }

  document.addEventListener('pointerdown', function (e) {
    roots().forEach(function (o) { if (!o.contains(e.target)) o.bgDropdown.close(false); });
  });
  document.addEventListener('keydown', function (e) {
    if (e.key !== 'Escape' || e.defaultPrevented) return;
    var open = roots();
    open.forEach(function (o) { if (!open.some(function (n) { return n !== o && o.contains(n); })) o.bgDropdown.close(o.contains(document.activeElement)); });
  });
  window.addEventListener('resize', function () { roots().forEach(function (o) { o.bgDropdown.place(); }); });

  document.addEventListener('scroll', function (e) {
    roots().forEach(function (o) {
      if (o.closest('[data-dd-fixed]')) { if (!o.querySelector('[data-dd-panel]').contains(e.target)) o.bgDropdown.close(false); }
      else if (o.bgDropdown.layered) o.bgDropdown.place();
    });
  }, true);

  function pickSub(kind, n, allowed, total) {
    var noun = kind === 'leagues' ? (allowed === 1 ? 'league' : 'leagues') : (allowed === 1 ? 'market' : 'markets');
    return n < allowed ? n + ' of ' + allowed + ' selected' : total > allowed ? allowed + ' of ' + total + ' in your plan' : 'All ' + allowed + ' ' + noun;
  }

  window.BgDropdown = { mount: mount, pickSub: pickSub };
  [].forEach.call(document.querySelectorAll('[data-dd]'), mount);
})();

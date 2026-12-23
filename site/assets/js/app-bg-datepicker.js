// ported from the app at eba94f103fd20819fcc5034138e695e823416993: assets/js/bg-datepicker.js, comments removed (tools/port-app-css.mjs)

(function () {
  'use strict';

  var DOW   = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
  var MONTH = ['January', 'February', 'March', 'April', 'May', 'June', 'July',
               'August', 'September', 'October', 'November', 'December'];
  var MON3  = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun',
               'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

  var MQ5 = window.matchMedia('(min-width:640px)');
  var MQ7 = window.matchMedia('(min-width:1180px)');

  function parse(s) {
    var m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(String(s || ''));
    if (!m) return null;
    var d = new Date(Date.UTC(+m[1], +m[2] - 1, +m[3], 12));
    return isNaN(d.getTime()) ? null : d;
  }
  function fmt(d) {
    var p = function (n) { return (n < 10 ? '0' : '') + n; };
    return d.getUTCFullYear() + '-' + p(d.getUTCMonth() + 1) + '-' + p(d.getUTCDate());
  }
  function shift(d, n) {
    return new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate() + n, 12));
  }
  function clamp(d, lo, hi) { return d < lo ? lo : (d > hi ? hi : d); }

  function init(root) {
    var today    = parse(root.dataset.today);
    var selected = parse(root.dataset.selected) || today;
    var floor    = parse(root.dataset.floor);
    var ceiling  = parse(root.dataset.ceiling);
    var prefix   = (root.dataset.base || '').replace(/\/+$/, '');
    var todayIso0 = root.dataset.today;

    var path = root.dataset.path || '/predictions/';
    function urlFor(iso) {
      if (iso === todayIso0) return prefix + path;
      return prefix + path + iso + '/';
    }

    if (!today || !floor || !ceiling || floor > ceiling) {
      console.error('[bg-datepicker] missing or inverted data-today/floor/ceiling; leaving server markup alone', root.dataset);
      return;
    }
    selected = clamp(selected, floor, ceiling);

    var statesTpl = (function (t) {
      if (!t) return '';
      var at = t.indexOf('{month}');
      if (at < 0) return new URL(t, document.baseURI).href;
      return new URL(t.slice(0, at), document.baseURI).href + '{month}' + t.slice(at + 7);
    })(root.dataset.statesUrl || '');

    var states = {};
    try { states = JSON.parse(root.dataset.states || '{}'); } catch (e) {}
    var strip  = root.querySelector('[data-strip]');
    var dprev  = root.querySelector('[data-dstep="-1"]'), dnext = root.querySelector('[data-dstep="1"]');
    var prev   = root.querySelector('[data-step="-1"]');
    var next   = root.querySelector('[data-step="1"]');
    var monthBtn = root.querySelector('[data-openmonth]');
    var panel  = document.querySelector(root.dataset.panel || '#bg-calendar');
    if (!strip) return;

    var cursor = new Date(selected.getTime());
    var todayIso = fmt(today), selIso = fmt(selected);

    function makeCell() {
      var a = document.createElement('a');
      a.className = 'bg-day';

      var span = function (c, kids) { var s = document.createElement('span'); s.className = c; (kids || []).forEach(function (k) { s.appendChild(k); }); return s; };
      a.append(span('bg-day__dow'), span('bg-day__dm', [span('bg-day__num'), span('bg-day__mon')]), span('bg-day__st', [span('bg-day__state'), span('bg-day__pct')]));
      return a;
    }
    function fillCell(a, d, inMonth) {
      var iso = fmt(d);
      a.href = urlFor(iso);
      a.dataset.date = iso;
      stamp(a, states[iso]);
      if (iso === todayIso) a.dataset.today = ''; else delete a.dataset.today;
      if (iso === selIso) a.setAttribute('aria-current', 'date'); else a.removeAttribute('aria-current');
      if (d < floor || d > ceiling) a.setAttribute('aria-disabled', 'true'); else a.removeAttribute('aria-disabled');
      a.children[0].textContent = DOW[d.getUTCDay()];
      a.children[1].children[0].textContent = d.getUTCDate();

      a.children[1].children[1].textContent = MON3[d.getUTCMonth()] + ' ’' + String(d.getUTCFullYear()).slice(2);
      a.setAttribute('aria-label', labelFor(d, states[iso]));
      a.classList.toggle('bg-cal__pad', inMonth === false);
      return a;
    }

    function stamp(a, st) {
      a.dataset.days = st ? st.m : 'unknown';
      if (st && st.t) a.dataset.tone = st.t; else delete a.dataset.tone;
      if (st && st.a) a.title = st.a; else a.removeAttribute('title');

      var pct = a.children[2].children[1];
      var t = st && st.f ? st.f : (st && a.dataset.date <= todayIso ? '–' : '');
      if (pct.textContent !== t) pct.textContent = t;
    }
    function restamp(c) { var st = states[c.dataset.date]; stamp(c, st); c.setAttribute('aria-label', labelFor(parse(c.dataset.date), st)); }
    function labelFor(d, st) {
      var label = st && st.a;
      return DOW[d.getUTCDay()] + ' ' + d.getUTCDate() + ' ' + MONTH[d.getUTCMonth()] + (label ? ', ' + label : '');
    }
    function cell(d, inMonth) { return fillCell(makeCell(), d, inMonth); }

    function stripCount() { var n = parseInt(window.getComputedStyle(strip).getPropertyValue('--dn'), 10); return n > 0 ? n : (MQ5.matches ? 5 : 2); }
    var CHUNK = 28, NEAR = 14;
    function pillOf(d) { return strip.querySelector('[data-date="' + fmt(d) + '"]'); }
    var start;
    function pitch() { var a = strip.children[0], b = strip.children[1]; return a && b ? b.offsetLeft - a.offsetLeft : 0; }
    function sync() {
      var pw = pitch(), max = strip.scrollWidth - strip.clientWidth, a = strip.firstElementChild;
      if (pw > 0 && max > 0 && a) start = shift(parse(a.dataset.date), Math.round(strip.scrollLeft / pw));
      if (prev) prev.disabled = strip.scrollLeft <= 1 && !!a && parse(a.dataset.date) <= floor;
      if (next) next.disabled = strip.scrollLeft >= max - 1 && parse(strip.children[strip.children.length - 1].dataset.date) >= ceiling;
    }
    function align() {
      var p = pillOf(clamp(start, floor, ceiling));
      if (p) strip.scrollTo({ left: p.offsetLeft - strip.firstElementChild.offsetLeft, behavior: 'instant' });
      sync();
    }
    function inView(p) { var l = p.offsetLeft - strip.scrollLeft; return l >= 0 && l + p.offsetWidth <= strip.clientWidth + 1; }

    function reveal() {
      var p = pillOf(selected);
      if (!p) { rebuild(selected); p = pillOf(selected); }
      if (!p || (strip.scrollWidth > strip.clientWidth && inView(p))) return;
      start = shift(selected, -Math.floor(stripCount() / 2));
      if (strip.scrollWidth > strip.clientWidth) align();
    }

    var tab = null;
    function roveTo(p) { if (tab) tab.tabIndex = -1; tab = p; if (p) p.tabIndex = 0; }

    function renderStrip() {
      var kids = strip.children, firstVis = null, s0 = strip.scrollLeft, i;
      for (i = 0; i < kids.length; i++) if (kids[i].offsetWidth) { firstVis = kids[i]; break; }
      var head = kids[0] ? parse(kids[0].dataset.date) : ceiling, tail = kids.length ? parse(kids[kids.length - 1].dataset.date) : floor;
      var pre = document.createDocumentFragment(), post = document.createDocumentFragment(), d;
      selIso = fmt(selected);
      for (d = clamp(shift(head, -CHUNK), floor, ceiling); d < head; d = shift(d, 1)) pre.appendChild(cell(d, true));
      for (d = shift(tail, 1); d <= clamp(shift(tail, CHUNK), floor, ceiling); d = shift(d, 1)) post.appendChild(cell(d, true));
      strip.insertBefore(pre, kids[0] || null);
      strip.appendChild(post);
      for (i = 0; i < kids.length; i++) kids[i].tabIndex = -1;
      strip.setAttribute('data-live', '');
      if (firstVis) strip.scrollTo({ left: firstVis.offsetLeft + s0, behavior: 'instant' });
      mark();
    }

    function grow(older) {
      var kids = strip.children, a = parse(kids[0].dataset.date), z = parse(kids[kids.length - 1].dataset.date), f = document.createDocumentFragment(), d;
      var from = older ? clamp(shift(a, -CHUNK), floor, ceiling) : shift(z, 1), to = older ? shift(a, -1) : clamp(shift(z, CHUNK), floor, ceiling);
      if (from > to) return;
      for (d = from; d <= to; d = shift(d, 1)) f.appendChild(cell(d, true));
      if (!older) { strip.appendChild(f); return; }
      var first = kids[0], keep = first.offsetLeft - strip.scrollLeft;
      strip.insertBefore(f, first);
      strip.scrollTo({ left: first.offsetLeft - keep, behavior: 'instant' });
    }
    function more() {
      var pw = pitch(), kids = strip.children;
      if (pw <= 0 || !strip.hasAttribute('data-live')) return;
      if (strip.scrollLeft < NEAR * pw && parse(kids[0].dataset.date) > floor) grow(true);
      else if (strip.scrollWidth - strip.clientWidth - strip.scrollLeft < NEAR * pw && parse(kids[kids.length - 1].dataset.date) < ceiling) grow(false);
    }

    function rebuild(c) {
      var f = document.createDocumentFragment(), d, hi = clamp(shift(c, CHUNK), floor, ceiling);
      for (d = clamp(shift(c, -CHUNK), floor, ceiling); d <= hi; d = shift(d, 1)) f.appendChild(cell(d, true));
      strip.replaceChildren(f);
      tab = null; mark();
    }
    function mark() {
      selIso = fmt(selected);
      var cur = strip.querySelector('[aria-current="date"]'), now = pillOf(selected);
      if (cur) cur.removeAttribute('aria-current');
      if (now) now.setAttribute('aria-current', 'date');
      roveTo(now);

      if (dprev) dprev.disabled = selected <= floor;
      if (dnext) dnext.disabled = selected >= ceiling;
    }

    var monthLoads = {};
    function loadMonth(d) {
      var url = statesTpl;
      if (!url) return Promise.resolve();

      var mStart = new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), 1, 12));
      var mEnd   = new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth() + 1, 0, 12));
      if (mEnd < floor || mStart > ceiling) return Promise.resolve();
      var key = fmt(d).slice(0, 7);
      if (monthLoads[key]) return monthLoads[key];
      monthLoads[key] = fetch(url.replace('{month}', key), { credentials: 'omit' })
        .then(function (r) { if (!r.ok) throw new Error(String(r.status)); return r.json(); })
        .then(function (j) {
          for (var k in j) if (Object.prototype.hasOwnProperty.call(j, k)) states[k] = j[k];
        })
        .catch(function () {

          delete monthLoads[key];
        });
      return monthLoads[key];
    }

    function loadStripMonths() {
      var pw = pitch(), a = start, b = clamp(shift(start, (pw > 0 ? Math.ceil(strip.clientWidth / pw) : stripCount()) - 1), floor, ceiling);

      var lacking = {}, d0;
      for (d0 = clamp(a, floor, ceiling); d0 <= b; d0 = shift(d0, 1)) if (!Object.prototype.hasOwnProperty.call(states, fmt(d0))) lacking[fmt(d0).slice(0, 7)] = true;
      (fmt(a).slice(0, 7) === fmt(b).slice(0, 7) ? [a] : [a, b]).filter(function (d) { return lacking[fmt(d).slice(0, 7)]; }).forEach(function (d) {
        loadMonth(d).then(function () {
          Array.prototype.forEach.call(strip.children, function (c) { if (c.dataset.date.slice(0, 7) === fmt(d).slice(0, 7)) restamp(c); });
        });
      });
    }

    var block = null;
    function ensureBlock(host) {
      if (block && host.firstChild) return false;
      var wrap = document.createElement('div'); wrap.className = 'bg-cal__month-block';
      var head = document.createElement('div'); head.className = 'bg-cal__month';

      head.setAttribute('aria-live', 'polite');
      wrap.appendChild(head);
      var grid = document.createElement('div'); grid.className = 'bg-cal__grid';
      for (var hd = 0; hd < 7; hd++) {
        var th = document.createElement('span');
        th.className = 'bg-cal__dow';
        th.textContent = DOW[(hd + 1) % 7].charAt(0);
        th.setAttribute('aria-hidden', 'true');
        grid.appendChild(th);
      }
      var cells = [];
      for (var c = 0; c < 42; c++) { var a = makeCell(); grid.appendChild(a); cells.push(a); }
      wrap.appendChild(grid);
      block = { head: head, cells: cells };
      host.replaceChildren(wrap);
      return true;
    }

    function renderMonth() {
      if (!panel) return false;
      var host = panel.querySelector('[data-calgrid]');
      var pm   = panel.querySelector('[data-month="-1"]');
      var nm   = panel.querySelector('[data-month="1"]');
      if (!host) return false;

      selIso = fmt(selected);
      var rebuilt = ensureBlock(host);
      var first = new Date(Date.UTC(cursor.getUTCFullYear(), cursor.getUTCMonth(), 1, 12));
      var lead = (first.getUTCDay() + 6) % 7;
      var dim = new Date(Date.UTC(first.getUTCFullYear(), first.getUTCMonth() + 1, 0, 12)).getUTCDate();
      block.head.textContent = MONTH[first.getUTCMonth()] + ' ' + first.getUTCFullYear();
      for (var i = 0; i < 42; i++) fillCell(block.cells[i], shift(first, i - lead), i >= lead && i < lead + dim);
      if (pm) pm.disabled = first <= floor;
      if (nm) nm.disabled = shift(first, dim - 1) >= ceiling;
      return rebuilt;
    }

    function paintStates() {
      var cells = panel.querySelectorAll('[data-calgrid] .bg-day');
      for (var i = 0; i < cells.length; i++) {
        var iso = cells[i].dataset.date;
        var st = states[iso];
        stamp(cells[i], st);

        var d = parse(iso);
        if (d) cells[i].setAttribute('aria-label', labelFor(d, st));
      }
    }

    function isOpen() { return !!panel && panel.matches(':popover-open'); }
    function reanchor() {
      if (!window.bgAnchor || !panel) return;
      var trig = document.querySelector('[data-menu="#' + panel.id + '"]');
      if (trig) window.bgAnchor(trig, panel);
    }
    function closePanel() { if (isOpen()) panel.hidePopover(); }

    if (panel) {

      panel.addEventListener('beforetoggle', function (e) {
        if (e.newState !== 'open') return;
        cursor = new Date(selected.getTime());
        renderMonth();
      });
      panel.addEventListener('toggle', function (e) {
        if (e.newState !== 'open') return;

        requestAnimationFrame(function () {
          var cur = panel.querySelector('.bg-cal__grid .bg-day[aria-current="date"]:not(.bg-cal__pad)');
          if (cur && isOpen()) cur.focus({ preventScroll: true });
        });

        loadMonth(cursor).then(function () { if (isOpen()) paintStates(); });
      });
    }

    function choose(iso, el, ev, fallback) {
      var d = parse(iso);
      if (!d || d < floor || d > ceiling) return;

      if (iso === fmt(selected)) {
        if (ev) ev.preventDefault();
        closePanel();
        return;
      }
      var fromStrip = strip.contains(document.activeElement) || (el && strip.contains(el));
      var detail = new CustomEvent('bg:dateselected', {
        detail: { date: iso, el: el }, bubbles: true, cancelable: true
      });
      var handled = !root.dispatchEvent(detail);
      if (!handled) {
        if (fallback === 'nav') window.location.href = urlFor(iso);
        return;
      }
      if (ev) ev.preventDefault();
      selected = d;
      root.dataset.selected = iso;
      mark();
      reveal();
      closePanel();
    }

    root.addEventListener('click', function (e) {

      var page = e.target.closest('[data-step]');
      if (page) { strip.scrollBy({ left: +page.dataset.step * strip.clientWidth }); return; }
      var step = e.target.closest('[data-dstep]');
      if (step) { choose(fmt(clamp(shift(selected, +step.dataset.dstep), floor, ceiling)), step, e, 'nav'); return; }
      var day = e.target.closest('.bg-day');
      if (day && !day.hasAttribute('aria-disabled')) choose(day.dataset.date, day, e);
    });

    function focusDay(iso) {
      var el = panel.querySelector('.bg-cal__grid .bg-day[data-date="' + iso + '"]:not(.bg-cal__pad)');
      if (el) { el.focus(); return true; }
      return false;
    }
    if (panel) {
      panel.addEventListener('keydown', function (e) {
        var from = e.target.closest && e.target.closest('.bg-cal__grid .bg-day');
        if (!from) return;
        var d0 = parse(from.dataset.date);
        if (!d0) return;
        var dowMon = (d0.getUTCDay() + 6) % 7;
        var step = { ArrowLeft: -1, ArrowRight: 1, ArrowUp: -7, ArrowDown: 7,
                     Home: -dowMon, End: 6 - dowMon }[e.key];
        if (step === undefined) return;
        e.preventDefault();
        var target = clamp(shift(d0, step), floor, ceiling);
        var iso = fmt(target);
        if (focusDay(iso)) return;

        cursor = new Date(Date.UTC(target.getUTCFullYear(), target.getUTCMonth(), 1, 12));
        if (renderMonth()) reanchor();
        focusDay(iso);
        loadMonth(cursor).then(function () { if (isOpen()) paintStates(); });
      });

      panel.addEventListener('click', function (e) {

        if (e.target.closest('[data-closepanel]')) { closePanel(); return; }
        var mv = e.target.closest('[data-month]');
        if (mv) {
          cursor = new Date(Date.UTC(cursor.getUTCFullYear(), cursor.getUTCMonth() + (+mv.dataset.month), 1, 12));
          if (renderMonth()) reanchor();
          loadMonth(cursor).then(function () { if (isOpen()) paintStates(); });
          return;
        }
        var day = e.target.closest('.bg-day');
        if (day && !day.hasAttribute('aria-disabled')) choose(day.dataset.date, day, e);
      });
    }

    renderStrip();
    sync();
    loadStripMonths();
    var settle = 0;
    strip.addEventListener('scroll', function () { more(); sync(); clearTimeout(settle); settle = setTimeout(loadStripMonths, 150); }, { passive: true });
    strip.addEventListener('focusin', function (e) { var c = e.target.closest && e.target.closest('.bg-day'); if (c) roveTo(c); });
    strip.addEventListener('keydown', function (e) {
      var c = document.activeElement && document.activeElement.closest && document.activeElement.closest('.bg-day'), i = c ? Array.prototype.indexOf.call(strip.children, c) : -1;
      var to = i < 0 ? null : strip.children[{ ArrowLeft: i - 1, ArrowRight: i + 1 }[e.key]];
      if (i >= 0 && (e.key === 'Home' || e.key === 'End')) {
        var edge = e.key === 'Home' ? floor : ceiling;
        if (!pillOf(edge)) { rebuild(edge); start = shift(edge, e.key === 'Home' ? 0 : 1 - stripCount()); align(); }
        to = pillOf(edge);
      }
      if (to) { e.preventDefault(); to.focus(); more(); }
    });

    var drag = null, swallow = false;
    strip.addEventListener('dragstart', function (e) { e.preventDefault(); });
    strip.addEventListener('pointerdown', function (e) { if (e.pointerType === 'mouse' && e.button === 0) drag = { x: e.clientX, left: strip.scrollLeft, moved: false }; });
    window.addEventListener('pointermove', function (e) {
      if (!drag) return;
      if (!drag.moved && Math.abs(e.clientX - drag.x) > 5) { drag.moved = true; strip.setAttribute('data-drag', ''); }
      if (drag.moved) strip.scrollLeft = drag.left - (e.clientX - drag.x);
    });
    function endDrag() {
      if (!drag) return;
      if (drag.moved) { swallow = true; setTimeout(function () { swallow = false; }, 0); }
      drag = null; strip.removeAttribute('data-drag');
    }
    window.addEventListener('pointerup', endDrag); window.addEventListener('pointercancel', endDrag);
    strip.addEventListener('click', function (e) { if (swallow) { e.preventDefault(); e.stopPropagation(); } }, true);

    new MutationObserver(function () { align(); loadStripMonths(); }).observe(document.body, { attributes: true, attributeFilter: ['data-nav-stuck'] });

    if (panel) (window.requestIdleCallback || function (f) { return setTimeout(f, 300); })(function () {
      if (!isOpen()) renderMonth();
    }, { timeout: 2000 });
    var onWide = function () { align(); };
    [MQ5, MQ7].forEach(function (mq) {
      if (mq.addEventListener) mq.addEventListener('change', onWide);
      else if (mq.addListener) mq.addListener(onWide);
    });

    root.bgDatePicker = {
      get: function () { return root.dataset.selected; },
      set: function (iso) { var d = parse(iso); if (d) { selected = clamp(d, floor, ceiling); root.dataset.selected = fmt(selected); mark(); reveal(); } },
      states: function (next) { states = next || {}; Array.prototype.forEach.call(strip.children, restamp); if (isOpen()) renderMonth(); }
    };
  }

  function boot() {
    var mounts = document.querySelectorAll('[data-datepicker]');
    for (var i = 0; i < mounts.length; i++) init(mounts[i]);
  }
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', boot);
  else boot();
})();

// ASK INTAKE AGENT (HIS PICKS 22.12.2026): the cadet on a layer over Intake and the LIGHT chat. A plain deferred script.
// He slides between places with a sway (no walk cycle), points at what was clicked, speaks first after a long stay or
// much page-hopping, steps out of the mouse's way, and opens the chat. Every count of stays and hops lives in this tab
// only: nothing about behaviour is sent or stored. The only requests are his own pictures and the chat's /api/ask calls.
// His menu choices are a display setting in localStorage. Reduced motion or "Stay still" = no slide, no sway, no flip.
(function () {
  'use strict';
  const PHONE_MAX = 699;
  const H = 160;
  const POSES = ['idle', 'walk', 'point', 'think', 'talk', 'wave', 'sleep'];
  // states 1-7 (BUILD_PLAN_CADET.md §4) to his poses
  const STATE_POSE = { idle: 'idle', moving: 'walk', pointing: 'point', speaksFirst: 'think', greeting: 'wave', answering: 'talk',
    stepAside: 'walk', menu: 'idle', asleep: 'sleep' };
  const KEY = { never: 'askCadet.never', hideDay: 'askCadet.hideDay', still: 'askCadet.still', spot: 'askCadet.spot' };
  const STAY_MS = 90000, HOPS = 5, HOPS_MS = 60000, NEAR = 40, ASIDE = 80, TALK_AFTER_MS = 3000;
  const ANCHORS = '[data-cadet-anchor], #view .c-head, #view .kcol, #view .c-col, #view .jb-col, #view .pband, #view .c-summary, #view .c-sheet, #view .kday-sheet, #view .kstrip > *, #view .ksec';
  const BLOCK = 'a, button, input, select, textarea, label, summary, [onclick], [role="button"], [tabindex], svg, canvas, img, video, iframe, h1, h2, h3, .big, .num, .n, .kpi, .pill';
  const QUESTION = { home: 'How is the funnel this year, per month?', leads: 'How fast do we give the first reply to an enquiry?',
    today: 'Who has waited longest at each stage, and what is their next step?', people: 'Where do people wait longest, per stage?' };

  // ---- the pure parts (tested in test/ask_agent_cadet_2026_12_22.test.js) ----
  const L = {
    poseOf: (state) => STATE_POSE[state] || 'idle',
    /** slide time: distance at 300 px/s, 0.6 to 1.6 s */
    durationOf(dx, dy) { const d = Math.hypot(dx, dy) / 300; return Math.min(1.6, Math.max(0.6, d)); },
    flipFor: (fromX, toX) => toX < fromX,
    isPhone: (w) => w <= PHONE_MAX,
    calm: (reduced, still) => Boolean(reduced || still),
    today: (d = new Date()) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`,
    /** off = no picture at all; nap = the sleep tab only; on = him */
    mode(store, today) { if (store.getItem(KEY.never) === '1') return 'off'; if (store.getItem(KEY.hideDay) === today) return 'nap'; return 'on'; },
    /** spots beside an anchor's box r for a figure w x h, the first that is inside the view and free (free(x,y) says) */
    spots(r, w, h) {
      return [[r.right - w - 8, r.top - h + 4], [r.left + 8, r.top - h + 4], [r.right + 10, r.bottom - h], [r.left - w - 10, r.bottom - h],
        [r.right - w - 8, r.bottom - h - 6], [r.right - w - 8, r.bottom + 12]];
    },
    pick(rects, w, h, view, free, near = null) {
      const order = near ? [...rects].sort((a, b) => Math.hypot(a.left - near.x, a.top - near.y) - Math.hypot(b.left - near.x, b.top - near.y)) : rects;
      for (const r of order) {
        for (const [x, y] of L.spots(r, w, h)) {
          if (x < view.left || y < view.top || x + w > view.right || y + h > view.bottom) continue;
          if (free(x, y, w, h)) return { x: Math.round(x), y: Math.round(y) };
        }
      }
      return null;
    },
    /** is the stack under one point clear of anything a person reads or clicks? */
    clearAt(stack) {
      const el = stack[0];
      if (!el) return true;
      if (el.closest && el.closest(BLOCK)) return false;
      for (const n of el.childNodes || []) if (n.nodeType === 3 && n.textContent.trim()) return false;
      return true;
    },
    peekSpot(top, bottom, h, isFree) {
      // from the middle of the screen down, then up, every 24 px
      const mid = Math.round((top + bottom - h) / 2), tries = [];
      for (let d = 0; mid + d + h <= bottom || mid - d >= top; d += 24) { if (mid + d + h <= bottom) tries.push(mid + d); if (d && mid - d >= top) tries.push(mid - d); }
      return tries.find((y) => isFree(y)) ?? null;
    },
    gapSpot(boxes, top, bottom, h) {
      const edges = [...boxes].sort((p, q) => p.top - q.top);
      let at = top + 8, best = null;
      for (const e of [...edges, { top: bottom, bottom }]) {
        if (e.top - at >= h + 16 && (!best || e.top - at > best.size)) best = { size: e.top - at, y: Math.round(e.top - 8 - h) };
        at = Math.max(at, e.bottom);
      }
      return best ? best.y : null;
    },
    hopsTrip(times, now) { const recent = times.filter((t) => now - t <= HOPS_MS); return recent.length >= HOPS; },
  };

  if (typeof document === 'undefined' || typeof window === 'undefined') { if (typeof globalThis !== 'undefined') globalThis.ASK_CADET = { ...L, STATE_POSE, KEY, POSES }; return; }
  window.ASK_CADET = { ...L, STATE_POSE, KEY, POSES };

  const store = (() => { try { const k = '__t'; localStorage.setItem(k, '1'); localStorage.removeItem(k); return localStorage; } catch { const m = new Map(); return { getItem: (k) => (m.has(k) ? m.get(k) : null), setItem: (k, v) => m.set(k, String(v)), removeItem: (k) => m.delete(k) }; } })();
  const reduced = () => typeof matchMedia === 'function' && matchMedia('(prefers-reduced-motion: reduce)').matches;
  const still = () => store.getItem(KEY.still) === '1' || reduced();
  const hi = () => (window.devicePixelRatio || 1) >= 1.5;
  const src = (pose, h) => `/assets/cadet-${pose}-${hi() ? h * 2 : h}.v1.webp`;
  const el = (tag, cls, text) => { const e = document.createElement(tag); if (cls) e.className = cls; if (text != null) e.textContent = text; return e; };
  const place = () => { const h = (location.hash || '#/home').split('?')[0].split('/')[1] || 'home'; return h === 'due' ? 'today' : h === 'journey' ? 'people' : h; };
  const academyPage = () => ['home', 'leads', 'today', 'people', 'admissions', 'reports', 'calls', 'person'].includes(place()) && !/^#\/tc/.test(location.hash || '');

  const S = { layer: null, outer: null, inner: null, img: null, pose: 'idle', x: null, y: null, w: 64, bub: null, menu: null, chat: null,
    hops: [], lastClick: Date.now(), spoke: 0, moving: false, dragging: false, failed: new Set(), mode: 'on', convo: [], state: null };

  // ---- the layer ----
  function build() {
    if (S.layer) return;
    S.layer = el('div'); S.layer.id = 'cadet'; S.layer.setAttribute('aria-hidden', 'false');
    document.body.appendChild(S.layer);
  }
  function setPose(pose) {
    if (!S.img || S.failed.has(pose)) pose = 'idle';
    if (S.pose === pose && S.img.getAttribute('src')) return;
    S.pose = pose;
    if (still() && S.img.getAttribute('src')) { S.img.style.opacity = '0'; setTimeout(() => { S.img.src = src(pose, H); S.img.style.opacity = '1'; }, 150); }
    else S.img.src = src(pose, H);
  }
  function showFigure() {
    S.outer = el('div', 'cd-o'); S.inner = el('div', 'cd-i'); S.img = el('img', 'cd-fig');
    S.img.alt = 'Ask Intake Agent'; S.img.title = 'Ask Intake Agent: click to ask, right-click for options'; S.img.draggable = false;
    S.img.addEventListener('error', () => {
      if (S.pose === 'idle') { S.outer.remove(); S.outer = null; return; }   // no idle = he does not show; the menu item still opens the chat
      S.failed.add(S.pose); setPose('idle');
    });
    S.img.addEventListener('load', () => { S.w = S.img.getBoundingClientRect().width || S.w; }, { once: true });
    S.inner.appendChild(S.img); S.outer.appendChild(S.inner); S.layer.appendChild(S.outer);
    S.img.addEventListener('click', () => { if (!S.dragging) openChat(); });
    S.img.addEventListener('contextmenu', (e) => { e.preventDefault(); openMenu(e.clientX, e.clientY); });
    let press = 0;
    S.img.addEventListener('touchstart', (e) => { press = setTimeout(() => { const t = e.touches[0]; openMenu(t.clientX, t.clientY); }, 550); }, { passive: true });
    S.img.addEventListener('touchend', () => clearTimeout(press));
    S.img.addEventListener('pointerdown', dragStart);
    setPose('idle');
    // the other poses after he shows (a few KB each)
    setTimeout(() => { for (const p of ['walk', 'point', 'think', 'talk', 'wave']) { const i = new Image(); i.src = src(p, H); } }, 1200);
  }
  // faceRight: the point pose points to the left of the screen, so pointing at something on his right flips him
  function setXY(x, y, { slide = false, arrive = 'idle', faceRight = false } = {}) {
    if (!S.outer) return;
    const calm = still() || S.x === null || (Math.abs(x - S.x) < 2 && Math.abs(y - S.y) < 2);
    S.moveId = (S.moveId || 0) + 1;
    if (!slide || calm) {
      S.outer.style.transition = 'none';
      S.outer.style.transform = `translate(${x}px, ${y}px)`;
      S.x = x; S.y = y;
      S.img.classList.toggle('flip', arrive === 'point' && faceRight && !still()); setPose(arrive);
      return;
    }
    const d = L.durationOf(x - S.x, y - S.y);
    S.img.classList.toggle('flip', L.flipFor(S.x, x));
    setPose('walk'); S.inner.classList.add('sway'); S.moving = true;
    S.outer.style.transition = `transform ${d}s ease-in-out`;
    requestAnimationFrame(() => { S.outer.style.transform = `translate(${x}px, ${y}px)`; });
    const id = S.moveId;
    const done = () => { if (!S.outer) return; S.outer.removeEventListener('transitionend', done); clearTimeout(t); S.inner.classList.remove('sway');
      if (id !== S.moveId) return;   // a newer move or pose owns him now
      S.img.classList.toggle('flip', arrive === 'point' && faceRight); S.moving = false; setPose(arrive); };
    const t = setTimeout(done, d * 1000 + 120);
    S.outer.addEventListener('transitionend', done);
    S.x = x; S.y = y;
  }

  // ---- where he may stand ----
  function view() {
    const nav = document.querySelector('.shell > nav');
    const left = nav && getComputedStyle(nav).position !== 'static' ? Math.max(0, nav.getBoundingClientRect().right) + 8 : 8;
    const chat = S.chat && !L.isPhone(innerWidth) ? S.chat.getBoundingClientRect() : null;
    return { left, top: 56, right: chat ? chat.left - 4 : innerWidth - 8, bottom: innerHeight - 8 };
  }
  function free(x, y, w, h) {
    if (S.layer) S.layer.style.visibility = 'hidden';
    try {
      for (let i = 1; i <= 3; i += 1) for (let j = 0; j <= 4; j += 1) {
        const stack = document.elementsFromPoint(x + (w * i) / 4, y + 6 + ((h - 12) * j) / 4).filter((e) => !(S.bub && S.bub.contains(e)) && !(S.chat && S.chat.contains(e)));
        if (!L.clearAt(stack)) return false;
      }
      return true;
    } finally { if (S.layer) S.layer.style.visibility = ''; }
  }
  function anchors() {
    return [...document.querySelectorAll(ANCHORS)].map((e) => e.getBoundingClientRect())
      .filter((r) => r.width > 60 && r.height > 20 && r.bottom > 0 && r.top < innerHeight);
  }
  // HIS HOME: the empty lower part of the side menu, under its last item. Intake's pages are full of cards that are links,
  // so he rests where nothing is, and leaves it only to point at what was clicked when a free spot is next to it.
  function homeSpot(w) {
    const nav = document.querySelector('.shell > nav');
    if (!nav) return null;
    const r = nav.getBoundingClientRect();
    if (r.width < w + 8 || r.right <= 0 || getComputedStyle(nav).display === 'none') return null;
    const top = Math.max(r.top, 0), bottom = Math.min(r.bottom, innerHeight);
    const spot = L.gapSpot([...nav.querySelectorAll('a, button, select, input, label, [role="radiogroup"], .c-foot, hr')]
      .map((e) => e.getBoundingClientRect()).filter((b) => b.height > 0 && b.bottom > top && b.top < bottom), top, bottom, H);
    if (!spot) return null;
    const x = Math.round(r.left + (r.width - w) / 2);
    return free(x, spot, w, H) ? { x, y: spot } : null;
  }
  function goSomewhere({ near = null, arrive = 'idle' } = {}) {
    if (!S.outer || S.mode !== 'on' || L.isPhone(innerWidth)) return false;
    const saved = store.getItem(KEY.spot);
    if (saved && !near) { try { const p = JSON.parse(saved); setXY(Math.round(p.fx * innerWidth), Math.round(p.fy * innerHeight), { arrive }); return true; } catch { /* a bad value: ignore */ } }
    const w = S.w || 64;
    const spot = (near && L.pick(anchors(), w, H, view(), free, near)) || homeSpot(w) || L.pick(anchors(), w, H, view(), free);
    if (!spot) { S.outer.style.visibility = 'hidden'; return false; }
    S.outer.style.visibility = '';
    setXY(spot.x, spot.y, { slide: !still(), arrive, faceRight: Boolean(near && near.x > spot.x + w / 2) });
    return true;
  }

  // ---- bubbles and his menu ----
  function closeBubble() { if (S.bub) { S.bub.remove(); S.bub = null; } }
  function bubble(text, actions) {
    closeBubble();
    const b = el('div', 'cd-bub'); b.setAttribute('role', 'dialog'); b.setAttribute('aria-label', 'Ask Intake Agent');
    b.appendChild(el('div', null, text));
    const row = el('div', 'cd-acts');
    actions.forEach(([label, fn], i) => { const k = el('button', 'cd-btn' + (i ? ' ghost' : ''), label); k.type = 'button'; k.addEventListener('click', () => { closeBubble(); fn(); }); row.appendChild(k); });
    b.appendChild(row); document.body.appendChild(b); S.bub = b;
    const nav = document.querySelector('.shell > nav');
    const nr = nav ? nav.getBoundingClientRect() : null;
    if (nr && S.outer && !L.isPhone(innerWidth) && S.x !== null && S.x < nr.right) {
      // at home in the menu: the bubble stays in the menu too, above his head
      b.style.maxWidth = Math.max(160, nr.width - 20) + 'px';
      const h = b.getBoundingClientRect().height;
      const above = [...nav.querySelectorAll('a, button, select, input, label, [role="radiogroup"]')].map((e) => e.getBoundingClientRect())
        .filter((x) => x.height > 0 && x.bottom <= S.y).reduce((m, x) => Math.max(m, x.bottom), 0);
      if (S.y - h - 6 >= above + 6) { b.style.left = (nr.left + 10) + 'px'; b.style.top = (S.y - h - 6) + 'px'; return; }
      // no room above him in the menu: beside the menu, at his head
      b.style.maxWidth = '280px';
      b.style.left = (nr.right + 10) + 'px'; b.style.top = Math.max(8, Math.min(innerHeight - b.getBoundingClientRect().height - 8, S.y + 10)) + 'px';
      return;
    }
    const br = b.getBoundingClientRect();
    let x, y;
    if (L.isPhone(innerWidth) || !S.outer) { x = innerWidth - br.width - 62; y = innerHeight / 2 - br.height / 2; }
    else {
      const w = S.w || 64;
      x = S.x - br.width - 10; if (x < view().left) x = S.x + w + 10;
      y = Math.max(60, S.y - 10);
    }
    b.style.left = Math.max(8, Math.min(innerWidth - br.width - 8, x)) + 'px'; b.style.top = Math.max(8, Math.min(innerHeight - br.height - 8, y)) + 'px';
  }
  function closeMenu() { if (S.menu) { S.menu.remove(); S.menu = null; } }
  function openMenu(x, y) {
    closeMenu(); closeBubble();
    const m = el('div', 'cd-menu'); m.setAttribute('role', 'menu');
    const item = (label, fn) => { const k = el('button', null, label); k.type = 'button'; k.setAttribute('role', 'menuitem'); k.addEventListener('click', () => { closeMenu(); fn(); }); m.appendChild(k); };
    item('Drag me anywhere', () => { S.img.classList.add('drag'); S.dragMode = true; });
    item(store.getItem(KEY.still) === '1' ? 'Walk again' : 'Stay still (no walking)', () => { if (store.getItem(KEY.still) === '1') store.removeItem(KEY.still); else store.setItem(KEY.still, '1'); });
    item('Hide for today', () => { store.setItem(KEY.hideDay, L.today()); restart(); });
    item('Never show the walk', () => { store.setItem(KEY.never, '1'); restart(); });
    document.body.appendChild(m); S.menu = m;
    const r = m.getBoundingClientRect();
    m.style.left = Math.min(innerWidth - r.width - 8, x) + 'px'; m.style.top = Math.min(innerHeight - r.height - 8, y) + 'px';
    const f = m.querySelector('button'); if (f) f.focus();
  }
  function dragStart(e) {
    if (!S.dragMode) return;
    e.preventDefault(); S.dragging = true;
    const ox = e.clientX - S.x, oy = e.clientY - S.y;
    const move = (ev) => setXY(ev.clientX - ox, ev.clientY - oy);
    const up = () => {
      removeEventListener('pointermove', move); removeEventListener('pointerup', up);
      store.setItem(KEY.spot, JSON.stringify({ fx: S.x / innerWidth, fy: S.y / innerHeight }));
      S.img.classList.remove('drag'); S.dragMode = false; setTimeout(() => { S.dragging = false; }, 50);
    };
    addEventListener('pointermove', move); addEventListener('pointerup', up);
  }

  // ---- speaking first, pointing, stepping aside ----
  function speakFirst() {
    if (S.mode !== 'on' || S.chat || Date.now() - S.spoke < 600000) return;
    S.spoke = Date.now();
    if (S.outer) { S.moveId = (S.moveId || 0) + 1; S.inner.classList.remove('sway'); S.moving = false; setPose('think'); }
    bubble('Looking for something? I can find it for you.', [['Yes', () => openChat()], ['No thanks', () => setPose('idle')],
      ['Hide for today', () => { store.setItem(KEY.hideDay, L.today()); restart(); }]]);
  }
  function onClick(e) {
    S.lastClick = Date.now();
    if (S.mode !== 'on' || S.chat || !S.outer || L.isPhone(innerWidth) || still()) return;
    if (S.layer.contains(e.target) || (S.bub && S.bub.contains(e.target)) || (S.menu && S.menu.contains(e.target))) return;
    if (S.menu) closeMenu();
    const a = e.target.closest && e.target.closest('[data-cadet-anchor], #view .c-col > h3, #view .jb-col > header, #view .kcol > h3');
    if (!a || Date.now() - S.spoke < 60000) return;
    S.spoke = Date.now();
    const r = a.getBoundingClientRect();
    const went = goSomewhere({ near: { x: r.right, y: r.top }, arrive: 'point' });
    if (!went) return;
    const q = QUESTION[place()];
    setTimeout(() => bubble('I can tell you who is behind these and how long they wait.', [['Ask me', () => openChat(q)], ['Not now', () => setPose('idle')]]), still() ? 0 : 900);
  }
  let lastAside = 0;
  function onMove(e) {
    if (S.mode !== 'on' || !S.outer || S.moving || S.dragging || S.dragMode || S.chat || still() || L.isPhone(innerWidth)) return;
    if (Date.now() - lastAside < 1500 || S.x === null) return;
    const w = S.w || 64;
    const dx = Math.max(S.x - e.clientX, 0, e.clientX - (S.x + w)), dy = Math.max(S.y - e.clientY, 0, e.clientY - (S.y + H));
    if (Math.hypot(dx, dy) > NEAR) return;
    lastAside = Date.now();
    const dir = e.clientX < S.x + w / 2 ? 1 : -1;
    const v = view();
    const nx = Math.max(v.left, Math.min(v.right - w, S.x + dir * ASIDE));
    if (free(nx, S.y, w, H)) setXY(nx, S.y, { slide: true });
    else goSomewhere();
  }

  // ---- the chat (LIGHT, his pick) ----
  const years = () => { try { const q = typeof cScopeQs === 'function' ? cScopeQs() : ''; const m = /(?:^|&)y=([^&]+)/.exec(q || ''); return m ? decodeURIComponent(m[1]).split(',').map(Number).filter(Boolean) : []; } catch { return []; } };
  function card(label, text) {
    const a = el('div', 'cd-a');
    if (label) a.appendChild(el('span', 'cd-lab', label));
    a.appendChild(el('p', null, text));
    return a;
  }
  function addAnswer(log, ans) {
    const a = card(ans.ok ? 'Intake Agent' : 'Not backed by Intake data', ans.text);
    if (ans.figures && ans.figures.length) {
      const figs = el('div', 'cd-figs');
      for (const f of ans.figures) {
        const b = el('button', 'cd-num'); b.type = 'button';
        b.appendChild(el('b', null, String(f.value))); b.appendChild(el('span', null, f.label));
        b.addEventListener('click', () => {
          const old = a.querySelector('.cd-ppl'); if (old) { old.remove(); return; }
          const ul = el('ul', 'cd-ppl');
          if (!f.people.length && !f.notShown) ul.appendChild(el('li', null, 'No list behind this figure.'));
          for (const p of f.people) { const li = el('li'); const k = el('a', null, p.name); k.href = '#/person/' + encodeURIComponent(p.id); li.appendChild(k); li.appendChild(document.createTextNode(' · ' + (p.stage || ''))); ul.appendChild(li); }
          if (f.notShown) ul.appendChild(el('li', 'cd-from', f.notShown + (f.people.length ? ' more' : '') + ' not on your queue'));
          a.appendChild(ul);
        });
        figs.appendChild(b);
      }
      a.appendChild(figs);
    }
    a.appendChild(el('span', 'cd-from', 'From: ' + ((ans.tools || []).join(', ') || 'no tool') + ' · ' + new Date().toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })));
    log.appendChild(a);
    if (ans.followups && ans.followups.length) {
      const fu = el('div', 'cd-fu');
      for (const q of ans.followups) { const k = el('button', 'cd-btn ghost', q); k.type = 'button'; k.addEventListener('click', () => send(q)); fu.appendChild(k); }
      log.appendChild(fu);
    }
  }
  async function send(text) {
    const q = String(text || '').trim();
    if (!q || !S.chat || S.busy) return;
    const log = S.chat.querySelector('.cd-log');
    log.appendChild(el('div', 'cd-q', q));
    const wait = el('div', 'cd-wait', 'Reading Intake…'); log.appendChild(wait); log.scrollTop = log.scrollHeight;
    S.busy = true; if (S.outer) setPose('talk');
    try {
      const r = await post('/api/ask', { question: q, history: S.convo.slice(-20), years: years() });
      wait.remove(); addAnswer(log, r.answer);
      S.convo.push({ role: 'user', text: q }, { role: 'assistant', text: r.answer.text });
    } catch (e) {
      wait.remove(); log.appendChild(card('Intake Agent', (e && e.message) || 'That did not work. Try again.'));
    } finally {
      S.busy = false; log.scrollTop = log.scrollHeight;
      setTimeout(() => { if (S.outer && !S.busy) setPose('idle'); }, TALK_AFTER_MS);
    }
  }
  function suggest() {
    const log = S.chat.querySelector('.cd-log');
    const box = el('div', 'cd-a'); box.appendChild(el('span', 'cd-lab', 'Suggest a change'));
    const ta = el('textarea'); ta.rows = 3; ta.maxLength = 2000; ta.style.cssText = 'width:100%;box-sizing:border-box;font:inherit;border-radius:12px;border:1px solid rgba(41,168,223,.35);padding:8px';
    ta.setAttribute('aria-label', 'Your suggestion');
    const go = el('button', 'cd-btn', 'Pass it on'); go.type = 'button';
    const row = el('div', 'cd-acts'); row.appendChild(go);
    box.appendChild(ta); box.appendChild(row); log.appendChild(box); ta.focus();
    go.addEventListener('click', async () => {
      try {
        await post('/api/ask/suggest', { text: ta.value });
        box.replaceWith(card('Passed on', 'Your suggestion is in Feedback, marked from Ask Intake Agent. Nothing in Intake changed.'));
      } catch (e) { box.appendChild(el('p', null, (e && e.message) || 'That did not work.')); }
    });
  }
  function closeChat() {
    if (!S.chat) return;
    S.chat.remove(); S.chat = null;
    if (S.outer) { setPose('idle'); goSomewhere(); }
  }
  function openChat(prefill) {
    closeBubble(); closeMenu();
    if (S.chat) { const ta = S.chat.querySelector('textarea'); if (prefill && ta) ta.value = prefill; return; }
    const c = el('section', 'cd-chat'); c.setAttribute('role', 'dialog'); c.setAttribute('aria-label', 'Ask Intake Agent');
    const head = el('div', 'cd-head');
    const face = el('img'); face.alt = ''; face.src = `/assets/cadet-peek-${hi() ? 144 : 72}.v1.webp`;
    if (S.mode === 'off') face.removeAttribute('src');
    const t = el('div'); t.appendChild(el('b', null, 'Ask Intake Agent'));
    const x = el('button', 'cd-x', '×'); x.type = 'button'; x.setAttribute('aria-label', 'Close'); x.addEventListener('click', closeChat);
    head.appendChild(face); head.appendChild(t); head.appendChild(x);
    const log = el('div', 'cd-log'); log.setAttribute('aria-live', 'polite');
    log.appendChild(card('Intake Agent', 'Ask me about admissions: who waits longest, where people get stuck, first replies, the funnel.'));
    const form = el('form', 'cd-form');
    const ta = el('textarea'); ta.placeholder = 'Ask about admissions'; ta.setAttribute('aria-label', 'Your question'); ta.maxLength = 4000;
    if (prefill) ta.value = prefill;
    const b = el('button', 'cd-btn', 'Ask'); b.type = 'submit';
    form.appendChild(ta); form.appendChild(b);
    form.addEventListener('submit', (e) => { e.preventDefault(); const v = ta.value; ta.value = ''; send(v); });
    ta.addEventListener('keydown', (e) => { if (e.key === 'Enter' && !e.shiftKey) { e.preventDefault(); form.requestSubmit(); } });
    const foot = el('div', 'cd-foot');
    const sg = el('button', null, 'Suggest a change'); sg.type = 'button'; sg.addEventListener('click', suggest); foot.appendChild(sg);
    if (S.mode !== 'on') { const back = el('button', null, 'Bring the cadet back'); back.type = 'button'; back.addEventListener('click', () => { store.removeItem(KEY.never); store.removeItem(KEY.hideDay); back.remove(); restart(); }); foot.appendChild(back); }
    c.appendChild(head); c.appendChild(log); c.appendChild(form); c.appendChild(foot);
    document.body.appendChild(c); S.chat = c;
    ta.focus();
    // state 5: he walks beside the window and waves once
    if (S.outer && S.mode === 'on' && !L.isPhone(innerWidth)) {
      // beside the window when that spot covers nothing; else he waves from his home in the menu
      const r = c.getBoundingClientRect(); const w = S.w || 64;
      const bx = Math.max(8, r.left - w - 14), by = Math.min(innerHeight - H - 8, r.bottom - H);
      const home = homeSpot(w);
      if (free(bx, by, w, H)) setXY(bx, by, { slide: !still(), arrive: 'wave' });
      else if (home) setXY(home.x, home.y, { slide: !still(), arrive: 'wave' });
      else setPose('wave');
      setTimeout(() => { if (S.outer && !S.busy) setPose('idle'); }, 2400);
    }
  }

  // ---- the menu item: the way in when he is off, on the phone, or if his picture fails ----
  // a speech bubble drawn like the menu's other icons (built as nodes: no markup from a string)
  function icon() {
    const NS = 'http://www.w3.org/2000/svg';
    const svg = document.createElementNS(NS, 'svg'); svg.setAttribute('viewBox', '0 0 20 20'); svg.setAttribute('aria-hidden', 'true');
    const p = document.createElementNS(NS, 'path'); p.setAttribute('d', 'M4 5.5A2.5 2.5 0 0 1 6.5 3h7A2.5 2.5 0 0 1 16 5.5v5a2.5 2.5 0 0 1-2.5 2.5H9l-3.5 3v-3h0A1.5 1.5 0 0 1 4 11.5z');
    svg.appendChild(p); return svg;
  }
  function menuItems() {
    const nav = document.querySelector('.cnav');
    if (nav && !nav.querySelector('.c-navask')) {
      const a = el('a', 'c-navask'); a.href = '#'; a.setAttribute('data-ask-open', '1'); a.title = 'Ask about admissions';
      a.appendChild(icon()); a.appendChild(el('span', null, 'Ask Intake Agent'));
      const help = nav.querySelector('#cnHelp'); if (help) help.before(a); else nav.appendChild(a);
    }
    const more = document.querySelector('.cmore-sheet');
    if (more && !more.querySelector('[data-ask-open]')) { const a = el('a'); a.href = '#'; a.setAttribute('data-ask-open', '1'); a.appendChild(el('span', null, 'Ask Intake Agent')); more.appendChild(a); }
  }
  document.addEventListener('click', (e) => {
    const k = e.target.closest && e.target.closest('[data-ask-open]');
    if (!k) return;
    e.preventDefault();
    if (typeof cMoreClose === 'function') cMoreClose();
    openChat();
  }, true);

  // ---- start, and start again after a menu choice ----
  function clear() { if (S.layer) S.layer.replaceChildren(); S.outer = null; S.img = null; S.x = null; S.y = null; closeBubble(); closeMenu(); }
  function restart() {
    clear();
    S.mode = L.mode(store, L.today());
    if (S.mode === 'off' || !academyPage()) return;   // off = not one request for a cadet file
    build();
    if (S.mode === 'nap') {
      const tab = el('div', 'cd-nap'); tab.setAttribute('role', 'button'); tab.tabIndex = 0;
      const im = el('img'); im.alt = ''; im.src = `/assets/cadet-nap-${hi() ? 192 : 96}.v1.webp`;
      im.addEventListener('error', () => im.remove());
      tab.appendChild(im); tab.appendChild(el('span', null, 'asleep for today · click to wake'));
      const wake = () => { store.removeItem(KEY.hideDay); restart(); };
      tab.addEventListener('click', wake); tab.addEventListener('keydown', (e) => { if (e.key === 'Enter') wake(); });
      S.layer.appendChild(tab); return;
    }
    if (L.isPhone(innerWidth)) {
      const pk = el('img', 'cd-peek'); pk.alt = 'Ask Intake Agent'; pk.src = `/assets/cadet-peek-${hi() ? 144 : 72}.v1.webp`;
      pk.addEventListener('error', () => pk.remove()); pk.addEventListener('click', () => openChat());
      S.layer.appendChild(pk); S.peek = pk; peekSoon(); return;
    }
    showFigure();
    setTimeout(() => goSomewhere(), 300);
  }
  // the phone peek: the first height on the right edge where it covers no text, number or chart; none = a thin sliver in the margin
  function placePeek() {
    const pk = S.peek; if (!pk || !pk.isConnected) return;
    const top = (document.querySelector('header, .ctop')?.getBoundingClientRect().bottom || 0) + 8;
    const bottom = (document.querySelector('.ctabs')?.getBoundingClientRect().top || innerHeight) - 8;
    const y = L.peekSpot(top, bottom, 72, (yy) => free(innerWidth - 50, yy, 50, 72));
    pk.classList.toggle('sliver', y === null);
    pk.style.top = (y === null ? Math.round(bottom - 160) : y) + 'px';
  }
  // pages fill in after the route changes: look again when the data has arrived
  function peekSoon() { placePeek(); [700, 1800, 4000].forEach((ms) => setTimeout(placePeek, ms)); }
  let scrollT = 0;
  function start() {
    menuItems();
    restart();
    addEventListener('hashchange', () => {
      S.hops.push(Date.now()); S.hops = S.hops.filter((t) => Date.now() - t <= HOPS_MS); S.lastClick = Date.now();
      closeBubble(); menuItems();
      if (!academyPage()) { clear(); return; }
      peekSoon();
      if (!S.layer || (!S.outer && S.mode === 'on' && !L.isPhone(innerWidth))) { restart(); return; }
      if (L.hopsTrip(S.hops, Date.now())) { S.hops = []; setTimeout(speakFirst, 1200); }
      setTimeout(() => { if (!S.chat) goSomewhere(); }, 700);
    });
    addEventListener('scroll', () => { clearTimeout(scrollT); scrollT = setTimeout(() => { placePeek(); if (S.outer && !S.chat && S.x !== null && !free(S.x, S.y, S.w || 64, H)) goSomewhere(); }, 180); }, { passive: true, capture: true });
    addEventListener('resize', () => { clearTimeout(scrollT); scrollT = setTimeout(() => { const ph = L.isPhone(innerWidth); if (ph !== S.wasPhone) { S.wasPhone = ph; restart(); } else goSomewhere(); }, 250); });
    S.wasPhone = L.isPhone(innerWidth);
    document.addEventListener('click', onClick);
    document.addEventListener('mousemove', onMove, { passive: true });
    document.addEventListener('keydown', (e) => { if (e.key === 'Escape') { closeMenu(); closeBubble(); closeChat(); } });
    setInterval(() => { if (Date.now() - S.lastClick > STAY_MS) { S.lastClick = Date.now(); speakFirst(); } }, 5000);
  }
  // nothing in the first paint: start when the page is idle and somebody is signed in (the menu exists)
  function whenReady(tries = 0) {
    if (document.querySelector('.cnav') || tries > 120) { if (document.querySelector('.cnav')) start(); return; }
    setTimeout(() => whenReady(tries + 1), 500);
  }
  const go = () => (typeof requestIdleCallback === 'function' ? requestIdleCallback(() => whenReady(), { timeout: 3000 }) : setTimeout(whenReady, 1500));
  if (document.readyState === 'complete') go(); else addEventListener('load', go);
})();

// Draws covers over the QR codes that screenshots show, and nothing else. It
// never changes, hides or downloads the page's own content, and never opens
// or interprets what a code contains.
//
// A cover exists only while its code is on screen. Covers are solid except for
// a very faint strip down the middle, through which each screenshot reveals
// whether the code changed. When it did, the cover steps aside for one
// screenshot to look again. The strip shows a fifth of the code and none of
// its corner squares, so no camera or contrast boost can read the code.
(() => {
  const send = async (message) => {
    const answer = await chrome.runtime.sendMessage(message);
    if (!answer?.ok) throw new Error(answer?.error ?? 'no answer');
  };
  const observed = { subtree: true, childList: true, characterData: true, attributes: true, attributeFilter: ['src', 'srcset', 'style', 'class', 'hidden', 'open'] };

  // Frames only report activity. The top page covers everything on screen.
  if (window !== window.top) {
    let timer = 0;
    const report = () => {
      timer ||= setTimeout(() => { timer = 0; send({ type: 'frameChanged' }).catch(() => {}); }, 200);
    };
    const listen = () => {
      addEventListener('scroll', report, { capture: true, passive: true });
      addEventListener('load', report, true);
    };
    listen();
    new MutationObserver((changes) => {
      if (changes.some((c) => c.target === document)) listen(); // See the note in the other listen().
      report();
    }).observe(document, observed);
    return;
  }

  const covers = new Set();
  const allowed = new Set(); // code texts the user chose to show, until the page is refreshed
  const pageId = crypto.getRandomValues(new Uint32Array(2)).join('-');
  let lastId = 0;

  // ---- The layer that holds the covers ----

  // Created by namespace because the document may be an SVG or XML file.
  const make = (name) => document.createElementNS('http://www.w3.org/1999/xhtml', name);
  const host = make('div');
  const root = host.attachShadow({ mode: 'closed' });
  const sheet = new CSSStyleSheet();
  // Important rules in here outrank anything the page sets on the host. Keep
  // the strip's colour in step with COVER in decode.js, in every state.
  sheet.replaceSync(`
    :host { all: initial !important; position: fixed !important; inset: 0 !important; display: block !important;
      width: 100vw !important; height: 100vh !important; pointer-events: none !important; overflow: hidden !important;
      z-index: 2147483647 !important; }
    button { forced-color-adjust: none; position: absolute; box-sizing: border-box; margin: 0; padding: 4px; overflow: hidden; pointer-events: auto;
      display: flex; flex-direction: column; align-items: center; justify-content: center; gap: 6px; text-align: center;
      background: linear-gradient(90deg, #7a1712 40%, rgb(122 23 18 / 0.985) 40% 60%, #7a1712 60%); color: #fff; border: 0; outline: 2px solid #7a1712; border-radius: 4px;
      font: 13px/1.3 system-ui, sans-serif; cursor: pointer; }
    button:focus-visible { outline: 4px solid #ffbf47; }
    b { font-size: 16px; line-height: 1.2; }
    .site { overflow-wrap: anywhere; }
    .action { padding: 5px 12px; border: 1px solid #fff; border-radius: 99px; background: #fff; color: #7a1712; font-weight: 600; }
    .action::before { content: attr(data-long); }
    button:hover .action, button:focus-visible .action { background: #ffe9b8; border-color: #ffe9b8; text-decoration: underline; }
    /* Keep most of the strip free of lettering, or changes cannot be seen. */
    .medium { gap: 4px; padding: 2px; } .medium .site, .tiny .site, .tiny b { display: none; }
    .medium b { font-size: 12px; } .medium .action { padding: 3px 7px; font-size: 11px; line-height: 1.2; }
    .tiny { padding: 0; } .tiny .action { padding: 1px 5px; font-size: 10px; line-height: 1.3; }
    .tiny .action::before { content: attr(data-short); }
  `);
  root.adoptedStyleSheets = [sheet];
  host.setAttribute('popover', 'manual');

  // Everything outside an open modal dialog is inert, so covers go inside it.
  const layerParent = () => [...document.querySelectorAll('dialog:modal')].at(-1) ?? document.documentElement;

  let remounts = [];
  function mountLayer() {
    const parent = layerParent();
    if (parent && host.parentNode !== parent) {
      // A page that keeps removing the layer is fighting it. Hide the elements
      // that contain codes instead of looping against the page forever.
      const now = performance.now();
      remounts = [...remounts.filter((t) => now - t < 5000), now];
      if (remounts.length > 100) {
        for (const { anchor } of covers) anchor.animate({ opacity: [0, 0] }, { duration: 1e9 });
        return;
      }
      parent.append(host);
    }
    // The top layer keeps covers above page dialogs and any z-index.
    if (host.isConnected && !host.matches(':popover-open')) host.showPopover();
  }

  function raiseLayer() {
    if (host.matches(':popover-open')) host.hidePopover();
    mountLayer();
  }

  // ---- Covers ----

  // `area` is the code's position as fractions of the anchor's box, so the
  // cover follows its anchor between screenshots.
  const codeRect = ({ anchor, area }) => {
    const box = anchor.getBoundingClientRect();
    return { x: box.left + area.x * box.width, y: box.top + area.y * box.height, w: area.w * box.width, h: area.h * box.height };
  };
  const MARGIN = 0.08; // How far a cover extends past its code.
  const grown = (r, by) => ({ x: r.x - r.w * by, y: r.y - r.h * by, w: r.w * (1 + 2 * by), h: r.h * (1 + 2 * by) });
  const contains = (r, x, y) => x >= r.x && y >= r.y && x <= r.x + r.w && y <= r.y + r.h;
  const overlaps = (a, b) => a.x < b.x + b.w && b.x < a.x + a.w && a.y < b.y + b.h && b.y < a.y + a.h;

  // Ancestors that cut off the anchor when it scrolls out of them.
  function findClippers(anchor) {
    const found = [];
    let position = getComputedStyle(anchor).position;
    for (let el = anchor; el && el !== document.body && el !== document.documentElement; el = el.parentElement) {
      if (el.matches(':modal, :popover-open, :fullscreen')) break; // Drawn outside its ancestors.
      if (el === anchor) continue;
      const style = getComputedStyle(el);
      const holdsFixed = style.transform !== 'none' || style.filter !== 'none' || style.perspective !== 'none' || /paint|layout|strict|content/.test(style.contain);
      if (position === 'fixed' && !holdsFixed) continue;
      if (position === 'absolute' && style.position === 'static' && !holdsFixed) continue;
      if (style.overflowX !== 'visible' || style.overflowY !== 'visible') found.push(el);
      position = style.position;
    }
    return found;
  }

  function setText(cover, { text, label }) {
    if (cover.text === text) return;
    cover.text = text;
    cover.site.textContent = label;
    cover.button.setAttribute('aria-label', `QR code blocked. ${label}. Click to safely see where it leads.`);
  }

  function addCover(code, anchor, area) {
    const button = make('button');
    button.type = 'button';
    const title = make('b');
    title.textContent = 'QR code blocked';
    const site = make('span');
    site.className = 'site';
    const action = make('span');
    action.className = 'action';
    action.dataset.long = 'Click to check safely';
    action.dataset.short = 'Check';
    button.append(title, site, action);
    button.title = 'Click to safely see where this code leads. Nothing opens until you choose.';
    const cover = {
      id: ++lastId, anchor, area, button, site,
      print: code.print, // What the code looks like, to notice changes.
      clippers: findClippers(anchor), clipped: false, shown: null, css: '',
      suspect: false, peekedAt: -Infinity,
    };
    setText(cover, code);
    button.addEventListener('click', () => openDetails(cover)); // Keyboard use.
    covers.add(cover);
    root.append(button);
    place(cover);
    startPlacing();
  }

  function removeCover(cover) {
    covers.delete(cover);
    cover.button.remove();
  }

  function place(cover) {
    if (!cover.anchor.isConnected) return removeCover(cover);
    const r = grown(codeRect(cover), MARGIN);
    const s = { left: r.x, top: r.y, right: r.x + r.w, bottom: r.y + r.h };
    for (const el of cover.clippers) {
      const b = el.getBoundingClientRect();
      s.left = Math.max(s.left, b.left);
      s.top = Math.max(s.top, b.top);
      s.right = Math.min(s.right, b.right);
      s.bottom = Math.min(s.bottom, b.bottom);
    }
    const visible = r.w > 0 && s.right > s.left && s.bottom > s.top;
    cover.clipped = !visible || s.left > r.x || s.top > r.y || s.right < r.x + r.w || s.bottom < r.y + r.h;
    cover.shown = visible ? { x: s.left, y: s.top, w: s.right - s.left, h: s.bottom - s.top } : null;
    const zoom = host.currentCSSZoom || 1;
    const px = (n) => `${Math.round((n / zoom) * 100) / 100}px`;
    const inset = [s.top - r.y, r.x + r.w - s.right, r.y + r.h - s.bottom, s.left - r.x].map(px).join(' ');
    const css = visible
      ? `left:${px(r.x)};top:${px(r.y)};width:${px(r.w)};height:${px(r.h)};${cover.clipped ? `clip-path:inset(${inset})` : ''}`
      : 'display:none';
    if (css === cover.css) return;
    cover.css = css;
    cover.button.style.cssText = css;
    cover.button.className = r.w < 80 || r.h < 60 ? 'tiny' : r.w < 180 || r.h < 170 ? 'medium' : '';
  }

  let placing = false;
  function startPlacing() {
    if (placing) return;
    placing = true;
    const step = () => {
      for (const cover of [...covers]) place(cover);
      placing = covers.size > 0;
      if (placing) requestAnimationFrame(step);
    };
    requestAnimationFrame(step);
  }

  // ---- Opening the details ----

  // Looks under the cover first, because the details must describe the code
  // that is there now. The strip cannot tell apart two very similar codes.
  async function openDetails(cover) {
    const at = cover.shown;
    const opening = send({ type: 'openPanel' });
    await current; // A screenshot already on its way may be out of date.
    cover.suspect = true;
    cover.peekedAt = -Infinity;
    await sweepNow();
    const there = covers.has(cover) ? cover : [...covers].find((c) => c.shown && at && overlaps(c.shown, at));
    await send({ type: 'found', text: there?.text ?? null });
    await opening;
  }

  // Clicks are matched by position, ahead of every page handler, so a page can
  // neither swallow them nor receive them through a cover.
  function onPointer(event) {
    if (!event.isTrusted || (event.type === 'click' && !event.detail)) return;
    const cover = [...covers].find((c) => c.shown && contains(c.shown, event.clientX, event.clientY));
    if (!cover) return;
    event.preventDefault();
    event.stopImmediatePropagation();
    if (event.type === 'click') openDetails(cover).catch(() => {});
  }

  // ---- Screenshots ----

  // The part of the page that a screenshot shows, in the coordinates that
  // getBoundingClientRect uses. Pinch zoom shows only a piece of the window.
  function viewState() {
    const v = window.visualViewport;
    const zoomed = v && v.scale !== 1;
    return {
      scrollX, scrollY,
      left: zoomed ? v.offsetLeft : 0,
      top: zoomed ? v.offsetTop : 0,
      width: zoomed ? v.width : innerWidth,
      height: zoomed ? v.height : innerHeight,
    };
  }

  let stepAsideTimer = 0;
  function stepBack() {
    clearTimeout(stepAsideTimer);
    for (const { button } of covers) button.style.opacity = '';
  }

  async function prepare() {
    const now = performance.now();
    for (const cover of [...covers]) place(cover);
    // Under a changing picture, look again at most every 1.5 seconds.
    const peeking = [...covers].filter((c) => c.suspect && c.shown && now - c.peekedAt > 1500);
    if (peeking.length) {
      for (const cover of peeking) {
        cover.peekedAt = now;
        cover.button.style.opacity = '0';
      }
      stepAsideTimer = setTimeout(stepBack, 1000);
    }
    if (covers.size) {
      // Let the covers be drawn as they now are, or the screenshot misleads.
      const frame = () => new Promise((resolve) => { requestAnimationFrame(resolve); setTimeout(resolve, 100); });
      await frame();
      await frame();
    }
    // The see-through strip of a cover, as far as it is on screen.
    const strip = (c) => {
      const r = grown(codeRect(c), MARGIN);
      const left = Math.max(c.shown.x, r.x + r.w * 0.4);
      const right = Math.min(c.shown.x + c.shown.w, r.x + r.w * 0.6);
      return { x: left, y: c.shown.y, w: right - left, h: c.shown.h };
    };
    return {
      pageId,
      view: viewState(),
      peeked: peeking.map((c) => c.id),
      covers: [...covers].filter((c) => c.shown && !peeking.includes(c)).map((c) => ({ id: c.id, rect: codeRect(c), strip: strip(c) })),
    };
  }

  // How alike two fingerprints are: 1 is the same pattern, 0 is unrelated. This
  // is their correlation, so a screen that shifts colours does not matter. Null
  // means that too little is on screen to tell.
  function likeness(a, b) {
    const pairs = a.map((value, i) => [value, b[i]]).filter(([x, y]) => x !== null && y !== null);
    if (pairs.length < a.length / 25) return null;
    const mean = (k) => pairs.reduce((sum, pair) => sum + pair[k], 0) / pairs.length;
    const [meanA, meanB] = [mean(0), mean(1)];
    let both = 0;
    let varianceA = 0;
    let varianceB = 0;
    for (const [x, y] of pairs) {
      both += (x - meanA) * (y - meanB);
      varianceA += (x - meanA) ** 2;
      varianceB += (y - meanB) ** 2;
    }
    return both / (Math.sqrt(varianceA * varianceB) || Infinity);
  }

  // The page may have scrolled since the screenshot. Try the code's place both
  // with and without that movement, and keep the element that fits it best.
  function locate(rect, scroll) {
    const places = [{ ...rect, x: rect.x + scroll.x - scrollX, y: rect.y + scroll.y - scrollY }, rect];
    let best = null;
    for (const r of places) {
      const slack = r.w * 0.15;
      let el = document.elementsFromPoint(r.x + r.w / 2, r.y + r.h / 2).find((e) => e !== host) ?? document.documentElement;
      const holds = (b) => b.left <= r.x + slack && b.top <= r.y + slack && b.right >= r.x + r.w - slack && b.bottom >= r.y + r.h - slack;
      while (el.parentElement && !holds(el.getBoundingClientRect())) el = el.parentElement;
      const box = el.getBoundingClientRect();
      const size = box.width * box.height;
      if (size && (!best || size < best.size)) best = { el, box, r, size };
    }
    if (!best) return null;
    const { el, box, r } = best;
    return { rect: r, anchor: el, area: { x: (r.x - box.left) / box.width, y: (r.y - box.top) / box.height, w: r.w / box.width, h: r.h / box.height } };
  }

  // Returns whether anything changed.
  function applyResult({ scroll, codes, peeked, prints }) {
    let changed = false;
    const confirmed = new Set();
    let hiddenLayer = false;
    for (const code of codes) {
      if (allowed.has(code.text)) continue;
      const found = locate(code.rect, scroll);
      if (!found) continue;
      changed = true;
      const known = [...covers].find((c) => !confirmed.has(c) && overlaps(codeRect(c), found.rect));
      if (!known) { addCover(code, found.anchor, found.area); continue; }
      confirmed.add(known);
      // Readable although its cover was in place: something hid the cover.
      const uncovered = !peeked.includes(known.id);
      hiddenLayer ||= uncovered;
      const clippers = uncovered && known.clipped ? [] : known.anchor === found.anchor ? known.clippers : findClippers(found.anchor);
      Object.assign(known, { anchor: found.anchor, area: found.area, clippers, print: code.print, suspect: false });
      setText(known, code);
      place(known);
    }
    for (const cover of [...covers]) {
      if (peeked.includes(cover.id) && !confirmed.has(cover)) { removeCover(cover); changed = true; }
      const seen = prints.find((p) => p.id === cover.id);
      if (seen && !confirmed.has(cover)) cover.suspect = (likeness(seen.print, cover.print) ?? 1) < 0.6;
    }
    if (hiddenLayer) raiseLayer();
    else if (covers.size) mountLayer();
    return changed;
  }

  let timer = 0;
  let due = Infinity;
  let quiet = 0; // Screenshots in a row that changed nothing.
  let current = null;

  function sweepNow() {
    clearTimeout(timer);
    due = Infinity;
    current ??= send({ type: 'sweep' }).catch(() => {}).finally(() => { current = null; });
    return current;
  }

  function requestSweep(delay) {
    if (document.visibilityState !== 'visible' || performance.now() + delay >= due) return;
    clearTimeout(timer);
    due = performance.now() + delay;
    timer = setTimeout(async () => {
      await sweepNow();
      if ([...covers].some((c) => c.suspect)) requestSweep(0);
    }, delay);
  }

  // A page that changes constantly is looked at less often while nothing comes of it.
  const pageChanged = () => requestSweep(Math.min(150 * 2 ** quiet, 1500));
  const userMoved = () => { quiet = 0; requestSweep(150); };

  chrome.runtime.onMessage.addListener((message, _sender, reply) => {
    if (message.type === 'prepare') {
      prepare().then(reply);
      return true;
    }
    if (message.type === 'captured') {
      stepBack();
      reply(viewState());
    }
    if (message.type === 'result') {
      quiet = applyResult(message) ? 0 : quiet + 1;
      reply();
    }
    if (message.type === 'frameChanged') pageChanged();
    if (message.type === 'show') {
      allowed.add(message.text);
      for (const cover of [...covers]) if (cover.text === message.text) removeCover(cover);
    }
    return undefined;
  });

  // ---- Watching the page ----

  const raise = () => { if (covers.size) raiseLayer(); userMoved(); };
  const onToggle = (event) => { if (event.target !== host) raise(); };

  // document.open() erases every listener, so this runs again when the page is
  // rewritten. Adding a listener that is already there has no effect.
  function listen() {
    for (const type of ['pointerdown', 'pointerup', 'mousedown', 'mouseup', 'click', 'auxclick', 'dblclick']) {
      addEventListener(type, onPointer, { capture: true, passive: false });
    }
    for (const type of ['load', 'DOMContentLoaded', 'resize', 'visibilitychange']) addEventListener(type, userMoved, true);
    addEventListener('scroll', userMoved, { capture: true, passive: true });
    addEventListener('toggle', onToggle, true);
    addEventListener('fullscreenchange', raise, true);
    visualViewport?.addEventListener('resize', userMoved);
    visualViewport?.addEventListener('scroll', userMoved);
  }
  listen();

  new MutationObserver((changes) => {
    // Runs before the next paint, so removing the layer never exposes a code.
    if (covers.size && host.parentNode !== layerParent()) mountLayer();
    if (changes.some((c) => c.target === document)) listen();
    if (changes.some((c) => c.target !== host && ![...c.addedNodes, ...c.removedNodes].includes(host))) pageChanged();
  }).observe(document, observed);
  setInterval(() => requestSweep(0), 2000); // Video, canvas and timed changes.
})();

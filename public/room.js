import { DECK, summarize, fmt } from '/logic.js';
import { resetTime } from '/paused.js';

const $ = (id) => document.getElementById(id);
const store = {
  get(k) { try { return localStorage.getItem(k); } catch { return null; } },
  set(k, v) { try { localStorage.setItem(k, v); } catch { /* storage blocked */ } },
};
const esc = (s) => String(s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);
const CUP = '<svg viewBox="0 0 24 24" role="img" aria-label="coffee"><path d="M4 9h12v5a5 5 0 0 1-5 5H9a5 5 0 0 1-5-5V9Z" fill="none" stroke="currentColor" stroke-width="2"/><path d="M16 10.5h1.5a2.5 2.5 0 0 1 0 5H16" fill="none" stroke="currentColor" stroke-width="2"/><path d="M8 3.5c-.8 1 .8 2-.1 3M12 3.5c-.8 1 .8 2-.1 3" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round"/></svg>';
const face = (v) => (v === 'cup' ? CUP : v == null ? '' : esc(v));
const said = (v) => (v === 'cup' ? 'coffee' : v === '?' ? 'not sure' : v);
const MOON = '<svg class="moon" viewBox="0 0 24 24" aria-hidden="true"><path d="M20 14.5A8 8 0 0 1 9.5 4a8 8 0 1 0 10.5 10.5Z" fill="currentColor"/></svg>';
const initials = (name) => name.trim().split(/\s+/).slice(0, 2).map((w) => w[0]).join('').toUpperCase() || '?';
const KEYS = ['0', '1', '2', '3', '5', '8', '?'];
/** The tab leaves the room after this long in the background, and rejoins when you come back. */
const HIDDEN_LEAVE_MS = 30 * 60 * 1000;

const slug = decodeURIComponent(location.pathname.split('/')[2] || '');
const link = `${location.origin}/r/${slug}`;
const OBS_KEY = `cd-observer:${slug}`;

// This browser's private id. It is sent only to the server, never shown to
// other people, and every tab and reconnect uses it to keep the same seat.
const cid = (() => {
  let v = store.get('cd-cid');
  if (!v || !/^[A-Za-z0-9-]{8,64}$/.test(v)) {
    v = crypto.randomUUID();
    store.set('cd-cid', v);
  }
  return v;
})();
// Your name is shared by every room; watching is per room.
const me = { name: (store.get('cd-name') || '').slice(0, 24), observer: store.get(OBS_KEY) === '1' };

// Remember this room for the landing page.
(() => {
  let list = [];
  try { list = JSON.parse(store.get('cd-recent') || '[]'); } catch { /* ignore */ }
  if (!Array.isArray(list)) list = [];
  list = [slug, ...list.filter((s) => typeof s === 'string' && s !== slug)].slice(0, 6);
  store.set('cd-recent', JSON.stringify(list));
})();

$('rname').textContent = slug;
$('rname').title = slug;
$('joinroom').textContent = `Room ${slug}`;
document.title = `${slug} · Cards Down`;

let state = null;
let ws = null;
let offset = 0;
let retry = 0;
let pingT = null;
let reconnectT = null;
let hiddenT = null;
let lastPong = 0;

/* ---------- Socket ---------- */

function connect() {
  clearTimeout(reconnectT);
  clearInterval(pingT);
  if (ws) { ws.onclose = null; try { ws.close(); } catch { /* ignore */ } }
  const proto = location.protocol === 'https:' ? 'wss' : 'ws';
  const sock = new WebSocket(`${proto}://${location.host}/ws/${encodeURIComponent(slug)}`);
  ws = sock;
  sock.onopen = () => {
    retry = 0;
    lastPong = Date.now();
    setConn('live');
    hello();
    pingT = setInterval(() => {
      if (sock.readyState !== 1) return;
      // A socket that survived a laptop sleep can look open while nothing gets through.
      if (Date.now() - lastPong > 65000) { connect(); return; }
      sock.send('ping');
    }, 25000);
  };
  sock.onmessage = (e) => {
    lastPong = Date.now();
    if (e.data === 'pong') return;
    let m;
    try { m = JSON.parse(e.data); } catch { return; }
    if (m.t === 'state') {
      offset = m.now - Date.now();
      const prev = state;
      state = m;
      adoptSelf();
      announce(prev, m);
      seeRelabels(prev, m);
      render();
    }
  };
  sock.onclose = (e) => {
    if (ws !== sock) return;
    clearInterval(pingT);
    setConn('down', e.code === 1008 && e.reason === 'room full' ? 'Room is full' : 'Reconnecting');
    reconnectT = setTimeout(connect, Math.min(10000, 400 * 2 ** retry++));
    if (retry === 4 || retry % 20 === 0) explain(sock);
  };
}

/** Still not connected: say so plainly when the site itself has run out for the day. */
async function explain(sock) {
  try {
    const res = await fetch(`/r/${slug}`, { cache: 'no-store' });
    if (ws !== sock || (res.status !== 429 && res.status < 500)) return;
    setConn('down', `Paused: today's free allowance is used up. Back ${resetTime()}`);
  } catch { /* offline: "Reconnecting" already says it */ }
}

/** Leave the room without reconnecting (the tab sat in the background). */
function pause() {
  clearTimeout(reconnectT);
  clearInterval(pingT);
  if (ws) { ws.onclose = null; try { ws.close(1000, 'tab hidden'); } catch { /* ignore */ } }
  ws = null;
  setConn('paused', 'Paused while this tab was in the background');
}

function send(obj) {
  if (ws && ws.readyState === 1) ws.send(JSON.stringify(obj));
}

function hello() {
  if (me.name) send({ t: 'hello', cid, name: me.name, observer: me.observer });
}

function setConn(mode, msg = '') {
  $('conn').classList.toggle('live', mode === 'live');
  $('connmsg').textContent = mode === 'live' ? '' : msg;
}

/** Check the connection right away when the tab comes back or the network returns. */
function recheck() {
  if (!me.name) return;
  if (!ws || ws.readyState > 1) { connect(); return; }
  if (ws.readyState !== 1) return;
  const asked = Date.now();
  ws.send('ping');
  setTimeout(() => { if (lastPong < asked) connect(); }, 4000);
}
document.addEventListener('visibilitychange', () => {
  clearTimeout(hiddenT);
  if (document.hidden) hiddenT = setTimeout(() => { if (document.hidden) pause(); }, HIDDEN_LEAVE_MS);
  else recheck();
});
window.addEventListener('online', recheck);

/** The server is the source of truth for your name and watching status, so this room's tabs agree. */
function adoptSelf() {
  const self = state.people.find((p) => p.id === state.you);
  if (!self || (self.name === me.name && self.observer === me.observer)) return;
  me.name = self.name;
  me.observer = self.observer;
  store.set('cd-name', me.name);
  store.set(OBS_KEY, me.observer ? '1' : '0');
  updateYou();
}

// Another tab changed your name, or watching in this same room.
window.addEventListener('storage', (e) => {
  if (e.key !== 'cd-name' && e.key !== OBS_KEY) return;
  me.name = (store.get('cd-name') || '').slice(0, 24);
  me.observer = store.get(OBS_KEY) === '1';
  updateYou();
  render();
});

/* ---------- Hand ---------- */

const handEl = $('hand');
for (const v of DECK) {
  const b = document.createElement('button');
  b.type = 'button';
  b.className = 'hc';
  b.dataset.v = v;
  b.setAttribute('aria-pressed', 'false');
  b.setAttribute('aria-label', v === 'cup' ? 'Coffee break' : v === '?' ? 'Not sure' : `Vote ${v}`);
  const ix = v === 'cup' ? '' : v;
  b.innerHTML = `<span class="ix tl" aria-hidden="true">${esc(ix)}</span>${face(v)}<span class="ix br" aria-hidden="true">${esc(ix)}</span>`;
  b.addEventListener('click', () => vote(v));
  handEl.insertBefore(b, $('watch'));
}

function myself() {
  return state?.people.find((p) => p.id === state.you);
}

function vote(v) {
  if (!state || state.revealed || me.observer) return;
  const current = myself()?.v ?? null;
  send({ t: 'vote', v: current === v ? null : v });
}

/* ---------- Seat layout ---------- */

/** Points spaced evenly along an ellipse by arc length, starting at the bottom. */
function ellipse(rx, ry, n) {
  const N = 720;
  const pts = [];
  const len = [0];
  for (let i = 0; i <= N; i++) {
    const t = Math.PI / 2 + (i / N) * 2 * Math.PI;
    pts.push([rx * Math.cos(t), ry * Math.sin(t)]);
    if (i) len.push(len[i - 1] + Math.hypot(pts[i][0] - pts[i - 1][0], pts[i][1] - pts[i - 1][1]));
  }
  const out = [];
  let j = 0;
  for (let k = 0; k < n; k++) {
    const target = (k / n) * len[N];
    while (len[j + 1] < target) j++;
    out.push(pts[j]);
  }
  return out;
}

/**
 * Fit n seats around the table: cards as large as the space allows, name tags
 * narrowed, then dropped to initials, until no two neighbours overlap and the
 * middle of the felt stays clear. tagH is the measured height of a name tag.
 * Returns null when n seats can't fit even at the smallest size.
 */
function trySeats(n, w, h, tagH) {
  let cw = Math.max(26, Math.min(86, h * 0.125, w * 0.056));
  let tagW = Math.max(80, Math.min(150, w * 0.3));
  let compact = false;
  const centerHalf = Math.min(90, w * 0.22);
  for (let k = 0; k < 60; k++) {
    const seatH = cw * 1.4 + 6 + tagH;
    const seatW = Math.max(cw, compact ? tagH + 6 : tagW);
    const rx = Math.max(30, w / 2 - seatW / 2 - 6);
    const ry = Math.max(30, h / 2 - seatH / 2 - 4);
    const pts = ellipse(rx, ry, n);
    let ok = rx - seatW / 2 >= centerHalf;
    for (let i = 0; i < n && n > 1 && ok; i++) {
      const a = pts[i];
      const b = pts[(i + 1) % n];
      if (Math.abs(a[0] - b[0]) < seatW + 6 && Math.abs(a[1] - b[1]) < seatH + 4) ok = false;
    }
    if (ok) return { cw, tagW, compact, rx, ry, seatW, seatH, pts };
    const floor = compact ? 20 : 26;
    if (!compact && tagW > 80) tagW -= 10;
    else if (!compact) compact = true;
    else if (cw > floor) cw = Math.max(floor, cw * 0.9);
    else return null;
  }
  return null;
}

/** The most seats (up to n) that fit; when some don't, the last seat becomes a "+N" chip. */
function fitSeats(n, w, h, tagH) {
  for (let k = Math.max(n, 1); k >= 1; k--) {
    const fit = trySeats(k, w, h, tagH);
    if (fit) return { ...fit, shown: k };
  }
  const cw = 20;
  const seatH = cw * 1.4 + 6 + tagH;
  const rx = Math.max(30, w / 2 - 20);
  const ry = Math.max(30, h / 2 - seatH / 2 - 4);
  return { cw, tagW: 80, compact: true, rx, ry, seatW: tagH + 6, seatH, pts: ellipse(rx, ry, 1), shown: 1 };
}

/* ---------- Render ---------- */

const seatEls = new Map();
let overflowEl = null;

function render() {
  // Your hand or the way back to it, even before the room's state arrives.
  if (me.observer && handEl.contains(document.activeElement)) $('sit').focus();
  handEl.hidden = me.observer;
  $('watching').hidden = !me.observer;
  if (!state) return;
  const s = state;
  // Watchers sit out, unless they played a card before switching and the cards are up.
  const players = s.people.filter((p) => !p.observer || (s.revealed && p.v));
  const watchers = s.people.filter((p) => !players.includes(p));
  const mine = myself();
  const myVote = mine?.v ?? null;
  const st = s.revealed ? summarize(players.filter((p) => p.v).map((p) => ({ v: p.v, name: p.name, id: p.id }))) : null;

  // Seats: you at the bottom, everyone else clockwise in name order.
  const ordered = [...players].sort((a, b) => (a.id === s.you ? -1 : b.id === s.you ? 1 : 0));
  const table = $('table');
  const sample = seatEls.values().next().value?.querySelector('.who');
  const tagH = sample?.offsetHeight || 26;
  const fit = fitSeats(ordered.length, table.clientWidth, table.clientHeight, tagH);
  const overflow = fit.shown < ordered.length;
  const shown = overflow ? ordered.slice(0, Math.max(0, fit.shown - 1)) : ordered;
  table.style.setProperty('--cw', `${fit.cw}px`);
  table.style.setProperty('--tagw', `${fit.tagW}px`);
  table.style.setProperty('--fx', `${Math.max(60, fit.rx * 0.87)}px`);
  table.style.setProperty('--fy', `${Math.max(60, fit.ry * 0.82)}px`);
  table.style.setProperty('--clear', `${Math.max(56, Math.min(fit.rx * 0.8, fit.rx - fit.seatW / 2 - 6))}px`);
  table.classList.toggle('compact', fit.compact);

  const seen = new Set();
  shown.forEach((p, i) => {
    let el = seatEls.get(p.id);
    if (!el) {
      el = document.createElement('div');
      el.className = 'seat';
      el.setAttribute('role', 'listitem');
      el.innerHTML = '<div class="pc empty" aria-hidden="true"><div class="pc-in"><div class="face back"></div><div class="face front"></div></div></div><div class="who" aria-hidden="true"><span class="av"></span><span class="nm"></span>' + MOON + '</div>';
      // With initials only, a tap shows the full name.
      el.addEventListener('click', () => { if (table.classList.contains('compact')) toast(el.title); });
      $('seats').appendChild(el);
      seatEls.set(p.id, el);
    }
    seen.add(p.id);
    const [x, y] = fit.pts[i];
    el.style.left = `calc(50% + ${x}px)`;
    el.style.top = `calc(50% + ${y}px)`;
    const isMe = p.id === s.you;
    el.classList.toggle('me', isMe);
    el.classList.toggle('away', !!p.away);
    el.querySelector('.av').textContent = initials(p.name);
    el.querySelector('.nm').textContent = isMe ? `${p.name} (you)` : p.name;
    el.title = p.name;
    const out = !!(st?.split && (p.id === st.lo.id || p.id === st.hi.id));
    el.setAttribute('aria-label', `${p.name}${isMe ? ' (you)' : ''}: ${seatState(p, out)}`);
    const pc = el.querySelector('.pc');
    pc.style.setProperty('--i', String(i));
    const front = pc.querySelector('.front');
    const fv = s.revealed ? (p.v ?? '') : '';
    if (front.dataset.v !== fv) {
      front.dataset.v = fv;
      front.innerHTML = face(fv || null);
    }
    pc.classList.toggle('empty', !p.voted);
    pc.classList.toggle('thinking', !p.voted && !s.revealed);
    pc.classList.toggle('up', !!(s.revealed && p.v));
    pc.classList.toggle('out', out);
  });
  for (const [k, el] of seatEls) {
    if (!seen.has(k)) { el.remove(); seatEls.delete(k); }
  }

  // More players than fit: a chip in the last seat says how many; the side panel lists everyone.
  if (overflow) {
    if (!overflowEl) {
      overflowEl = document.createElement('div');
      overflowEl.className = 'seat overflow';
      overflowEl.setAttribute('role', 'listitem');
      overflowEl.addEventListener('click', () => toast(overflowEl.title));
      $('seats').appendChild(overflowEl);
    }
    const [x, y] = fit.pts[Math.max(0, fit.shown - 1)];
    const rest = ordered.slice(shown.length);
    overflowEl.style.left = `calc(50% + ${x}px)`;
    overflowEl.style.top = `calc(50% + ${y}px)`;
    overflowEl.textContent = `+${rest.length}`;
    overflowEl.title = rest.map((p) => p.name).join(', ');
    overflowEl.setAttribute('aria-label', `${rest.length} more: ${rest.map((p) => `${p.name} ${seatState(p, false)}`).join(', ')}`);
  } else if (overflowEl) {
    overflowEl.remove();
    overflowEl = null;
  }

  // Center of the table
  $('round').textContent = `Round ${s.round}`;
  syncLabel();
  $('felt').classList.toggle('agree', !!st?.consensus);
  const seated = players.filter((p) => !p.observer);
  $('status').textContent = statusText(st, seated, watchers);
  $('go').innerHTML = s.revealed ? 'Next round<span class="kbd" aria-hidden="true">N</span>' : 'Reveal cards<span class="kbd" aria-hidden="true">R</span>';
  if (s.revealed === $('revote').hidden) {
    // Don't strand keyboard focus on a button that is about to disappear.
    if (document.activeElement === $('revote')) $('go').focus();
    $('revote').hidden = !s.revealed;
  }

  // Hand: cards stay focusable after the reveal so keyboard focus isn't thrown away.
  for (const b of handEl.querySelectorAll('.hc')) {
    b.setAttribute('aria-pressed', String(b.dataset.v === myVote));
    b.setAttribute('aria-disabled', String(s.revealed));
  }

  $('auto').checked = s.autoReveal;
  renderSide(players, watchers, st);
}

function seatState(p, out) {
  const away = p.away ? ', may be away' : '';
  if (state.revealed) return (p.v ? said(p.v) + (out ? ', outlier' : '') : 'no vote') + away;
  return (p.voted ? 'voted' : 'thinking') + away;
}

/** "away 2m": how long since this seat's connection was last heard from. */
function awayFor(p) {
  const mins = Math.max(1, Math.floor((Date.now() + offset - p.away) / 60000));
  return `away ${mins}m`;
}

function statusText(st, seated, watchers) {
  const s = state;
  if (s.revealed) {
    if (!st.count) return 'No numbers played';
    if (st.consensus) return `Consensus on ${st.mode}`;
    if (st.count === 1) return `One vote: ${st.mode}`;
    if (st.unanimous) return `Every number was ${st.mode}`;
    return `Spread ${st.lo.v} to ${st.hi.v}`;
  }
  if (!seated.length) return 'Nobody is seated yet';
  if (seated.length === 1 && !watchers.length) return 'Copy the invite to fill the table';
  const count = `${seated.filter((p) => p.voted).length} of ${seated.length} voted`;
  // Only the quiet seats still holding up the round are worth naming.
  const away = seated.filter((p) => p.away && !p.voted).map((p) => p.name);
  if (!away.length) return count;
  if (away.length > 2) return `${count} · ${away.length} people may be away`;
  return `${count} · ${away.join(' and ')} may be away`;
}

/** Screen readers hear the reveal, a revote and each new round, not every vote. */
function announce(prev, s) {
  let msg = '';
  if (prev && !prev.revealed && s.revealed) {
    const cards = s.people.filter((p) => p.v);
    const st = summarize(cards.map((p) => ({ v: p.v, name: p.name })));
    msg = `Cards revealed. ${cards.map((p) => `${p.name} ${said(p.v)}`).join(', ')}.`;
    if (st.count) msg += ` Average ${fmt(st.avg)}, ${st.mode ? `most common ${st.mode}` : 'no card repeated'}.`;
    if (st.split) msg += ` ${st.lo.name} and ${st.hi.name} see this differently; hear from them first.`;
  } else if (prev && prev.round !== s.round) {
    msg = `Round ${s.round}. Cards are face down.`;
  } else if (prev && prev.revealed && !s.revealed) {
    msg = 'Cards back in hands. Vote again.';
  }
  if (msg) $('announce').textContent = msg;
}

function renderSide(players, watchers, st) {
  const s = state;
  const side = $('side');
  const active = document.activeElement;
  const focusedBtn = active?.closest?.('#side [data-act]');
  const focused = focusedBtn?.dataset.act;
  const focusedLog = active?.id === 'loghead';
  // An open relabel field survives the rebuild with its text, caret and focus.
  const ed = $('logedit');
  if (ed && composing) return; // rebuilding mid-composition would drop the IME's text
  const edSel = ed && active === ed ? [ed.selectionStart, ed.selectionEnd, ed.selectionDirection] : null;
  if (ed && logEdit) logEdit.value = ed.value;
  let h = '';
  if (!s.revealed) {
    const seated = players.filter((p) => !p.observer);
    h += '<section><h3>Votes</h3>';
    if (seated.length) {
      h += '<ul class="plist">';
      for (const p of seated) {
        h += `<li><span class="nm">${esc(p.name)}${p.id === s.you ? ' (you)' : ''}</span><span class="chk ${p.voted ? 'y">voted' : p.away ? `w">${awayFor(p)}` : 'n">thinking'}</span></li>`;
      }
      h += '</ul><p class="note" style="margin-top:8px">Cards stay face down until someone reveals.</p>';
    } else {
      h += '<p class="note">Nobody is seated yet.</p>';
    }
    h += '</section>';
  } else if (!st.count) {
    h += '<section><h3>Results</h3><p class="prompt">Nobody played a number. Start the next round or vote again.</p></section>';
  } else {
    h += '<section><h3>Results</h3><div class="stats">'
      + `<div class="stat"><div class="l">Average</div><div class="v">${fmt(st.avg)}</div></div>`
      + `<div class="stat"><div class="l">Median</div><div class="v">${fmt(st.med)}</div></div>`
      + `<div class="stat"><div class="l">Agreement</div><div class="v">${Math.round(st.agree * 100)}%</div></div>`
      + `<div class="stat"><div class="l">Most common</div><div class="v">${st.mode ? esc(st.mode) : '<span class="none">none</span>'}</div></div></div></section>`;
    const groups = new Map();
    for (const p of players) if (p.v) (groups.get(p.v) || groups.set(p.v, []).get(p.v)).push(p.name);
    const order = DECK.filter((v) => groups.has(v));
    const max = Math.max(...order.map((v) => groups.get(v).length));
    h += '<div class="hist">';
    for (const v of order) {
      const names = groups.get(v);
      h += `<div class="hrow${v === st.mode ? ' top' : ''}"><span class="val">${face(v)}</span><span class="barw"><span class="fill" style="width:${Math.max(20, (names.length / max) * 100)}%"></span><span class="names">${esc(names.join(', '))}</span></span></div>`;
    }
    h += '</div>';
    const passed = st.abstained === 1 ? '1 person passed' : `${st.abstained} people passed`;
    if (st.consensus) h += `<p class="prompt ok">Everyone played ${esc(st.mode)}. Record it and move on.</p>`;
    else if (st.split) h += `<p class="prompt"><b>${esc(st.lo.name)}</b> (${esc(st.lo.v)}) and <b>${esc(st.hi.name)}</b> (${esc(st.hi.v)}) see this differently. Hear from them first, then vote again.</p>`;
    else if (st.unanimous) h += `<p class="prompt ok">Every number was ${esc(st.mode)}, and ${passed}. Check they're happy, then move on.</p>`;
    else if (st.count > 1 && !st.mode) h += `<p class="prompt ok">No card repeated. The median is ${fmt(st.med)}, so the log will record ${esc(st.suggest)}.</p>`;
    else if (st.count > 1) h += `<p class="prompt ok">Close enough. Suggest ${esc(st.mode)} and confirm.</p>`;
  }
  if (watchers.length) {
    h += `<p class="note">Watching: ${watchers.map((w) => esc(w.name)).join(', ')}</p>`;
  }
  if (s.note) h += `<p class="note activity">${esc(s.note.text)} · ${ago(s.note.at)}${s.canUndo ? ' <button type="button" class="linkish" data-act="undo">Undo</button>' : ''}</p>`;
  h += logHtml();
  h += `<div class="keys"><span>${KEYS.map((k) => `<span class="kbd">${k}</span>`).join(' ')} vote</span><span><span class="kbd">R</span> reveal</span><span><span class="kbd">N</span> next</span></div>`;
  rebuilding = true;
  side.innerHTML = h;
  rebuilding = false;
  // Rebuilding the panel must not throw away keyboard focus.
  const ed2 = $('logedit');
  if (logEdit && !ed2) logEdit = null; // the round left the log
  if (ed2 && edSel) {
    ed2.focus();
    ed2.setSelectionRange(...edSel);
    return;
  }
  const again = focused && side.querySelector(focused === 'relabel' ? `[data-key="${focusedBtn.dataset.key}"]` : `[data-act="${focused}"]`);
  if (again) again.focus();
  else if (focused || focusedLog || edSel) $('loghead')?.focus();
}

function ago(ts) {
  const mins = Math.round((Date.now() + offset - ts) / 60000);
  return mins < 1 ? 'just now' : mins === 1 ? '1 minute ago' : `${mins} minutes ago`;
}

const dayFmt = new Intl.DateTimeFormat(undefined, { weekday: 'short', month: 'short', day: 'numeric' });
function dayName(ts) {
  const d = new Date(ts);
  if (d.toDateString() === new Date().toDateString()) return 'Today';
  return dayFmt.format(d);
}

let clearArmed = false;
const PEN = '<svg class="pen" viewBox="0 0 16 16" aria-hidden="true"><path d="M11.5 2.5l2 2L6 12l-2.6.6L4 10z" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linejoin="round"/></svg>';
/** How long a changed label glows in the log, matching the CSS animation. */
const FLASH_MS = 1600;

function logHtml() {
  const log = state.log;
  const head = '<h3 id="loghead" tabindex="-1">Round log';
  if (!log.length) return `<section class="log">${head}</h3><p class="note">Each finished round lands here with its most common vote.</p></section>`;
  let h = `<section class="log">${head}<span class="acts"><button type="button" data-act="copy">Copy</button><button type="button" data-act="clear"${clearArmed ? ' class="danger"' : ''}>${clearArmed ? 'Clear for everyone?' : 'Clear'}</button></span></h3>`;
  let lastDay = null;
  for (const l of [...log].reverse()) {
    const day = dayName(l.at);
    if (day !== lastDay) { h += `<div class="day">${esc(day)}</div>`; lastDay = day; }
    const key = logKey(l);
    const label = shownLabel(l);
    const editing = logEdit?.key === key;
    // A rebuild restarts the glow, so start it as far along as it already got.
    const age = Date.now() - (flashAt.get(key) ?? 0);
    const flash = !editing && age < FLASH_MS ? ` flash" style="animation-delay:-${age}ms` : '';
    let slot;
    if (editing) {
      slot = `<input id="logedit" class="lbe" type="text" maxlength="80" autocomplete="off" value="${esc(logEdit.value)}" placeholder="Ticket key or a few words" aria-label="Label for round ${l.n}" aria-describedby="loghint">`;
    } else {
      const name = label ? `Round ${l.n} label: ${label}. Edit` : `Add a label to round ${l.n}`;
      slot = `<button type="button" class="lb${label ? '' : ' empty'}" data-act="relabel" data-key="${key}" aria-label="${esc(name)}"><span class="t">${label ? esc(label) : 'Add label'}</span>${PEN}</button>`;
    }
    h += `<div class="lg${l.split ? ' split' : ''}${editing ? ' editing' : ''}${flash}"${l.split ? ' title="The vote was split"' : ''}><span class="n">Round ${l.n}</span>${slot}<span class="est">${face(l.est)}</span>${l.split ? '<span class="sr"> (split vote)</span>' : ''}`;
    if (editing) h += `<span class="hint" id="loghint"><span class="kbd">Enter</span> save · <span class="kbd">Esc</span> cancel${nextBlank(key) ? ' · <span class="kbd">Tab</span> next blank' : ''}</span>`;
    h += '</div>';
  }
  return `${h}</section>`;
}

/* ---------- Relabeling a logged round ---------- */

/** The log row being relabeled and the text typed so far, or null. */
let logEdit = null;
/** Labels you saved that the server hasn't echoed yet, by row, so the row doesn't flicker back. */
const sentLabels = new Map();
/** When each row's label last changed, so the change glows once for everyone. */
const flashAt = new Map();
let rebuilding = false;
let composing = false;

/** Round numbers repeat across sessions, so the time a round was logged tells rows apart. */
const logKey = (l) => `${l.n}:${l.at}`;
const shownLabel = (l) => sentLabels.get(logKey(l)) ?? l.label;

/** The next older round without a label, for Tab. */
function nextBlank(key) {
  const log = state.log;
  const i = log.findIndex((l) => logKey(l) === key);
  for (let j = i - 1; j >= 0; j--) if (!shownLabel(log[j])) return logKey(log[j]);
  return null;
}

/** Glow the rows whose label someone else changed, and drop the echoes of your own. */
function seeRelabels(prev, s) {
  const now = Date.now();
  for (const [k, at] of flashAt) if (now - at > FLASH_MS) flashAt.delete(k);
  const before = new Map((prev?.log ?? []).map((l) => [logKey(l), l.label]));
  for (const l of s.log) {
    const key = logKey(l);
    if (sentLabels.has(key) && sentLabels.get(key) === l.label) sentLabels.delete(key);
    else if (before.has(key) && before.get(key) !== l.label && !sentLabels.has(key)) flashAt.set(key, now);
  }
}

function startRelabel(key) {
  const l = state?.log.find((x) => logKey(x) === key);
  if (!l) return;
  logEdit = { key, value: shownLabel(l) };
  render();
  const ed = $('logedit');
  ed?.focus();
  ed?.select();
}

/** Close the open field, saving it unless cancelled, then optionally open another row. */
function finishRelabel(save, then = null) {
  if (!logEdit) return;
  const { key } = logEdit;
  const ed = $('logedit');
  const text = cleanText(ed ? ed.value : logEdit.value).slice(0, 80);
  logEdit = null;
  const l = state?.log.find((x) => logKey(x) === key);
  if (save && l && text !== shownLabel(l)) {
    sentLabels.set(key, text);
    setTimeout(() => { if (sentLabels.get(key) === text) { sentLabels.delete(key); render(); } }, 5000);
    flashAt.set(key, Date.now());
    send({ t: 'relabel', n: l.n, at: l.at, text });
  }
  if (then) startRelabel(then);
  else render();
}

const sideEl = $('side');
// Clicking a button in the panel mustn't blur the field first: the rebuild would swallow the click.
sideEl.addEventListener('mousedown', (e) => { if (logEdit && e.target.closest('button')) e.preventDefault(); });
sideEl.addEventListener('focusout', (e) => { if (e.target.id === 'logedit' && !rebuilding) finishRelabel(true); });
sideEl.addEventListener('compositionstart', () => { composing = true; });
sideEl.addEventListener('compositionend', () => { composing = false; render(); });
sideEl.addEventListener('keydown', (e) => {
  if (e.target.id !== 'logedit' || !logEdit || e.isComposing) return;
  const { key } = logEdit;
  const back = () => sideEl.querySelector(`[data-key="${key}"]`)?.focus();
  if (e.key === 'Enter') { e.preventDefault(); finishRelabel(true); back(); }
  else if (e.key === 'Escape') { e.preventDefault(); finishRelabel(false); back(); }
  else if (e.key === 'Tab' && !e.shiftKey) {
    const next = nextBlank(key);
    if (next) { e.preventDefault(); finishRelabel(true, next); }
  }
});

/* ---------- Label ---------- */

let labelT = null;
let labelDirty = false;
let labelSent = null;
let labelRound = null;
const labelEl = $('label');

/**
 * Show the shared label, except while you are editing it: your text wins until
 * the server echoes it back. A new round always replaces it.
 */
function syncLabel() {
  const newRound = labelRound !== state.round;
  if (newRound) {
    clearTimeout(labelT);
    labelDirty = false;
    labelSent = null;
    labelRound = state.round;
  }
  if (labelSent !== null && state.label === labelSent) labelSent = null;
  const editing = labelDirty || labelSent !== null || document.activeElement === labelEl;
  if ((newRound || !editing) && labelEl.value !== state.label) labelEl.value = state.label;
  labelEl.title = state.label;
}

function sendLabel() {
  clearTimeout(labelT);
  labelDirty = false;
  labelSent = cleanText(labelEl.value).slice(0, 80);
  send({ t: 'label', text: labelEl.value });
}

/** Same cleaning as the server, so the echo can be matched to what was sent. */
function cleanText(v) {
  return v.replace(/[\p{Cc}\p{Cf}\p{Zl}\p{Zp}ᅟᅠㅤﾠ⠀͏]/gu, '').replace(/\s+/g, ' ').trim();
}

labelEl.addEventListener('input', () => {
  labelDirty = true;
  clearTimeout(labelT);
  labelT = setTimeout(sendLabel, 350);
});
labelEl.addEventListener('keydown', (e) => { if (e.key === 'Enter' || e.key === 'Escape') labelEl.blur(); });
labelEl.addEventListener('blur', () => {
  if (labelDirty) sendLabel();
  else if (state && labelSent === null && labelEl.value !== state.label) labelEl.value = state.label;
});

/* ---------- Actions ---------- */

function reveal() { if (state && !state.revealed) send({ t: 'reveal' }); }
function next() { if (state?.revealed) send({ t: 'next' }); }

$('go').addEventListener('click', () => (state?.revealed ? next() : reveal()));
$('revote').addEventListener('click', () => { $('go').focus(); send({ t: 'revote' }); });
$('auto').addEventListener('change', (e) => send({ t: 'auto', on: e.target.checked }));

$('side').addEventListener('click', (e) => {
  const b = e.target.closest('button[data-act]');
  if (!b || !state) return;
  const act = b.dataset.act;
  if (act === 'relabel') {
    if (logEdit) finishRelabel(true, b.dataset.key);
    else startRelabel(b.dataset.key);
    return;
  }
  if (logEdit) {
    finishRelabel(true);
    sideEl.querySelector(`[data-act="${act}"]`)?.focus();
  }
  if (act === 'copy') {
    // Copy the most recent day's rounds, oldest first.
    const last = state.log[state.log.length - 1];
    const day = new Date(last.at).toDateString();
    const lines = state.log.filter((l) => new Date(l.at).toDateString() === day)
      .map((l) => [l, shownLabel(l)])
      .map(([l, label]) => `Round ${l.n}: ${l.est === 'cup' ? 'coffee' : l.est}${label ? ` (${label})` : ''}`);
    copy(lines.join('\n'), 'Round log copied');
  } else if (act === 'clear') {
    if (clearArmed) {
      clearArmed = false;
      $('loghead')?.focus();
      send({ t: 'clearlog' });
    } else {
      clearArmed = true;
      render();
      setTimeout(() => { if (clearArmed) { clearArmed = false; render(); } }, 4000);
    }
  } else if (act === 'undo') {
    $('loghead')?.focus();
    send({ t: 'undoclear' });
  }
});

$('invite').addEventListener('click', () => copy(link, 'Invite link copied'));

async function copy(text, done) {
  try {
    await navigator.clipboard.writeText(text);
    toast(done);
  } catch {
    toast('Copy was blocked. Select the address bar instead.');
  }
}

function toast(msg) {
  if (!msg) return;
  const t = $('toast');
  t.textContent = msg;
  t.classList.add('show');
  clearTimeout(toast.t);
  toast.t = setTimeout(() => t.classList.remove('show'), 2000);
}

/** Shortcuts are off only while typing text, not after clicking a checkbox or button. */
function typing(el) {
  if (!el) return false;
  if (el.isContentEditable || el.tagName === 'TEXTAREA' || el.tagName === 'SELECT') return true;
  return el.tagName === 'INPUT' && !['checkbox', 'radio', 'button', 'submit', 'reset'].includes(el.type);
}

document.addEventListener('keydown', (e) => {
  if (e.metaKey || e.ctrlKey || e.altKey || e.repeat) return;
  if (typing(e.target) || $('join').open) return;
  const k = e.key.toLowerCase();
  if (k === 'r') reveal();
  else if (k === 'n') next();
  else if (KEYS.includes(e.key)) vote(e.key);
});

/* ---------- Timer ---------- */

setInterval(() => {
  if (!state) return;
  const end = state.revealedAt ?? Date.now() + offset;
  const secs = Math.max(0, Math.floor((end - state.startedAt) / 1000));
  $('clock').textContent = `${Math.floor(secs / 60)}:${String(secs % 60).padStart(2, '0')}`;
}, 500);

/* ---------- Joining ---------- */

/** Your name chip in the bar. It stays hidden until you have joined. */
function updateYou() {
  $('you').hidden = !me.name;
  $('youav').textContent = initials(me.name);
  $('youtxt').textContent = me.name;
  $('youname').setAttribute('aria-label', `${me.name}. Change your name`);
}

/** Same rule as the server: a name needs at least one visible letter, digit or symbol. */
function cleanName(v) {
  const name = cleanText(v).replace(/\(\s*you\s*\)/giu, '').replace(/\s+/g, ' ').trim().slice(0, 24);
  return /[\p{L}\p{N}\p{S}]/u.test(name) ? name : '';
}

/** Takes effect at once on the server, so every tab and seat follows. */
function setObserver(observer) {
  me.observer = observer;
  store.set(OBS_KEY, observer ? '1' : '0');
  hello();
  render();
}

/* Rename in place: click the chip, Enter or clicking away saves, Escape cancels. */
const youEl = $('you');
const editEl = $('youedit');

function startEdit() {
  if (youEl.classList.contains('editing')) return;
  youEl.classList.add('editing');
  $('youname').hidden = true;
  editEl.hidden = false;
  editEl.value = me.name;
  editEl.focus();
  editEl.select();
}

function endEdit(save) {
  if (!youEl.classList.contains('editing')) return;
  youEl.classList.remove('editing');
  const hadFocus = document.activeElement === editEl;
  const name = cleanName(editEl.value);
  editEl.hidden = true;
  $('youname').hidden = false;
  if (hadFocus) $('youname').focus();
  // A blank or symbol-free name keeps the old one.
  if (!save || !name || name === me.name) return;
  me.name = name;
  store.set('cd-name', name);
  updateYou();
  hello();
}

youEl.addEventListener('click', (e) => { if (e.target !== editEl) startEdit(); });
editEl.addEventListener('keydown', (e) => {
  if (e.key === 'Enter') { e.preventDefault(); endEdit(true); }
  else if (e.key === 'Escape') { e.preventDefault(); endEdit(false); }
});
editEl.addEventListener('blur', () => endEdit(true));

$('watch').addEventListener('click', () => {
  setObserver(true);
  $('sit').focus();
});
$('sit').addEventListener('click', () => {
  setObserver(false);
  handEl.querySelector('.hc')?.focus();
});

/* ---------- Joining (once per browser: the name is shared by every room) ---------- */

const COLORS = ['Amber', 'Cobalt', 'Copper', 'Coral', 'Indigo', 'Ivory', 'Jade', 'Ochre', 'Olive', 'Plum', 'Russet', 'Saffron', 'Scarlet', 'Silver', 'Slate', 'Teal'];
const ANIMALS = ['Badger', 'Bison', 'Crane', 'Falcon', 'Fox', 'Gecko', 'Hare', 'Heron', 'Ibex', 'Lynx', 'Marten', 'Newt', 'Otter', 'Owl', 'Puffin', 'Seal', 'Wren', 'Yak'];
const pick = (list) => list[Math.floor(Math.random() * list.length)];
let suggested = '';

function openJoin() {
  suggested = `${pick(COLORS)} ${pick(ANIMALS)}`;
  $('joinname').value = '';
  $('joinname').placeholder = suggested;
  hint(`Leave it blank to go by ${suggested}. You can change it any time.`);
  $('join').showModal();
  $('joinname').focus();
}

function hint(text, bad = false) {
  $('joinhint').textContent = text;
  $('joinhint').classList.toggle('bad', bad);
}

/** Join with the typed name, or the suggested one when the field is blank. */
function join(observer) {
  const typed = $('joinname').value;
  const name = cleanName(typed) || (typed.trim() ? '' : suggested);
  if (!name) {
    hint('Use at least one letter or number, or leave it blank.', true);
    $('joinname').focus();
    return false;
  }
  me.name = name;
  store.set('cd-name', name);
  updateYou();
  me.observer = observer;
  store.set(OBS_KEY, observer ? '1' : '0');
  connect();
  render();
  return true;
}

$('joinform').addEventListener('submit', (e) => { if (!join(false)) e.preventDefault(); });
$('joinwatch').addEventListener('click', () => { if (join(true)) $('join').close(); });
$('join').addEventListener('cancel', (e) => e.preventDefault());
$('join').addEventListener('close', () => (me.observer ? $('sit') : handEl.querySelector('.hc'))?.focus());

new ResizeObserver(() => render()).observe($('table'));

updateYou();
if (me.name) connect();
else openJoin();

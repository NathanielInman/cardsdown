import { DECK, summarize, fmt } from '/logic.js';

const $ = (id) => document.getElementById(id);
const store = {
  get(k) { try { return localStorage.getItem(k); } catch { return null; } },
  set(k, v) { try { localStorage.setItem(k, v); } catch { /* storage blocked */ } },
};
const esc = (s) => String(s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);
const CUP = '<svg viewBox="0 0 24 24" role="img" aria-label="coffee"><path d="M4 9h12v5a5 5 0 0 1-5 5H9a5 5 0 0 1-5-5V9Z" fill="none" stroke="currentColor" stroke-width="2"/><path d="M16 10.5h1.5a2.5 2.5 0 0 1 0 5H16" fill="none" stroke="currentColor" stroke-width="2"/><path d="M8 3.5c-.8 1 .8 2-.1 3M12 3.5c-.8 1 .8 2-.1 3" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round"/></svg>';
const face = (v) => (v === 'cup' ? CUP : v == null ? '' : esc(v));
const initials = (name) => name.trim().split(/\s+/).slice(0, 2).map((w) => w[0]).join('').toUpperCase() || '?';

const slug = decodeURIComponent(location.pathname.split('/')[2] || '');
const link = `${location.origin}/r/${slug}`;

// One id per browser, so every tab and every reconnect keeps the same seat.
const cid = (() => {
  let v = store.get('cd-cid');
  if (!v || !/^[A-Za-z0-9-]{8,64}$/.test(v)) {
    v = crypto.randomUUID();
    store.set('cd-cid', v);
  }
  return v;
})();
const me = { name: (store.get('cd-name') || '').slice(0, 24), observer: store.get('cd-observer') === '1' };

// Remember this room for the landing page.
(() => {
  let list = [];
  try { list = JSON.parse(store.get('cd-recent') || '[]'); } catch { /* ignore */ }
  if (!Array.isArray(list)) list = [];
  list = [slug, ...list.filter((s) => typeof s === 'string' && s !== slug)].slice(0, 6);
  store.set('cd-recent', JSON.stringify(list));
})();

$('rname').textContent = slug;
$('joinroom').textContent = `Room ${slug}`;
document.title = `${slug} · Cards Down`;

let state = null;
let ws = null;
let offset = 0;
let retry = 0;
let pingT = null;
let reconnectT = null;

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
    setConn(true);
    hello();
    pingT = setInterval(() => { if (sock.readyState === 1) sock.send('ping'); }, 25000);
  };
  sock.onmessage = (e) => {
    if (e.data === 'pong') return;
    let m;
    try { m = JSON.parse(e.data); } catch { return; }
    if (m.t === 'state') {
      offset = m.now - Date.now();
      state = m;
      render();
    }
  };
  sock.onclose = () => {
    if (ws !== sock) return;
    clearInterval(pingT);
    setConn(false);
    reconnectT = setTimeout(connect, Math.min(10000, 400 * 2 ** retry++));
  };
}

function send(obj) {
  if (ws && ws.readyState === 1) ws.send(JSON.stringify(obj));
}

function hello() {
  if (me.name) send({ t: 'hello', cid, name: me.name, observer: me.observer });
}

function setConn(live) {
  $('conn').classList.toggle('live', live);
  $('connmsg').textContent = live ? '' : 'Reconnecting';
}

// Laptops wake from sleep with a dead socket: reconnect right away.
document.addEventListener('visibilitychange', () => {
  if (!document.hidden && me.name && (!ws || ws.readyState > 1)) connect();
});
window.addEventListener('online', () => { if (me.name && (!ws || ws.readyState > 1)) connect(); });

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
  b.innerHTML = `<span class="ix tl">${esc(ix)}</span>${face(v)}<span class="ix br">${esc(ix)}</span>`;
  b.addEventListener('click', () => vote(v));
  handEl.appendChild(b);
}

function myself() {
  return state?.people.find((p) => p.cid === cid);
}

function vote(v) {
  if (!state || state.revealed || me.observer) return;
  const current = myself()?.v ?? null;
  send({ t: 'vote', v: current === v ? null : v });
}

/* ---------- Render ---------- */

const seatEls = new Map();

function render() {
  if (!state) return;
  const s = state;
  const players = s.people.filter((p) => !p.observer);
  const watchers = s.people.filter((p) => p.observer);
  const mine = myself();
  const myVote = mine?.v ?? null;
  const st = s.revealed ? summarize(players.filter((p) => p.v).map((p) => ({ v: p.v, name: p.name, cid: p.cid }))) : null;

  // Seats: you at the bottom, everyone else clockwise in name order.
  const ordered = [...players].sort((a, b) => (a.cid === cid ? -1 : b.cid === cid ? 1 : 0));
  const seen = new Set();
  const n = ordered.length;
  // Narrow tables pull the side seats in so name tags stay on screen.
  const w = $('table').clientWidth;
  const rx = w < 520 ? 36 : w < 800 ? 41 : 45;
  ordered.forEach((p, i) => {
    let el = seatEls.get(p.cid);
    if (!el) {
      el = document.createElement('div');
      el.className = 'seat';
      el.innerHTML = '<div class="pc empty"><div class="pc-in"><div class="face back"></div><div class="face front"></div></div></div><div class="who"><span class="av"></span><span class="nm"></span></div>';
      $('table').appendChild(el);
      seatEls.set(p.cid, el);
    }
    seen.add(p.cid);
    const a = ((90 + (i * 360) / Math.max(n, 1)) * Math.PI) / 180;
    el.style.left = `${50 + rx * Math.cos(a)}%`;
    el.style.top = `${50 + 41 * Math.sin(a)}%`;
    el.classList.toggle('me', p.cid === cid);
    el.querySelector('.av').textContent = initials(p.name);
    el.querySelector('.nm').textContent = p.cid === cid ? `${p.name} (you)` : p.name;
    el.title = p.name;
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
    pc.classList.toggle('out', !!(st?.split && (p.cid === st.lo.cid || p.cid === st.hi.cid)));
  });
  for (const [k, el] of seatEls) {
    if (!seen.has(k)) { el.remove(); seatEls.delete(k); }
  }

  // Center of the table
  $('round').textContent = `Round ${s.round}`;
  const label = $('label');
  if (document.activeElement !== label && label.value !== s.label) label.value = s.label;
  $('felt').classList.toggle('agree', !!st?.consensus);
  const voted = players.filter((p) => p.voted).length;
  let status;
  if (s.revealed) {
    status = !st.count ? 'No numbers played' : st.consensus ? `Consensus on ${st.mode}` : st.count === 1 ? `One vote: ${st.mode}` : `Spread ${st.lo.v} to ${st.hi.v}`;
  } else if (!players.length) {
    status = 'Nobody is seated yet';
  } else if (players.length === 1 && !watchers.length) {
    status = 'Copy the invite to fill the table';
  } else {
    status = `${voted} of ${players.length} voted`;
  }
  $('status').textContent = status;
  $('go').innerHTML = s.revealed ? 'Next round<span class="kbd">N</span>' : 'Reveal cards<span class="kbd">R</span>';
  $('revote').hidden = !s.revealed;

  // Hand
  for (const b of handEl.children) {
    b.setAttribute('aria-pressed', String(b.dataset.v === myVote));
    b.disabled = s.revealed;
  }
  handEl.hidden = me.observer;
  $('watching').hidden = !me.observer;

  $('auto').checked = s.autoReveal;
  renderSide(players, watchers, st);
}

function renderSide(players, watchers, st) {
  const s = state;
  let h = '';
  if (!s.revealed) {
    h += '<section><h3>Votes</h3>';
    if (players.length) {
      h += '<ul class="plist">';
      for (const p of players) {
        h += `<li><span class="nm">${esc(p.name)}${p.cid === cid ? ' (you)' : ''}</span><span class="chk ${p.voted ? 'y">voted' : 'n">thinking'}</span></li>`;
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
      + `<div class="stat"><div class="l">Most common</div><div class="v">${esc(st.mode)}</div></div></div></section>`;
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
    if (st.consensus) h += `<p class="prompt ok">Everyone played ${esc(st.mode)}. Record it and move on.</p>`;
    else if (st.split) h += `<p class="prompt"><b>${esc(st.lo.name)}</b> (${esc(st.lo.v)}) and <b>${esc(st.hi.name)}</b> (${esc(st.hi.v)}) see this differently. Hear from them first, then vote again.</p>`;
    else if (st.count > 1) h += `<p class="prompt ok">Close enough. Suggest ${esc(st.mode)} and confirm.</p>`;
  }
  if (watchers.length) {
    h += `<p class="note">Watching: ${watchers.map((w) => esc(w.name)).join(', ')}</p>`;
  }
  h += logHtml();
  h += '<div class="keys"><span><span class="kbd">0</span>&nbsp;to&nbsp;<span class="kbd">8</span> vote</span><span><span class="kbd">R</span> reveal</span><span><span class="kbd">N</span> next</span></div>';
  $('side').innerHTML = h;
}

const dayFmt = new Intl.DateTimeFormat(undefined, { weekday: 'short', month: 'short', day: 'numeric' });
function dayName(ts) {
  const d = new Date(ts);
  const today = new Date();
  if (d.toDateString() === today.toDateString()) return 'Today';
  return dayFmt.format(d);
}

let clearArmed = false;
function logHtml() {
  const log = state.log;
  if (!log.length) return '<section class="log"><h3>Round log</h3><p class="note">Each finished round lands here with its most common vote.</p></section>';
  let h = `<section class="log"><h3>Round log<span class="acts"><button type="button" data-act="copy">Copy</button><button type="button" data-act="clear"${clearArmed ? ' class="danger"' : ''}>${clearArmed ? 'Clear for everyone?' : 'Clear'}</button></span></h3>`;
  let lastDay = null;
  for (const l of [...log].reverse()) {
    const day = dayName(l.at);
    if (day !== lastDay) { h += `<div class="day">${esc(day)}</div>`; lastDay = day; }
    h += `<div class="lg${l.split ? ' split' : ''}" title="${l.split ? 'The vote was split' : ''}"><span class="n">Round ${l.n}</span><span class="lb">${esc(l.label)}</span><span class="est">${face(l.est)}</span></div>`;
  }
  return `${h}</section>`;
}

/* ---------- Actions ---------- */

function reveal() { if (state && !state.revealed) send({ t: 'reveal' }); }
function next() { if (state?.revealed) send({ t: 'next' }); }

$('go').addEventListener('click', () => (state?.revealed ? next() : reveal()));
$('revote').addEventListener('click', () => send({ t: 'revote' }));
$('auto').addEventListener('change', (e) => send({ t: 'auto', on: e.target.checked }));

let labelT = null;
$('label').addEventListener('input', (e) => {
  clearTimeout(labelT);
  labelT = setTimeout(() => send({ t: 'label', text: e.target.value }), 350);
});
$('label').addEventListener('keydown', (e) => { if (e.key === 'Enter' || e.key === 'Escape') e.target.blur(); });
$('label').addEventListener('blur', (e) => { clearTimeout(labelT); send({ t: 'label', text: e.target.value }); });

$('side').addEventListener('click', async (e) => {
  const b = e.target.closest('button[data-act]');
  if (!b || !state) return;
  if (b.dataset.act === 'copy') {
    // Copy the most recent day's rounds, oldest first.
    const last = state.log[state.log.length - 1];
    const day = new Date(last.at).toDateString();
    const lines = state.log.filter((l) => new Date(l.at).toDateString() === day)
      .map((l) => `Round ${l.n}: ${l.est === 'cup' ? 'coffee' : l.est}${l.label ? ` (${l.label})` : ''}`);
    copy(lines.join('\n'), 'Round log copied');
  } else if (b.dataset.act === 'clear') {
    if (clearArmed) {
      clearArmed = false;
      send({ t: 'clearlog' });
    } else {
      clearArmed = true;
      render();
      setTimeout(() => { if (clearArmed) { clearArmed = false; render(); } }, 4000);
    }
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
  const t = $('toast');
  t.textContent = msg;
  t.classList.add('show');
  clearTimeout(toast.t);
  toast.t = setTimeout(() => t.classList.remove('show'), 2000);
}

document.addEventListener('keydown', (e) => {
  if (e.metaKey || e.ctrlKey || e.altKey) return;
  const tag = e.target?.tagName;
  if (tag === 'INPUT' || tag === 'TEXTAREA' || $('join').open) return;
  const k = e.key.toLowerCase();
  if (k === 'r') reveal();
  else if (k === 'n') next();
  else if (['0', '1', '2', '3', '5', '8', '?'].includes(e.key)) vote(e.key);
});

/* ---------- Timer ---------- */

setInterval(() => {
  if (!state) return;
  const end = state.revealedAt ?? Date.now() + offset;
  const secs = Math.max(0, Math.floor((end - state.startedAt) / 1000));
  $('clock').textContent = `${Math.floor(secs / 60)}:${String(secs % 60).padStart(2, '0')}`;
}, 500);

/* ---------- Joining ---------- */

function updateYou() {
  $('youname').textContent = me.name || 'Join';
  $('youav').textContent = me.name ? initials(me.name) : '+';
  $('you').title = me.name ? 'Change your name or watch instead of voting' : 'Join the table';
}

function openJoin(first) {
  $('joinname').value = me.name;
  $('joinobs').checked = me.observer;
  $('joincancel').hidden = first;
  $('join').showModal();
  $('joinname').focus();
}

$('joinform').addEventListener('submit', (e) => {
  const name = $('joinname').value.replace(/\s+/g, ' ').trim().slice(0, 24);
  if (!name) { e.preventDefault(); return; }
  me.name = name;
  me.observer = $('joinobs').checked;
  store.set('cd-name', me.name);
  store.set('cd-observer', me.observer ? '1' : '0');
  updateYou();
  if (!ws || ws.readyState > 1) connect();
  else hello();
  render();
});
$('join').addEventListener('cancel', (e) => { if (!me.name) e.preventDefault(); });
$('joincancel').addEventListener('click', () => $('join').close());
$('you').addEventListener('click', () => openJoin(false));
$('sit').addEventListener('click', () => {
  me.observer = false;
  store.set('cd-observer', '0');
  hello();
  render();
});

new ResizeObserver(() => render()).observe($('table'));

updateYou();
if (me.name) connect();
else openJoin(true);

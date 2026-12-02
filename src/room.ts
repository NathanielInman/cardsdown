import { DurableObject } from 'cloudflare:workers';
import { DECK, summarize } from '../public/logic.js';

/** One open socket's identity, kept on the socket so it survives hibernation. */
interface Seat {
  cid: string;
  name: string;
  observer: boolean;
}

interface LogEntry {
  n: number;
  label: string;
  est: string;
  split: boolean;
  at: number;
}

interface RoomState {
  round: number;
  revealed: boolean;
  startedAt: number;
  revealedAt: number | null;
  label: string;
  autoReveal: boolean;
  votes: Record<string, string>;
  log: LogEntry[];
  lastActive: number;
}

/** Rooms nobody has touched for this long are deleted by the alarm. */
const IDLE_MS = 90 * 24 * 3600 * 1000;
/** A gap this long starts a new session: round numbers restart at 1. */
const SESSION_GAP_MS = 6 * 3600 * 1000;
const MAX_SOCKETS = 60;
const MAX_LOG = 300;
const CID = /^[A-Za-z0-9-]{8,64}$/;

function fresh(now: number): RoomState {
  return {
    round: 1,
    revealed: false,
    startedAt: now,
    revealedAt: null,
    label: '',
    autoReveal: false,
    votes: {},
    log: [],
    lastActive: now,
  };
}

/** Strip control characters and trim to a length. */
function clean(v: unknown, max: number): string {
  if (typeof v !== 'string') return '';
  return v.replace(/[\u0000-\u001f\u007f]/g, '').trim().slice(0, max);
}

export class Room extends DurableObject<Env> {
  private s!: RoomState;

  constructor(ctx: DurableObjectState, env: Env) {
    super(ctx, env);
    // Keep-alive pings are answered without waking a hibernating room.
    ctx.setWebSocketAutoResponse(new WebSocketRequestResponsePair('ping', 'pong'));
    ctx.blockConcurrencyWhile(async () => {
      this.s = (await ctx.storage.get<RoomState>('s')) ?? fresh(Date.now());
    });
  }

  async fetch(req: Request): Promise<Response> {
    if (req.headers.get('Upgrade') !== 'websocket') {
      return new Response('Expected a WebSocket upgrade', { status: 426 });
    }
    if (this.ctx.getWebSockets().length >= MAX_SOCKETS) {
      return new Response('This room is full', { status: 429 });
    }
    const pair = new WebSocketPair();
    this.ctx.acceptWebSocket(pair[1]);
    return new Response(null, { status: 101, webSocket: pair[0] });
  }

  async webSocketMessage(ws: WebSocket, raw: string | ArrayBuffer): Promise<void> {
    if (typeof raw !== 'string' || raw.length > 2000) return;
    let m: Record<string, unknown>;
    try {
      m = JSON.parse(raw);
    } catch {
      return;
    }
    if (!m || typeof m !== 'object') return;

    const now = Date.now();
    const s = this.s;
    if (now - s.lastActive > SESSION_GAP_MS) {
      // First activity after a long gap: start a fresh session, keep the log.
      Object.assign(s, { round: 1, revealed: false, startedAt: now, revealedAt: null, label: '', votes: {} });
    }
    s.lastActive = now;

    if (m.t === 'hello') {
      const cid = typeof m.cid === 'string' && CID.test(m.cid) ? m.cid : null;
      const name = clean(m.name, 24);
      if (!cid || !name) return;
      const seat: Seat = { cid, name, observer: m.observer === true };
      // Every tab of the same browser shares one seat.
      for (const w of this.ctx.getWebSockets()) {
        const a = w.deserializeAttachment() as Seat | null;
        if (w === ws || a?.cid === cid) w.serializeAttachment(seat);
      }
      if (seat.observer) delete s.votes[cid];
      this.maybeAutoReveal(now);
      await this.save();
      this.broadcast();
      return;
    }

    const seat = ws.deserializeAttachment() as Seat | null;
    if (!seat) return;

    switch (m.t) {
      case 'vote': {
        if (s.revealed || seat.observer) return;
        if (m.v === null) delete s.votes[seat.cid];
        else if (typeof m.v === 'string' && DECK.includes(m.v)) s.votes[seat.cid] = m.v;
        else return;
        this.maybeAutoReveal(now);
        break;
      }
      case 'reveal':
        if (s.revealed) return;
        this.reveal(now);
        break;
      case 'next': {
        if (!s.revealed) return;
        const votes = Object.values(s.votes);
        if (votes.length) {
          const sum = summarize(votes.map((v) => ({ v })));
          s.log.push({ n: s.round, label: s.label, est: sum.mode ?? '?', split: !!sum.split, at: now });
          if (s.log.length > MAX_LOG) s.log.splice(0, s.log.length - MAX_LOG);
        }
        Object.assign(s, { round: s.round + 1, revealed: false, startedAt: now, revealedAt: null, label: '', votes: {} });
        break;
      }
      case 'revote':
        Object.assign(s, { revealed: false, startedAt: now, revealedAt: null, votes: {} });
        break;
      case 'label':
        s.label = clean(m.text, 80);
        break;
      case 'auto':
        s.autoReveal = m.on === true;
        this.maybeAutoReveal(now);
        break;
      case 'clearlog':
        s.log = [];
        break;
      default:
        return;
    }
    await this.save();
    this.broadcast();
  }

  async webSocketClose(ws: WebSocket, code: number): Promise<void> {
    try {
      ws.close(code === 1005 || code === 1006 ? 1000 : code, 'bye');
    } catch {
      // already closed
    }
    this.broadcast(ws);
  }

  async webSocketError(ws: WebSocket): Promise<void> {
    this.broadcast(ws);
  }

  async alarm(): Promise<void> {
    if (this.ctx.getWebSockets().length > 0 || Date.now() - this.s.lastActive < IDLE_MS) {
      await this.ctx.storage.setAlarm(this.s.lastActive + IDLE_MS);
      return;
    }
    await this.ctx.storage.deleteAll();
    this.s = fresh(Date.now());
  }

  private reveal(now: number) {
    this.s.revealed = true;
    this.s.revealedAt = now;
  }

  /** With auto-reveal on, flip the cards once every seated player has voted. */
  private maybeAutoReveal(now: number) {
    if (!this.s.autoReveal || this.s.revealed) return;
    const players = this.seats().filter((p) => !p.observer);
    if (players.length && players.every((p) => this.s.votes[p.cid])) this.reveal(now);
  }

  private async save() {
    await this.ctx.storage.put('s', this.s);
    await this.ctx.storage.setAlarm(Date.now() + IDLE_MS);
  }

  private open(exclude?: WebSocket): WebSocket[] {
    return this.ctx.getWebSockets().filter((w) => w !== exclude && w.readyState === WebSocket.OPEN);
  }

  /** Unique seats from open sockets, sorted by name so the table order is stable. */
  private seats(exclude?: WebSocket): Seat[] {
    const by = new Map<string, Seat>();
    for (const w of this.open(exclude)) {
      const a = w.deserializeAttachment() as Seat | null;
      if (a) by.set(a.cid, a);
    }
    return [...by.values()].sort((a, b) => a.name.localeCompare(b.name) || a.cid.localeCompare(b.cid));
  }

  /** Send each socket its own view: other people's cards stay hidden until the reveal. */
  private broadcast(exclude?: WebSocket) {
    const s = this.s;
    const seats = this.seats(exclude);
    const now = Date.now();
    for (const w of this.open(exclude)) {
      const me = (w.deserializeAttachment() as Seat | null)?.cid;
      const view = {
        t: 'state',
        now,
        round: s.round,
        revealed: s.revealed,
        startedAt: s.startedAt,
        revealedAt: s.revealedAt,
        label: s.label,
        autoReveal: s.autoReveal,
        people: seats.map((p) => ({
          cid: p.cid,
          name: p.name,
          observer: p.observer,
          voted: !!s.votes[p.cid],
          v: s.revealed || p.cid === me ? (s.votes[p.cid] ?? null) : null,
        })),
        log: s.log.slice(-60),
      };
      try {
        w.send(JSON.stringify(view));
      } catch {
        // socket went away mid-broadcast
      }
    }
  }
}

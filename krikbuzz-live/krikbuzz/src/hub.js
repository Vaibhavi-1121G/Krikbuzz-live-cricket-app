// WebSocket fan-out. Ordering guarantee per client: replay (seq > since) -> buffered live -> live.
import { WebSocketServer } from 'ws';
import { MATCH_ID } from './cricket.js';
import { toBall } from './engine.js';

const RING = 600;                 // ~25 min of balls, so most reconnects never touch the DB
const MAX_BACKLOG = 2 * 1024 * 1024;
const PAGE = 500;

export async function createHub(server, db, bus) {
  const wss = new WebSocketServer({ server, path: '/ws', maxPayload: 1024 });
  const clients = new Set();
  const rows = await db.query('SELECT * FROM balls WHERE match_id=$1 ORDER BY seq DESC LIMIT $2', [MATCH_ID, RING]);
  const ring = rows.reverse().map(toBall);
  let lastSeq = ring.at(-1)?.seq || 0;
  let chain = Promise.resolve();  // serialises ball handling so order is preserved
  let chats = [];

  const range = async (after, limit) =>
    (await db.query('SELECT * FROM balls WHERE match_id=$1 AND seq>$2 ORDER BY seq LIMIT $3', [MATCH_ID, after, limit])).map(toBall);

  function send(c, text) {
    if (c.ws.readyState !== 1) return;
    // A slow consumer is cut loose; it reconnects with its last seq and catches up.
    if (c.ws.bufferedAmount > MAX_BACKLOG) return c.ws.terminate();
    c.ws.send(text);
  }
  function broadcast(msg) {
    const text = JSON.stringify(msg);  // serialise once, not per client
    for (const c of clients) {
      if (c.buffer) c.buffer.push({ seq: msg.type === 'ball' ? msg.seq : null, text });
      else send(c, text);
    }
  }
  function emitBall(b) {
    if (b.seq <= lastSeq) return;
    lastSeq = b.seq;
    ring.push(b);
    if (ring.length > RING) ring.shift();
    broadcast(b);
  }
  async function onBall(b) {
    // Redis pub/sub is at-most-once: if we skipped a seq, repair from the DB before moving on.
    while (lastSeq && b.seq > lastSeq + 1) {
      const missing = await range(lastSeq, PAGE);
      if (!missing.length) break;
      missing.forEach(emitBall);
    }
    emitBall(b);
  }

  await bus.subscribe((msg) => {
    if (msg.type === 'ball') chain = chain.then(() => onBall(msg)).catch((e) => console.error('hub', e.message));
    else if (msg.type === 'chat') chats.push(msg.message);
    else {
      if (msg.type === 'commentary') chain = chain.then(() => {
        const b = ring.find((x) => x.seq === msg.seq);
        if (b) Object.assign(b, { commentary: msg.commentary, commentarySource: 'ai' });
        broadcast(msg);
      });
      else broadcast(msg);
    }
  });

  // Chat is batched: one frame per 250ms per client instead of one per message.
  const chatTimer = setInterval(() => {
    if (!chats.length) return;
    broadcast({ type: 'chat', messages: chats.splice(0).slice(-50) });
  }, 250);
  const beat = setInterval(() => {
    for (const c of clients) {
      if (!c.alive) { c.ws.terminate(); continue; }
      c.alive = false; c.ws.ping();
    }
    bus.presence(clients.size);
  }, 10000);

  async function replay(c, since) {
    let cursor = since;
    for (;;) {
      const inRing = ring.length && cursor >= ring[0].seq - 1;
      const batch = inRing ? ring.filter((b) => b.seq > cursor) : await range(cursor, PAGE);
      if (c.ws.readyState !== 1) return;
      for (const b of batch) c.ws.send(JSON.stringify(b));
      if (batch.length) cursor = batch.at(-1).seq;
      if (inRing || batch.length < PAGE) break;
      // Backpressure for long replays.
      while (c.ws.bufferedAmount > MAX_BACKLOG / 2 && c.ws.readyState === 1) await new Promise((r) => setTimeout(r, 20));
    }
    // No await from here on, so nothing can slip between flushing and going live.
    const rest = c.buffer;
    c.buffer = null;
    for (const m of rest) if (m.seq === null || m.seq > cursor) { send(c, m.text); if (m.seq) cursor = m.seq; }
    send(c, JSON.stringify({ type: 'synced', seq: cursor }));
  }

  wss.on('connection', (ws, req) => {
    const url = new URL(req.url, 'http://x');
    if (url.searchParams.get('matchId') !== MATCH_ID) return ws.close(1008, 'unknown match');
    const raw = url.searchParams.get('since');
    let since = raw === null || raw === '' ? lastSeq : Math.max(0, Math.floor(Number(raw)) || 0);
    if (since > lastSeq + 100) since = lastSeq;   // client is from a wiped database: don't leave it frozen
    const c = { ws, buffer: [], alive: true };
    clients.add(c);
    bus.presence(clients.size);
    ws.on('pong', () => { c.alive = true; });
    ws.on('error', () => {});
    ws.on('close', () => clients.delete(c));
    replay(c, since).catch((e) => { console.error('replay', e.message); ws.terminate(); });
  });

  return {
    get size() { return clients.size; },
    recent: () => ring,
    close() { clearInterval(chatTimer); clearInterval(beat); for (const c of clients) c.ws.terminate(); wss.close(); },
  };
}

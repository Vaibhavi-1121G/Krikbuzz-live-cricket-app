import { createServer } from 'node:http';
import { readFile } from 'node:fs/promises';
import { extname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { config } from './config.js';
import { openDb } from './db.js';
import { openBus } from './bus.js';
import { createHub } from './hub.js';
import { initMatch, recordBall, toBall } from './engine.js';
import { MATCH_ID, TEAMS, BUCKETS, OVERS, OUTCOMES, randomOutcome, openOver, oversText, runRate } from './cricket.js';
import { hashPassword, checkPassword, sign, verify, seedAdmin } from './auth.js';
import { addAiCommentary } from './commentary.js';
import { isAbusive } from './moderation.js';
import { ask } from './ask.js';
import { inningsSummary } from './summary.js';
import { createPush, validEndpoint } from './push.js';

const PUBLIC = fileURLToPath(new URL('../public/', import.meta.url));
const TYPES = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript', '.css': 'text/css',
  '.svg': 'image/svg+xml', '.webmanifest': 'application/manifest+json' };
const FILES = new Set(['index.html', 'app.js', 'styles.css', 'sw.js', 'manifest.webmanifest', 'icon.svg']);

class HttpError extends Error { constructor(status, message) { super(message); this.status = status; } }
const fail = (status, message) => { throw new HttpError(status, message); };

function json(res, status, body) {
  res.writeHead(status, { 'content-type': 'application/json', 'cache-control': 'no-store' });
  res.end(JSON.stringify(body));
}
async function readBody(req) {
  let size = 0; const chunks = [];
  for await (const c of req) { size += c.length; if (size > 10000) fail(413, 'body too large'); chunks.push(c); }
  if (!size) return {};
  try {
    const v = JSON.parse(Buffer.concat(chunks));
    return v && typeof v === 'object' ? v : fail(400, 'JSON object expected');
  } catch { return fail(400, 'invalid JSON'); }
}

export async function start({ port = config.port } = {}) {
  const db = await openDb();
  const bus = await openBus();
  await initMatch(db);
  await seedAdmin(db);
  const push = await createPush(db);
  let hub, board = null, boardAt = 0;

  const publicUser = (u) => ({ id: u.id, email: u.email, name: u.name, role: u.role });

  async function currentUser(req) {
    const c = verify((req.headers.authorization || '').replace(/^Bearer /i, ''));
    if (!c) fail(401, 'sign in required');
    // Role is read from the database, never trusted from the client.
    const [u] = await db.query('SELECT id,email,name,role FROM users WHERE id=$1', [c.sub]);
    return u || fail(401, 'unknown user');
  }

  async function leaderboard() {
    if (board && Date.now() - boardAt < 1000) return board;
    boardAt = Date.now();
    board = (await db.query(`SELECT u.id AS "userId", u.name, COALESCE(sum(p.points),0)::int AS points, count(*)::int AS predictions
      FROM predictions p JOIN users u ON u.id=p.user_id WHERE p.match_id=$1
      GROUP BY u.id, u.name ORDER BY points DESC, u.id LIMIT 50`, [MATCH_ID])).map((r, i) => ({ rank: i + 1, ...r }));
    return board;
  }

  async function matchInfo() {
    const [{ state: s }] = await db.query('SELECT state FROM match_state WHERE match_id=$1', [MATCH_ID]);
    return { id: MATCH_ID, name: `${TEAMS[0].name} vs ${TEAMS[1].name}`, status: 'live', overs: OVERS,
      teams: TEAMS.map((t) => t.name), seq: s.seq, game: s.game, innings: s.innings,
      battingTeam: TEAMS[s.innings - 1].name,
      score: { runs: s.runs, wickets: s.wickets, legalBalls: s.legalBalls, overs: oversText(s.legalBalls),
        runRate: runRate(s.runs, s.legalBalls), target: s.target },
      nextOver: openOver(s) };
  }

  function onRecorded({ msg, scored }) {
    addAiCommentary(db, bus, msg).catch((e) => console.error('commentary', e.message));
    if (msg.wicket) push.wicket(msg).catch((e) => console.error('push', e.message));
    if (scored) { board = null; leaderboard().then((l) => bus.publish({ type: 'leaderboard', leaderboard: l })).catch(() => {}); }
  }
  const bowl = (outcome) => recordBall(db, bus, outcome, onRecorded);

  const routes = {
    async 'GET health'() { await db.query('SELECT 1'); return { status: 'ok' }; },

    async 'POST auth/signup'({ req, body }) {
      const email = String(body.email || body.username || '').trim().toLowerCase();
      const password = String(body.password || '');
      if (email.length < 3 || email.length > 120 || password.length < 6 || password.length > 200) fail(400, 'email and a password of 6+ characters are required');
      const name = String(body.name || email.split('@')[0]).trim().slice(0, 30) || 'fan';
      // role in the request body is deliberately ignored
      const [u] = await db.query(`INSERT INTO users(email,name,pass_hash) VALUES($1,$2,$3)
        ON CONFLICT (email) DO NOTHING RETURNING *`, [email, name, await hashPassword(password)]);
      if (!u) fail(409, 'account already exists');
      return [201, { token: sign(u.id), user: publicUser(u) }];
    },
    async 'POST auth/login'({ req, body }) {
      const email = String(body.email || body.username || '').trim().toLowerCase();
      if (!(await bus.allow(`login:${email}`, 10, 60000))) fail(429, 'too many attempts, wait a minute');
      const [u] = await db.query('SELECT * FROM users WHERE email=$1', [email]);
      if (!u || !(await checkPassword(String(body.password || ''), u.pass_hash))) fail(401, 'wrong email or password');
      return { token: sign(u.id), user: publicUser(u) };
    },
    async 'GET me'({ req }) { return { user: publicUser(await currentUser(req)) }; },

    async 'GET matches'() { return { matches: [await matchInfo()] }; },
    async 'GET matches/:id'() { return { match: await matchInfo() }; },

    async 'GET matches/:id/balls'({ url }) {
      const raw = url.searchParams.get('since');
      if (raw === null) {
        const rows = await db.query('SELECT * FROM balls WHERE match_id=$1 ORDER BY seq DESC LIMIT 120', [MATCH_ID]);
        return { balls: rows.reverse().map(toBall) };
      }
      const since = Math.min(2e9, Math.max(0, Math.floor(Number(raw)) || 0));
      const rows = await db.query('SELECT * FROM balls WHERE match_id=$1 AND seq>$2 ORDER BY seq LIMIT 5001', [MATCH_ID, since]);
      return { balls: rows.slice(0, 5000).map(toBall), hasMore: rows.length > 5000 };
    },

    async 'POST matches/:id/predictions'({ req, body }) {
      const user = await currentUser(req);
      const { innings, over, bucket } = body;
      if (![1, 2].includes(innings) || !Number.isInteger(over) || over < 1 || over > OVERS || !BUCKETS.includes(bucket))
        fail(400, `innings 1|2, over 1-${OVERS} and bucket ${BUCKETS.join('|')} are required`);
      await db.tx(async (q) => {
        // Same row lock as recordBall: the over cannot start while this insert is in flight.
        const [{ state: s }] = await q('SELECT state FROM match_state WHERE match_id=$1 FOR UPDATE', [MATCH_ID]);
        const open = openOver(s);
        if (innings !== open.innings || over !== open.over) {
          const started = innings === s.innings && (over < s.over || (over === s.over && s.deliveries > 0));
          fail(started || innings < s.innings ? 409 : 400,
            `${started || innings < s.innings ? 'over is locked' : 'not the next over'}; open: innings ${open.innings} over ${open.over}`);
        }
        const rows = await q(`INSERT INTO predictions(user_id,match_id,game,innings,over_no,bucket)
          VALUES($1,$2,$3,$4,$5,$6) ON CONFLICT DO NOTHING RETURNING user_id`, [user.id, MATCH_ID, open.game, innings, over, bucket]);
        if (!rows.length) fail(409, 'you already predicted this over');
      });
      return [201, { prediction: { innings, over, bucket } }];
    },
    async 'GET matches/:id/predictions'({ req }) {
      const user = await currentUser(req);
      return { predictions: await db.query(`SELECT game,innings,over_no AS over,bucket,points FROM predictions
        WHERE user_id=$1 AND match_id=$2 ORDER BY created DESC LIMIT 20`, [user.id, MATCH_ID]) };
    },
    async 'GET matches/:id/leaderboard'() { return { leaderboard: await leaderboard() }; },

    async 'GET matches/:id/chat'() {
      const rows = await db.query('SELECT id,user_id AS "userId",name,text,created FROM chat WHERE match_id=$1 ORDER BY id DESC LIMIT 50', [MATCH_ID]);
      return { messages: rows.reverse() };
    },
    async 'POST matches/:id/chat'({ req, body }) {
      const user = await currentUser(req);
      const text = typeof body.text === 'string' ? body.text.trim() : '';
      if (!text || text.length > 280) fail(400, 'message must be 1-280 characters');
      if (!(await bus.allow(`chat:${user.id}`, 5, 10000))) fail(429, 'slow down: 5 messages per 10 seconds');
      if (await isAbusive(text)) fail(422, 'message blocked by moderation');
      const [m] = await db.query(`INSERT INTO chat(match_id,user_id,name,text) VALUES($1,$2,$3,$4)
        RETURNING id,user_id AS "userId",name,text,created`, [MATCH_ID, user.id, user.name, text]);
      await bus.publish({ type: 'chat', message: m });
      return [201, { message: m }];
    },

    async 'POST matches/:id/ask'({ req, body }) {
      const user = await currentUser(req);
      const question = typeof body.question === 'string' ? body.question.trim() : '';
      if (!question) fail(400, 'question is required');
      if (!(await bus.allow(`ask:${user.id}`, 10, 60000))) fail(429, 'too many questions, wait a minute');
      return ask(db, question);
    },
    async 'GET matches/:id/summary'({ url }) {
      const innings = Number(url.searchParams.get('innings') || 1);
      if (![1, 2].includes(innings)) fail(400, 'innings must be 1 or 2');
      return (await inningsSummary(db, innings)) || fail(404, 'that innings has not started');
    },

    async 'POST matches/:id/simulate'({ req, body }) {
      if ((await currentUser(req)).role !== 'admin') fail(403, 'admin only');
      if (body.outcome !== undefined && !Object.hasOwn(OUTCOMES, body.outcome)) fail(400, `outcome must be one of ${Object.keys(OUTCOMES).join(', ')}`);
      const count = Math.min(36, Math.max(1, Math.floor(Number(body.count)) || 1));
      const balls = [];
      for (let i = 0; i < count; i++) balls.push(await bowl(body.outcome ? OUTCOMES[body.outcome] : randomOutcome()));
      return { balls };
    },

    async 'GET push/key'() { return { publicKey: push.publicKey }; },
    async 'POST push/subscribe'({ req, body }) {
      const user = await currentUser(req);
      if (!validEndpoint(body.endpoint) || !body.keys?.p256dh || !body.keys?.auth) fail(400, 'invalid subscription');
      await push.subscribe(user.id, { endpoint: body.endpoint, keys: { p256dh: body.keys.p256dh, auth: body.keys.auth } });
      return [201, { ok: true }];
    },
  };

  const server = createServer(async (req, res) => {
    try {
      const url = new URL(req.url, 'http://x');
      res.setHeader('x-content-type-options', 'nosniff');
      if (url.pathname.startsWith('/api/')) {
        let path = url.pathname.slice(5).replace(/\/$/, '');
        const m = path.match(/^matches\/([^/]+)(.*)$/);
        if (m) {
          if (m[1] !== MATCH_ID) fail(404, 'match not found');
          path = `matches/:id${m[2]}`;
        }
        const handler = routes[`${req.method} ${path}`];
        if (!handler) fail(404, 'not found');
        const out = await handler({ req, url, body: req.method === 'POST' ? await readBody(req) : {} });
        return Array.isArray(out) ? json(res, out[0], out[1]) : json(res, 200, out);
      }
      const name = url.pathname === '/' ? 'index.html' : url.pathname.slice(1);
      if (req.method !== 'GET' || !FILES.has(name)) fail(404, 'not found');
      res.writeHead(200, { 'content-type': TYPES[extname(name)], 'cache-control': 'no-cache',
        'content-security-policy': "default-src 'self'; connect-src 'self' ws: wss:" });
      res.end(await readFile(join(PUBLIC, name)));
    } catch (err) {
      if (!err.status) console.error(err);
      if (!res.headersSent) json(res, err.status || 500, { error: err.status ? err.message : 'server error' });
      else res.end();
    }
  });

  hub = await createHub(server, db, bus);

  let timer = null, leading = false, lastPrune = 0;
  async function tick() {
    const began = Date.now();
    try {
      await bowl(randomOutcome());
      if (began - lastPrune > 3600000) {
        lastPrune = began;
        await db.query(`DELETE FROM balls WHERE created < now() - make_interval(days => $1::int)`, [config.retentionDays]);
        await db.query(`DELETE FROM chat WHERE created < now() - make_interval(days => $1::int)`, [config.retentionDays]);
      }
    } catch (err) { console.error('simulator', err.message); }
    if (leading) timer = setTimeout(tick, Math.max(0, config.ballIntervalMs - (Date.now() - began)));
  }
  const stopLeader = config.simulator ? await db.leader((is) => {
    leading = is; clearTimeout(timer);
    if (is) timer = setTimeout(tick, config.ballIntervalMs);
  }) : () => {};

  await new Promise((r) => server.listen(port, r));
  return {
    port: server.address().port, db, bowl, hub,
    async close() {
      leading = false; clearTimeout(timer); stopLeader(); hub.close();
      server.closeAllConnections(); await new Promise((r) => server.close(r));
      await new Promise((r) => setTimeout(r, 100));
      await bus.close(); await db.close();
    },
  };
}

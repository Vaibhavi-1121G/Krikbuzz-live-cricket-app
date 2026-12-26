import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import WebSocket from 'ws';

process.env.PGLITE_DIR = 'memory';
process.env.SIMULATOR = 'off';
process.env.ADMIN_EMAIL = 'admin@test.dev';
process.env.ADMIN_PASSWORD = 'admin-pass';
const { start } = await import('../src/app.js');

let app, base, fan, fan2, admin;
const M = '/api/matches/demo';
async function call(path, { body, token } = {}) {
  const res = await fetch(base + path, { method: body ? 'POST' : 'GET',
    headers: { 'content-type': 'application/json', ...(token && { authorization: `Bearer ${token}` }) },
    body: body && JSON.stringify(body) });
  return { status: res.status, body: await res.json() };
}
const signup = async (email) => (await call('/api/auth/signup', { body: { email, password: 'secret123', role: 'admin' } })).body;
const sim = (outcome, count = 1) => call(`${M}/simulate`, { token: admin, body: { outcome, count } });
function socket(since) {
  const ws = new WebSocket(`${base.replace('http', 'ws')}/ws?matchId=demo${since === undefined ? '' : `&since=${since}`}`);
  const seqs = [];
  ws.on('message', (d) => { const m = JSON.parse(d); if (m.type === 'ball') seqs.push(m.seq); });
  return { ws, seqs, open: new Promise((r) => ws.on('open', r)) };
}
const until = async (fn) => { for (let i = 0; i < 300 && !fn(); i++) await new Promise((r) => setTimeout(r, 10)); assert.ok(fn()); };
const range = (a, b) => Array.from({ length: b - a + 1 }, (_, i) => a + i);

before(async () => {
  app = await start({ port: 0 });
  base = `http://127.0.0.1:${app.port}`;
  fan = (await signup('a@test.dev')).token;
  fan2 = (await signup('b@test.dev')).token;
  admin = (await call('/api/auth/login', { body: { email: 'admin@test.dev', password: 'admin-pass' } })).body.token;
});
after(() => app.close());

test('health and roles', async () => {
  assert.deepEqual((await call('/api/health')).body, { status: 'ok' });
  assert.equal((await call('/api/auth/login', { body: { email: 'a@test.dev', password: 'secret123' } })).body.user.role, 'fan');
  assert.equal((await call(`${M}/simulate`, { body: {} })).status, 401);
  assert.equal((await call(`${M}/simulate`, { token: fan, body: {} })).status, 403);
  assert.equal((await call(`${M}/chat`, { token: `${fan}x`, body: { text: 'hi' } })).status, 401);
});

test('predictions: one per over, lock, scoring, leaderboard', async () => {
  const pick = (token, bucket, over = 1) => call(`${M}/predictions`, { token, body: { innings: 1, over, bucket } });
  assert.equal((await pick(fan, '6-10')).status, 201);
  assert.equal((await pick(fan, '0-5')).status, 409);
  assert.equal((await pick(fan2, '11+')).status, 201);
  assert.equal((await pick(fan2, '11+', 5)).status, 400);
  await sim('wide');
  assert.equal((await pick(fan2, '0-5')).status, 409, 'a wide starts the over');
  await sim('single', 6);                                  // over total 7 -> 6-10
  const { leaderboard } = (await call(`${M}/leaderboard`)).body;
  assert.deepEqual(leaderboard.map((r) => r.points), [10, 3]);
});

test('scoreboard counts legal balls only and is correct to the ball', async () => {
  await sim('noball'); await sim('four'); await sim('wicket');
  const { balls } = (await call(`${M}/balls?since=0`)).body;
  const last = balls.at(-1);
  assert.equal(last.score.runs, balls.reduce((a, b) => a + b.total, 0));
  assert.equal(last.score.legalBalls, balls.filter((b) => b.legal).length);
  assert.equal(last.score.wickets, 1);
  assert.equal(last.score.overs, '1.2');
  assert.equal(last.score.runRate, Math.round(last.score.runs * 600 / 8) / 100);
  assert.deepEqual(balls.map((b) => b.seq), range(1, balls.length));
});

test('reconnect replays missed balls in order, then live, with no gaps', async () => {
  const a = socket(0); await a.open;
  const seen = (await call(`${M}/balls?since=0`)).body.balls.length;
  await until(() => a.seqs.length === seen);
  a.ws.close();
  await sim('single', 20);                                 // missed while offline
  const b = socket(seen); await b.open;
  await sim('dot', 20);                                    // arrive during/after replay
  await until(() => b.seqs.length === 40);
  assert.deepEqual(b.seqs, range(seen + 1, seen + 40));
  b.ws.close();
});

test('chat: moderation 422, then 429 after 5 in 10s', async () => {
  assert.equal((await call(`${M}/chat`, { token: fan, body: { text: 'you are a f u c k i n g idiot' } })).status, 422);
  for (let i = 0; i < 4; i++) assert.equal((await call(`${M}/chat`, { token: fan, body: { text: `go ${i}` } })).status, 201);
  assert.equal((await call(`${M}/chat`, { token: fan, body: { text: 'one more' } })).status, 429);
});

test('ask answers from stored data and refuses the rest', async () => {
  const ask = async (question) => (await call(`${M}/ask`, { token: fan2, body: { question } })).body;
  const { score } = (await call('/api/matches')).body.matches[0];
  assert.match((await ask('What is the score?')).answer, new RegExp(`${score.runs}/${score.wickets}`));
  for (const q of ['Who will win?', 'How many runs did Arjun Rane score in 2019?', 'What is the pitch like?', 'How many runs has Virat Kohli scored?'])
    assert.equal((await ask(q)).answerable, false, q);
});

test('summary has 3 highlights', async () => {
  assert.equal((await call(`${M}/summary?innings=1`)).body.highlights.length, 3);
});

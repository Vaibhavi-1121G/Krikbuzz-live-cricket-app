// node scripts/loadtest.js https://your-app [clients=50] [seconds=30]
import WebSocket from 'ws';
const [base = 'http://localhost:3000', n = '50', secs = '30'] = process.argv.slice(2);
const url = `${base.replace(/^http/, 'ws')}/ws?matchId=demo`;
const lat = [], problems = [], clients = [];

function client(i, since) {
  const c = clients[i] || (clients[i] = { last: null, got: 0 });
  let live = false;
  c.ws = new WebSocket(since === undefined ? url : `${url}&since=${since}`);
  c.ws.on('message', (d) => {
    const m = JSON.parse(d);
    if (m.type === 'synced') { live = true; if (c.last === null) c.last = m.seq; return; }
    if (m.type !== 'ball') return;
    if (c.last !== null && m.seq !== c.last + 1) problems.push(`client ${i}: expected ${c.last + 1}, got ${m.seq}`);
    c.last = m.seq; c.got++;
    if (live) lat.push(Date.now() - m.ts);
  });
  c.ws.on('error', (e) => problems.push(`client ${i}: ${e.message}`));
}
for (let i = 0; i < Number(n); i++) client(i);
// A fifth of the fans drop a third of the way in and return with their last seq.
const dropped = [...Array(Math.ceil(n / 5)).keys()];
setTimeout(() => dropped.forEach((i) => clients[i].ws.close()), (secs * 1000) / 3);
setTimeout(() => dropped.forEach((i) => client(i, clients[i].last)), (secs * 2000) / 3);
setTimeout(() => {
  lat.sort((a, b) => a - b);
  const p = (q) => lat[Math.floor((lat.length - 1) * q)];
  const lasts = clients.map((c) => c.last);
  console.log({ clients: Number(n), reconnected: dropped.length, liveDeliveries: lat.length, p50ms: p(0.5), p99ms: p(0.99), maxMs: p(1),
    lastSeqSpread: Math.max(...lasts) - Math.min(...lasts), problems: problems.length });
  if (problems.length) console.log(problems.slice(0, 10));
  process.exit(problems.length || !lat.length ? 1 : 0);
}, secs * 1000);

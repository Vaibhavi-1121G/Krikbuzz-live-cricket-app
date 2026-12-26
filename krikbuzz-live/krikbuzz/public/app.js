const $ = (id) => document.getElementById(id);
const API = '/api/matches/demo';
const store = {
  get: (k) => { try { return JSON.parse(localStorage.getItem(k)); } catch { return null; } },
  set: (k, v) => { try { localStorage.setItem(k, JSON.stringify(v)); } catch { /* private mode */ } },
};
let token = store.get('token');
let balls = [], lastSeq = null, synced = false, ws = null, retry = 0, nextOver = null, lastMessage = Date.now();

// textContent only: chat names and messages are never parsed as HTML.
function el(tag, text, cls) {
  const n = document.createElement(tag);
  if (text !== undefined) n.textContent = text;
  if (cls) n.className = cls;
  return n;
}
const note = (node, text, error = false) => { node.textContent = text; node.hidden = !text; node.classList.toggle('error', error); };

async function api(path, body) {
  const res = await fetch(path, {
    method: body ? 'POST' : 'GET',
    headers: { ...(body && { 'content-type': 'application/json' }), ...(token && { authorization: `Bearer ${token}` }) },
    body: body && JSON.stringify(body),
  });
  const data = await res.json().catch(() => ({}));
  if (res.status === 401 && !path.includes('/auth/')) { setToken(null); $('auth').showModal(); }
  if (!res.ok) throw new Error(data.error || `Request failed (${res.status})`);
  return data;
}

function setToken(t) { token = t; store.set('token', t); $('authBtn').textContent = t ? 'Sign out' : 'Sign in'; }

// ---------- scoreboard and feed ----------
const symbol = (b) => b.wicket ? 'W' : b.extras?.type === 'wide' ? 'wd' : b.extras?.type === 'noball' ? 'nb' : b.extras ? `${b.total}lb` : String(b.runs);
const spoken = (b) => b.wicket ? 'wicket' : b.extras ? `${b.extras.type}, ${b.total}` : `${b.runs} run${b.runs === 1 ? '' : 's'}`;

function renderScore() {
  const b = balls.at(-1);
  if (!b) return;
  const s = b.score;
  $('teamName').textContent = `${b.battingTeam} · Innings ${b.innings}`;
  $('score').textContent = `${s.runs}/${s.wickets}`;
  $('overs').textContent = `${s.overs} overs`;
  const need = s.target ? ` · Target ${s.target}, need ${Math.max(0, s.target - s.runs)} off ${120 - s.legalBalls}` : '';
  $('meta').textContent = `Run rate ${s.runRate.toFixed(2)}${need}`;
  $('thisOver').replaceChildren(...balls.filter((x) => x.game === b.game && x.innings === b.innings && x.over === b.over).map((x) => {
    const li = el('li', symbol(x), x.wicket ? 'w' : x.runs === 4 ? 'four' : x.runs === 6 ? 'six' : '');
    li.setAttribute('aria-label', spoken(x));
    return li;
  }));
  setOpen(b.nextOver);
}
function ballRow(b) {
  const li = el('li', undefined, b.wicket ? 'ball w' : 'ball');
  li.dataset.seq = b.seq;
  const at = el('b', `${b.over - 1}.${b.ball}`);
  li.append(at, el('span', b.commentary));
  return li;
}
function addBall(b) {
  balls.push(b);
  if (balls.length > 150) balls.shift();
  lastSeq = b.seq;
  $('feed').prepend(ballRow(b));
  while ($('feed').children.length > 100) $('feed').lastChild.remove();
  note($('feedState'), '');
}
let saveTimer;
function save() { clearTimeout(saveTimer); saveTimer = setTimeout(() => store.set('balls', balls.slice(-100)), 500); }

function connect() {
  synced = false;
  const scheme = location.protocol === 'https:' ? 'wss' : 'ws';
  const sock = ws = new WebSocket(`${scheme}://${location.host}/ws?matchId=demo${lastSeq === null ? '' : `&since=${lastSeq}`}`);
  sock.onopen = () => { retry = 0; lastMessage = Date.now(); $('conn').textContent = 'Catching up…'; };
  sock.onmessage = (e) => {
    lastMessage = Date.now();
    const m = JSON.parse(e.data);
    if (m.type === 'ball') {
      if (lastSeq !== null && m.seq <= lastSeq) return;
      if (synced && m.seq > lastSeq + 1) return sock.close(); // gap: reconnect and replay
      addBall(m); renderScore(); save();
      if (synced) $('announce').textContent = `${spoken(m)}. ${m.score.runs} for ${m.score.wickets}.`;
    } else if (m.type === 'synced') {
      synced = true; $('conn').textContent = 'Live'; $('conn').className = 'pill ok';
    } else if (m.type === 'commentary') {
      const b = balls.find((x) => x.seq === m.seq);
      if (b) b.commentary = m.commentary;
      const span = $('feed').querySelector(`[data-seq="${m.seq}"] span`);
      if (span) span.textContent = m.commentary;
    } else if (m.type === 'chat') m.messages.forEach(addChat);
    else if (m.type === 'leaderboard') { renderBoard(m.leaderboard); loadMine(); }
  };
  sock.onclose = () => {
    if (ws !== sock) return;
    $('conn').textContent = navigator.onLine ? 'Reconnecting…' : 'Offline · saved scorecard';
    $('conn').className = 'pill';
    // Jittered backoff so a server restart doesn't cause every phone to return in the same instant.
    setTimeout(connect, Math.min(15000, 500 * 2 ** retry++) * (0.5 + Math.random()));
  };
}
// Mobile radios can die silently; balls arrive every few seconds, so silence means a dead socket.
setInterval(() => { if (ws?.readyState === 1 && Date.now() - lastMessage > 10000) ws.close(); }, 3000);
addEventListener('offline', () => ws?.close());

async function loadFeed() {
  const cached = store.get('balls');
  if (cached?.length) { balls = []; cached.forEach(addBall); renderScore(); }
  try {
    const { balls: fresh } = await api(`${API}/balls`);
    balls = []; lastSeq = null; $('feed').replaceChildren();
    fresh.forEach(addBall); renderScore(); save();
    if (!fresh.length) note($('feedState'), 'Waiting for the first ball…');
  } catch {
    // A very old cache must not ask the server to replay days of balls.
    if (Date.now() - (balls.at(-1)?.ts || 0) > 600000) lastSeq = null;
    note($('feedState'), cached?.length ? 'Offline: showing the last saved scorecard.' : 'Could not load the match. Retrying…', true);
  }
  connect();
}

// ---------- predictions and leaderboard ----------
function setOpen(n) {
  const key = (x) => x && `${x.game}-${x.innings}-${x.over}`;
  if (key(n) === key(nextOver)) return;
  nextOver = n;
  $('openOver').textContent = `Open now: innings ${n.innings}, over ${n.over}`;
  $('predictMsg').textContent = '';
  document.querySelectorAll('[data-bucket]').forEach((b) => { b.disabled = false; });
}
document.querySelectorAll('[data-bucket]').forEach((btn) => btn.addEventListener('click', async () => {
  if (!token) return $('auth').showModal();
  if (!nextOver) return;
  const { innings, over } = nextOver;
  try {
    await api(`${API}/predictions`, { innings, over, bucket: btn.dataset.bucket });
    $('predictMsg').textContent = `Locked in ${btn.dataset.bucket} for innings ${innings}, over ${over}.`;
    document.querySelectorAll('[data-bucket]').forEach((b) => { b.disabled = true; });
    loadMine();
  } catch (e) { $('predictMsg').textContent = e.message; }
}));
async function loadMine() {
  if (!token) return;
  try {
    const { predictions } = await api(`${API}/predictions`);
    if (predictions.length) $('mine').replaceChildren(...predictions.map((p) =>
      el('li', `Innings ${p.innings}, over ${p.over}: ${p.bucket} · ${p.points === null ? 'pending' : `${p.points} pts`}`)));
  } catch { /* shown elsewhere */ }
}
function renderBoard(list) {
  note($('boardState'), list.length ? '' : 'No predictions yet. Be the first.');
  $('leaders').replaceChildren(...list.map((r) => el('li', `${r.rank}. ${r.name}: ${r.points} pts (${r.predictions} picks)`)));
}
const loadBoard = () => api(`${API}/leaderboard`).then((d) => renderBoard(d.leaderboard)).catch((e) => note($('boardState'), e.message, true));

// ---------- chat ----------
const seen = new Set();
function addChat(m) {
  if (seen.has(m.id)) return;
  seen.add(m.id);
  const box = $('chat'), stick = box.scrollHeight - box.scrollTop - box.clientHeight < 80;
  const li = el('li');
  li.append(el('strong', `${m.name}: `), el('span', m.text));
  box.append(li);
  while (box.children.length > 100) box.firstChild.remove();
  if (stick) box.scrollTop = box.scrollHeight;
  note($('chatState'), '');
}
const loadChat = () => api(`${API}/chat`).then((d) => {
  d.messages.forEach(addChat);
  note($('chatState'), seen.size ? '' : 'No messages yet. Say hello.');
}).catch((e) => note($('chatState'), e.message, true));

$('chatForm').addEventListener('submit', async (e) => {
  e.preventDefault();
  if (!token) return $('auth').showModal();
  const text = $('chatText').value.trim();
  if (!text) return;
  try { const { message } = await api(`${API}/chat`, { text }); addChat(message); $('chatText').value = ''; $('chatMsg').textContent = ''; }
  catch (err) { $('chatMsg').textContent = err.message; }
});

// ---------- ask (typed or spoken) ----------
async function askQuestion(speak) {
  const question = $('question').value.trim();
  if (!question) return;
  if (!token) return $('auth').showModal();
  const li = el('li');
  const answer = el('p', 'Thinking…', 'state');
  li.append(el('strong', question), answer);
  $('answers').querySelector(':scope > .state')?.remove();
  $('answers').prepend(li);
  try {
    const d = await api(`${API}/ask`, { question });
    answer.textContent = d.answer; answer.className = '';
    if (speak && window.speechSynthesis) speechSynthesis.speak(new SpeechSynthesisUtterance(d.answer));
    $('question').value = '';
  } catch (e) { answer.textContent = e.message; answer.className = 'state error'; }
}
$('askForm').addEventListener('submit', (e) => { e.preventDefault(); askQuestion(false); });
const Recognition = window.SpeechRecognition || window.webkitSpeechRecognition;
if (Recognition) {
  $('mic').hidden = false;
  $('mic').addEventListener('click', () => {
    const r = new Recognition();
    r.lang = 'en-IN';
    r.onresult = (e) => { $('question').value = e.results[0][0].transcript; askQuestion(true); };
    r.onerror = () => { $('question').placeholder = 'Voice failed. Type your question.'; };
    r.start();
  });
}

// ---------- summary and push ----------
$('sumBtn').addEventListener('click', async () => {
  const box = $('summary');
  box.hidden = false; box.textContent = 'Summarising…';
  try {
    const d = await api(`${API}/summary?innings=${balls.at(-1)?.innings || 1}`);
    const ul = el('ul');
    ul.append(...d.highlights.map((h) => el('li', h)));
    box.replaceChildren(el('strong', d.final ? 'Innings summary' : 'So far'), el('p', d.summary), ul);
  } catch (e) { box.textContent = e.message; }
});
$('pushBtn').addEventListener('click', async () => {
  if (!token) return $('auth').showModal();
  const btn = $('pushBtn');
  try {
    if (!('PushManager' in window)) throw new Error('Push not supported here');
    if (await Notification.requestPermission() !== 'granted') throw new Error('Alerts blocked');
    const reg = await navigator.serviceWorker.ready;
    const { publicKey } = await api('/api/push/key');
    const key = Uint8Array.from(atob(publicKey.replace(/-/g, '+').replace(/_/g, '/')), (c) => c.charCodeAt(0));
    const sub = await reg.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: key });
    await api('/api/push/subscribe', sub.toJSON());
    btn.textContent = 'Alerts on';
  } catch (e) { btn.textContent = e.message; }
});

// ---------- tabs and auth ----------
const tabs = [...document.querySelectorAll('[role=tab]')];
function select(tab) {
  tabs.forEach((t) => {
    const on = t === tab;
    t.setAttribute('aria-selected', on); t.tabIndex = on ? 0 : -1;
    $(t.getAttribute('aria-controls')).hidden = !on;
  });
  if (tab.id === 't-board') loadBoard();
  if (tab.id === 't-predict') loadMine();
  if (tab.id === 't-chat') $('chat').scrollTop = $('chat').scrollHeight;
}
tabs.forEach((t, i) => {
  t.addEventListener('click', () => select(t));
  t.addEventListener('keydown', (e) => {
    const step = { ArrowRight: 1, ArrowLeft: -1 }[e.key];
    const next = e.key === 'Home' ? tabs[0] : e.key === 'End' ? tabs.at(-1) : step && tabs[(i + step + tabs.length) % tabs.length];
    if (next) { e.preventDefault(); next.focus(); select(next); }
  });
});
$('authBtn').addEventListener('click', () => (token ? setToken(null) : $('auth').showModal()));
$('authClose').addEventListener('click', () => $('auth').close());
$('authForm').addEventListener('submit', async (e) => {
  e.preventDefault();
  const form = new FormData(e.target);
  try {
    const d = await api(`/api/auth/${e.submitter?.value || 'login'}`, { email: form.get('email'), password: form.get('password') });
    setToken(d.token); $('auth').close(); $('authMsg').textContent = ''; loadMine();
  } catch (err) { $('authMsg').textContent = err.message; }
});

setToken(token);
loadFeed(); loadChat(); loadBoard();
navigator.serviceWorker?.register('sw.js').catch(() => {});

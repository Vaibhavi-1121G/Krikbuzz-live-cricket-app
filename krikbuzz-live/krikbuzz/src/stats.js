// All numbers shown by "Ask the match" and summaries are computed here, from stored balls only.
import { MATCH_ID, TEAMS } from './cricket.js';
import { toBall } from './engine.js';

export async function loadGame(db) {
  const [{ state }] = await db.query('SELECT state FROM match_state WHERE match_id=$1', [MATCH_ID]);
  let game = state.game;
  if (state.innings === 1 && state.deliveries === 0 && state.over === 1 && game > 1) game -= 1; // just finished
  const rows = await db.query('SELECT * FROM balls WHERE match_id=$1 AND game=$2 ORDER BY seq', [MATCH_ID, game]);
  return rows.map(toBall);
}

export function batters(balls) {
  const m = new Map();
  for (const b of balls) {
    const p = m.get(b.batter) || { name: b.batter, team: b.battingTeam, innings: b.innings, runs: 0, balls: 0, fours: 0, sixes: 0, out: null };
    p.runs += b.runs;
    if (b.extras?.type !== 'wide') p.balls += 1;
    if (b.runs === 4) p.fours += 1;
    if (b.runs === 6) p.sixes += 1;
    if (b.wicket) p.out = b.wicket.kind;
    m.set(b.batter, p);
  }
  return [...m.values()];
}

export function bowlers(balls) {
  const m = new Map();
  for (const b of balls) {
    const p = m.get(b.bowler) || { name: b.bowler, team: b.bowlingTeam, innings: b.innings, legal: 0, runs: 0, wickets: 0 };
    if (b.legal) p.legal += 1;
    if (b.extras?.type !== 'legbye') p.runs += b.total;
    if (b.wicket && b.wicket.kind !== 'run out') p.wickets += 1;
    m.set(b.bowler, p);
  }
  return [...m.values()];
}

export function overTotals(balls) {
  const m = new Map();
  for (const b of balls) {
    const k = `${b.innings}:${b.over}`;
    const o = m.get(k) || { innings: b.innings, over: b.over, runs: 0, wickets: 0 };
    o.runs += b.total; o.wickets += b.wicket ? 1 : 0;
    m.set(k, o);
  }
  return [...m.values()];
}

export const rosterNames = TEAMS.flatMap((t) => t.players);

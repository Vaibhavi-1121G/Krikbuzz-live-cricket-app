// Pure match rules: no I/O, so it is fully unit-testable.
export const MATCH_ID = 'demo';
export const OVERS = 20;

export const TEAMS = [
  { name: 'Mumbai Mavericks', players: ['Arjun Rane','Dev Malhotra','Kabir Sethi','Ishan Bhat','Rohan Kulkarni','Vikram Nair','Sameer Qureshi','Tejas Pillai','Nikhil Joshi','Harsh Vora','Aman Gill'] },
  { name: 'Chennai Comets', players: ['Surya Iyer','Manav Reddy','Karthik Menon','Pranav Das','Yusuf Khan','Aditya Rao','Varun Shetty','Ritesh Yadav','Farhan Ali','Gaurav Saini','Lokesh Murthy'] },
];

export const bucketOf = (runs) => (runs <= 5 ? '0-5' : runs <= 10 ? '6-10' : '11+');
export const BUCKETS = ['0-5', '6-10', '11+'];
export function pointsFor(predicted, actual) {
  const d = Math.abs(BUCKETS.indexOf(predicted) - BUCKETS.indexOf(actual));
  return d === 0 ? 10 : d === 1 ? 3 : 0;            // "next one" = adjacent bucket
}

export const oversText = (legal) => `${Math.floor(legal / 6)}.${legal % 6}`;
export const runRate = (runs, legal) => (legal ? Math.round((runs * 600) / legal) / 100 : 0);

export function newInnings(game, innings, target = null) {
  return { game, innings, target, over: 1, deliveries: 0, overRuns: 0,
    runs: 0, wickets: 0, legalBalls: 0, striker: 0, nonStriker: 1, nextBatter: 2 };
}

// The only over that can still be predicted: the first one with no delivery bowled.
export function openOver(s) {
  if (s.deliveries === 0) return { game: s.game, innings: s.innings, over: s.over };
  if (s.over < OVERS) return { game: s.game, innings: s.innings, over: s.over + 1 };
  return s.innings === 1 ? { game: s.game, innings: 2, over: 1 } : { game: s.game + 1, innings: 1, over: 1 };
}

export function randomOutcome(rng = Math.random) {
  const r = rng();
  const out = (runs, extra = null, wicket = null) => ({ runs, extra, wicket });
  if (r < 0.30) return out(0);
  if (r < 0.62) return out(1);
  if (r < 0.70) return out(2);
  if (r < 0.71) return out(3);
  if (r < 0.82) return out(4);
  if (r < 0.88) return out(6);
  if (r < 0.92) return out(0, { type: 'wide', runs: 1 });
  if (r < 0.93) return out(0, { type: 'noball', runs: 1 });
  if (r < 0.945) return out(0, { type: 'legbye', runs: 1 });
  const kinds = ['bowled', 'caught', 'lbw', 'run out', 'stumped'];
  return out(0, null, kinds[Math.floor(rng() * kinds.length)]);
}

export const OUTCOMES = {
  dot: { runs: 0 }, single: { runs: 1 }, two: { runs: 2 }, three: { runs: 3 }, four: { runs: 4 }, six: { runs: 6 },
  wide: { runs: 0, extra: { type: 'wide', runs: 1 } }, noball: { runs: 0, extra: { type: 'noball', runs: 1 } },
  wicket: { runs: 0, wicket: 'bowled' },
};

// Returns the ball record and the next state.
export function applyBall(state, o) {
  const s = { ...state };
  const bat = TEAMS[(s.innings - 1) % 2], field = TEAMS[s.innings % 2];
  const extra = o.extra || null;
  const legal = !extra || !['wide', 'noball'].includes(extra.type);
  const total = o.runs + (extra?.runs || 0);
  const batter = bat.players[s.striker];
  const bowler = field.players[6 + ((s.over - 1) % 5)];   // 5 bowlers, 4 overs each
  const wicket = o.wicket ? { kind: o.wicket, player: batter } : null;

  s.runs += total; s.overRuns += total; s.deliveries += 1;
  if (legal) s.legalBalls += 1;
  const ballInOver = s.legalBalls - (s.over - 1) * 6;

  const ran = extra?.type === 'wide' ? extra.runs - 1 : extra?.type === 'legbye' ? extra.runs : o.runs;
  if (ran % 2 === 1) [s.striker, s.nonStriker] = [s.nonStriker, s.striker];
  if (wicket) {
    s.wickets += 1;
    if (s.wickets < 10) { s.striker = s.nextBatter; s.nextBatter += 1; }
  }

  const ball = {
    game: s.game, innings: s.innings, over: s.over, ball: ballInOver, legal,
    battingTeam: bat.name, bowlingTeam: field.name, batter, bowler,
    runs: o.runs, extras: extra, total, wicket,
    score: { runs: s.runs, wickets: s.wickets, legalBalls: s.legalBalls, overs: oversText(s.legalBalls),
      runRate: runRate(s.runs, s.legalBalls), target: s.target },
  };

  const inningsOver = s.wickets >= 10 || s.legalBalls >= OVERS * 6 || (s.target && s.runs >= s.target);
  const overEnded = inningsOver || (legal && ballInOver === 6);
  const completedOver = overEnded ? { game: s.game, innings: s.innings, over: s.over, runs: s.overRuns } : null;

  let next = s;
  if (inningsOver) {
    next = s.innings === 1 ? newInnings(s.game, 2, s.runs + 1) : newInnings(s.game + 1, 1);
  } else if (overEnded) {
    next = { ...s, over: s.over + 1, deliveries: 0, overRuns: 0, striker: s.nonStriker, nonStriker: s.striker };
  }
  ball.inningsOver = !!inningsOver;
  ball.nextOver = openOver(next);
  return { ball, state: next, completedOver };
}

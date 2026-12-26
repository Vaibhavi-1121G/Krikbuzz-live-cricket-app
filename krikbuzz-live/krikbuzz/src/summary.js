import { loadGame, batters, bowlers, overTotals } from './stats.js';
import { complete } from './llm.js';
import { grounded, numbersIn } from './guard.js';
import { oversText } from './cricket.js';

const cache = new Map();

export async function inningsSummary(db, innings) {
  const balls = (await loadGame(db)).filter((b) => b.innings === innings);
  if (!balls.length) return null;
  const last = balls.at(-1);
  const done = last.inningsOver;
  const key = `${last.game}:${innings}:${done ? 'final' : Math.floor(last.score.legalBalls / 30)}`;
  if (cache.has(key)) return cache.get(key);

  const bat = batters(balls).sort((a, b) => b.runs - a.runs)[0];
  const bowl = bowlers(balls).sort((a, b) => b.wickets - a.wickets || a.runs - b.runs)[0];
  const big = overTotals(balls).sort((a, b) => b.runs - a.runs)[0];
  const highlights = [
    `${bat.name} top-scored with ${bat.runs} from ${bat.balls} balls.`,
    `${bowl.name} took ${bowl.wickets} for ${bowl.runs} in ${oversText(bowl.legal)} overs.`,
    `Over ${big.over} was the most expensive, with ${big.runs} runs.`,
  ];
  const headline = `${last.battingTeam} ${done ? 'finished on' : 'are'} ${last.score.runs}/${last.score.wickets} after ${last.score.overs} overs.`;
  const facts = [headline, ...highlights].join(' ');
  const ai = await complete('Rewrite these cricket facts as a two-sentence innings summary. Add no new facts or numbers. Plain text.', facts, { maxTokens: 150 });
  const ok = ai && grounded(ai, { numbers: numbersIn(facts), names: [bat.name, bowl.name] });
  const out = { innings, game: last.game, final: done, summary: ok ? ai : headline, highlights, source: ok ? 'ai' : 'template' };
  if (cache.size > 100) cache.clear();
  cache.set(key, out);
  return out;
}

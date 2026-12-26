import { complete, llmEnabled } from './llm.js';
import { grounded } from './guard.js';
import { config } from './config.js';

export function templateCommentary(b) {
  const who = `${b.bowler} to ${b.batter}`;
  if (b.wicket) return `${who}: OUT, ${b.wicket.kind}! ${b.wicket.player} has to go.`;
  if (b.extras?.type === 'wide') return `${who}: wide ball, ${b.total} added.`;
  if (b.extras?.type === 'noball') return `${who}: no-ball, ${b.total} added.`;
  if (b.extras?.type === 'legbye') return `${who}: off the pads, ${b.total} leg bye.`;
  if (b.runs === 6) return `${who}: SIX! Cleared the rope.`;
  if (b.runs === 4) return `${who}: FOUR! Races to the fence.`;
  if (b.runs === 0) return `${who}: dot ball.`;
  return `${who}: ${b.runs} run${b.runs > 1 ? 's' : ''}.`;
}

// The model sees only this ball: no score, no history, nothing it could embellish.
export const ballFacts = (b) => ({ bowler: b.bowler, batter: b.batter, runsOffBat: b.runs,
  extra: b.extras?.type || null, totalRuns: b.total, wicket: b.wicket?.kind || null });

export function validCommentary(text, b) {
  if (!grounded(text, { numbers: [b.runs, b.total], names: [b.batter, b.bowler] })) return false;
  const t = text.toLowerCase();
  if (!b.wicket && /\b(out|wicket|bowled|caught|lbw|stumped|dismiss\w*|departs)\b/.test(t)) return false;
  if (b.wicket) return /\b(out|wicket|bowled|caught|lbw|stumped|dismiss\w*|departs|gone)\b/.test(t);
  if (b.runs !== 4 && /\b(four|boundary)\b/.test(t)) return false;
  if (b.runs !== 6 && /\b(six|maximum)\b/.test(t)) return false;
  return true;
}

// Fire-and-forget: the ball is already on screens before this starts.
export async function addAiCommentary(db, bus, b) {
  if (!llmEnabled()) return;
  if (!config.commentaryWhenIdle && (await bus.anyoneWatching()) === false) return;
  const text = await complete(
    'Write one lively cricket commentary sentence, under 20 words, using ONLY the JSON facts. ' +
    'Do not invent numbers, scores, field positions, milestones or other players. Plain text only.',
    JSON.stringify(ballFacts(b)), { maxTokens: 60 });
  if (!text || !validCommentary(text, b)) return;
  await db.query("UPDATE balls SET commentary=$3, source='ai' WHERE match_id=$1 AND seq=$2", [b.matchId, b.seq, text]);
  await bus.publish({ type: 'commentary', matchId: b.matchId, seq: b.seq, commentary: text });
}

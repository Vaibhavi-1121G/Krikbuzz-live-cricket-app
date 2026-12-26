// Records a ball atomically: state row lock -> insert ball -> score predictions -> commit -> publish.
import { MATCH_ID, applyBall, newInnings, randomOutcome, bucketOf, pointsFor, BUCKETS } from './cricket.js';
import { templateCommentary } from './commentary.js';

export async function initMatch(db) {
  await db.query('INSERT INTO match_state(match_id, state) VALUES($1,$2) ON CONFLICT DO NOTHING',
    [MATCH_ID, JSON.stringify({ seq: 0, ...newInnings(1, 1) })]);
}

export const toBall = (row) => ({
  type: 'ball', matchId: row.match_id, seq: row.seq, ...row.data,
  commentary: row.commentary, commentarySource: row.source,
});

export async function recordBall(db, bus, outcome = randomOutcome(), onRecorded) {
  const result = await db.tx(async (q) => {
    // This lock serialises balls with each other AND with prediction writes, on every instance.
    const [{ state }] = await q('SELECT state FROM match_state WHERE match_id=$1 FOR UPDATE', [MATCH_ID]);
    const { seq: last, ...s } = state;
    const seq = last + 1;
    const { ball, state: next, completedOver } = applyBall(s, outcome);
    ball.ts = Date.now();
    const commentary = templateCommentary(ball);
    await q(`INSERT INTO balls(match_id,seq,game,innings,over_no,data,commentary,source)
             VALUES($1,$2,$3,$4,$5,$6,$7,'template')`,
      [MATCH_ID, seq, ball.game, ball.innings, ball.over, JSON.stringify(ball), commentary]);
    await q('UPDATE match_state SET state=$2 WHERE match_id=$1', [MATCH_ID, JSON.stringify({ seq, ...next })]);
    let scored = false;
    if (completedOver) {
      const actual = bucketOf(completedOver.runs);
      const [c] = await q(`SELECT count(*)::int AS n FROM predictions
        WHERE match_id=$1 AND game=$2 AND innings=$3 AND over_no=$4 AND points IS NULL`,
        [MATCH_ID, completedOver.game, completedOver.innings, completedOver.over]);
      if (c.n) {
        const [a, b, d] = BUCKETS.map((x) => pointsFor(x, actual));
        await q(`UPDATE predictions SET points = CASE bucket WHEN '0-5' THEN $5::int WHEN '6-10' THEN $6::int ELSE $7::int END
          WHERE match_id=$1 AND game=$2 AND innings=$3 AND over_no=$4 AND points IS NULL`,
          [MATCH_ID, completedOver.game, completedOver.innings, completedOver.over, a, b, d]);
        scored = true;
      }
    }
    return { msg: { type: 'ball', matchId: MATCH_ID, seq, ...ball, commentary, commentarySource: 'template' }, scored };
  });
  await bus.publish(result.msg);
  onRecorded?.(result);
  return result.msg;
}

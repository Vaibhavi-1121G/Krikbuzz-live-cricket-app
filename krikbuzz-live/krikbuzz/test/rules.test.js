import { test } from 'node:test';
import assert from 'node:assert/strict';
import { applyBall, newInnings, randomOutcome, OUTCOMES, pointsFor, bucketOf } from '../src/cricket.js';
import { validCommentary } from '../src/commentary.js';

test('buckets and points', () => {
  assert.deepEqual([5, 6, 10, 11].map(bucketOf), ['0-5', '6-10', '6-10', '11+']);
  assert.deepEqual([pointsFor('0-5', '0-5'), pointsFor('6-10', '0-5'), pointsFor('11+', '0-5')], [10, 3, 0]);
});

test('100 simulated matches keep every invariant', () => {
  let s = newInnings(1, 1), runs = 0;
  while (s.game <= 100) {
    const { ball, state } = applyBall(s, randomOutcome());
    runs += ball.total;
    assert.equal(ball.score.runs, runs);
    assert.ok(ball.score.wickets <= 10 && ball.score.legalBalls <= 120 && ball.over >= 1 && ball.over <= 20);
    assert.ok(state.striker !== state.nonStriker && state.striker < 11);
    if (ball.inningsOver) runs = 0;
    s = state;
  }
});

test('AI commentary with invented facts is rejected', () => {
  const { ball } = applyBall(newInnings(1, 1), OUTCOMES.four);
  const who = `${ball.batter}`;
  assert.ok(validCommentary(`${who} cracks a four through the covers!`, ball));
  for (const bad of [`${who} hits a six!`, `${who} reaches fifty with a four`, `${who} moves to 37`,
    `Kabir Sethi watches ${who} hit four`, `${who} is caught!`]) assert.ok(!validCommentary(bad, ball), bad);
});

test('rule router refuses anything it does not fully understand', async () => {
  const { ruleRoute } = await import('../src/ask.js');
  for (const q of ['How many runs has Virat Kohli scored?', 'score after 10 overs', 'how many runs in the powerplay', 'runs scored against spin'])
    assert.equal(ruleRoute(q).intent, 'unanswerable', q);
  for (const [q, i] of [["What's the score?", 'score'], ['Who is the top scorer?', 'top_scorer'], ['How many sixes?', 'sixes'],
    ['runs in over 3', 'over_runs'], ['How many runs has Arjun Rane scored?', 'batter'], ['what is the run rate', 'run_rate'],
    ['how many runs do they need', 'chase'], ['who took the most wickets', 'top_bowler']]) assert.equal(ruleRoute(q).intent, i, q);
});

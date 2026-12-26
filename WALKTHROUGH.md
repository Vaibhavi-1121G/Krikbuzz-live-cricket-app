# Walkthrough answers

## 1. How does a reconnecting fan get missed balls?
Every ball has a `seq` that only goes up, assigned inside the database transaction. The client remembers the last
one and reconnects to `/ws?matchId=demo&since=<seq>` (with jittered backoff).

The server then (`hub.js`, `replay`):
1. Adds the socket to the fan-out list **first**, in buffering mode, so live balls are held, not lost.
2. Sends everything after `since`: from a 600-ball memory ring, or from Postgres in pages of 500 if older.
3. Flushes the buffer, skipping anything already sent, and switches to live, with no `await` in between.

Two more safety nets: if Redis drops a message (pub/sub is at-most-once), the hub sees the seq gap and fills it
from Postgres; if a client ever sees a gap, it reconnects. Limit: balls older than the retention window are gone.

## 2. How do you stop the AI inventing stats?
The rule is: **code computes, the model only classifies or rephrases, and its text is checked.**
- **Ask the match:** the model picks one intent from a closed list. It never writes the answer. SQL-loaded balls are
  summed in JavaScript and put into a fixed sentence. Unknown intent, unknown player, future or other-match
  questions get a refusal.
- **Commentary:** the model sees only this ball (no score, no history). `guard.js` rejects numbers not in the ball,
  milestone words, other players, and a "six" or "out" that didn't happen. Rejected text falls back to a template.
- **Summary:** highlights are computed in code; the model's rewrite may only use numbers and names from them.

Honest limits: the model could pick the wrong intent, giving a true answer to a different question. A word check
cannot catch every non-numeric embellishment (for example "through the covers").

## 3. What breaks first at 100,000 fans?
These are estimates. I have only load-tested 500 clients on one machine (p99 23 ms, no gaps).

1. **Fan-out on a node's CPU and network.** A ball message is roughly 0.6 KB. 100k fans is about 60 MB per ball,
   or around 190 Mbit/s at one ball every 2.5 s, sent in bursts. A single Node event loop writing that many sockets
   would miss the 1-second target. Fix: more hub instances (they already share Redis), about 10-20k sockets each
   as a starting point, then measure. Send smaller ball messages.
2. **Chat, possibly before balls.** If 1% of fans post every 10 s, that is 100 messages/s to 100k people. Batching
   (already done, 250 ms) cuts frames but not bytes. Fix: split into rooms or sample.
3. **Reconnect storms** after a deploy or network blip. Jitter and the memory ring help; TLS handshakes still spike.
4. **Database:** the leaderboard sums all predictions after every over, and a single row lock serialises picks in a
   rush before an over. Fix: a Redis sorted set for points, and queue picks with a server-side cutoff.
5. **The single VM** in this deploy is a single point of failure. 100k needs a managed load balancer and database.

## About the live deployment
- Runs on Render free tier with Supabase Postgres, as one instance without Redis.
  The 2-instance Redis setup was tested locally, not on the live link.
- Balls and chat are kept for 2 days because of free database limits.
- AI uses a free Gemini key. When the daily limit is reached, commentary,
  Ask and moderation fall back to built-in rules.

- Live load test with 50 clients (10 reconnecting): no missed balls.
  Delivery p50 450 ms, p99 1437 ms, max 2768 ms, measured from one laptop.

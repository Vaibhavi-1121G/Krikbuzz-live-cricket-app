# Krikbuzz Live

Real-time cricket match centre. Node 22, `ws`, Postgres, Redis, plain HTML/CSS/JS (no build step).

## Run locally (no database or Redis needed)
    npm install
    ADMIN_EMAIL=admin@x.dev ADMIN_PASSWORD=change-me npm start     # http://localhost:3000
    npm test
    npm run loadtest -- http://localhost:3000 50 30

Without `DATABASE_URL` it uses embedded Postgres (PGlite) in `./data`; without `REDIS_URL` pub/sub is in-process.

## Deploy (keep it up until 31 Jan)
Use one small always-on Linux VM (1-2 GB RAM) with Docker. Free tiers are a poor fit: Render's free web
service sleeps when idle, and a simulator writing 24/7 would use up Neon's free compute before the deadline.

1. Copy this folder to the VM. `cp .env.example .env` and fill it in.
2. Open ports 80 and 443.
3. `docker compose up -d --build` starts 2 app instances, Postgres, Redis and Caddy (HTTPS).
4. Check `https://<SITE_ADDRESS>/api/health`, then run the load test from your laptop against that URL.
5. Add a free uptime monitor on `/api/health` so you hear about failures before the judges do.

## Design
- `engine.js`: one transaction per ball locks the match row, inserts the ball, updates state and scores predictions.
  Prediction inserts take the same lock, so nobody can sneak a pick in after an over starts.
- One instance drives the simulator (Postgres advisory lock). If it dies, the other takes over.
- `hub.js`: Redis pub/sub fan-out, gap repair from Postgres, ring buffer for reconnects, slow-client cutoff, batched chat.
- AI: the model never supplies a number the server didn't give it. See WALKTHROUGH.md.

## API notes (choices made where the brief was open; change if your tests expect otherwise)
- `over` is 1-based (first over is 1). Only the next unstarted over accepts picks: locked returns 409, too far ahead 400.
- "3 for the next one" is read as 3 points for the neighbouring bucket.
- Signup/login take `{email, password}` (`username` is accepted as an alias). Signup always creates a fan;
  the admin comes from `ADMIN_EMAIL` / `ADMIN_PASSWORD`.
- `balls?since=N` returns up to 5000 balls plus `hasMore`; without `since`, the latest 120.
- `simulate` body: `{outcome?: dot|single|two|three|four|six|wide|noball|wicket, count?: 1-36}`.
- Balls and chat are deleted after `RETENTION_DAYS` (default 7) so the disk can't fill up. Raise it if you need all history.
- Extra WebSocket messages: `synced`, `commentary`, `chat`, `leaderboard`. Balls are always `type:"ball"`.

## Settings
`BALL_INTERVAL_MS` (2500, capped at 2900), `SIMULATOR=off`, `COMMENTARY_WHEN_IDLE=on`, `LLM_TIMEOUT_MS`.
AI commentary is skipped while nobody is connected (template text is still stored), to save API spend.
With a viewer connected it is about one LLM call per ball, up to ~35,000 a day: check your provider's price and limits.
Without an API key the app still works: template commentary, a strict rule-based Q&A and a word-list moderator.

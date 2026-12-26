# Krikbuzz Live — Architecture

## 1. Overview
Krikbuzz Live is a real-time cricket match centre designed for low-latency ball-by-ball updates, over predictions, leaderboards, batched chat, and grounded AI commentary. It runs on Node 22 with `ws` WebSockets, Postgres, Redis, and a plain HTML/CSS/JS frontend with no build step.

For local development, the app runs without external infrastructure by falling back to embedded Postgres (`PGlite` in `./data`) when `DATABASE_URL` is unset, and in-process pub/sub when `REDIS_URL` is unset.

---

## 2. System Topology

```text
Clients (Browser / ws)
        │
        ▼
  Caddy (HTTPS, ports 80/443)
        │
   ┌────┴────┐
   ▼         ▼
 App #1    App #2   (Node 22 + ws + engine.js + hub.js)
   │         │
   ├────┬────┘
   ▼    ▼
Postgres  Redis (Pub/Sub fan-out)
```

In production (`docker compose up -d --build`), the stack runs **2 app instances**, **Postgres**, **Redis**, and **Caddy** for HTTPS termination.

---

## 3. Core Components

### `engine.js` (Match State & Transactions)
- **Single-transaction ball processing:** Every ball executes inside one database transaction that locks the match row, inserts the ball, updates match state, and scores predictions.
- **Race-free prediction cutoffs:** Prediction inserts acquire the same match-row lock, preventing users from sneaking a pick in after an over starts.
- **Simulator failover:** Only one app instance drives the match simulator at a time using a **Postgres advisory lock**. If the active instance dies, the standby instance acquires the lock and takes over.

### `hub.js` (Real-Time Fan-Out & Delivery)
- **Redis pub/sub fan-out:** Broadcasts real-time events across app instances so connected clients stay synchronized regardless of which instance holds their socket.
- **Reconnect resilience:** Uses a **ring buffer** for fast reconnects and performs **gap repair from Postgres** when clients fall behind.
- **Backpressure & chat batching:** Cuts off slow clients to protect server memory/event-loop latency and batches chat messages to reduce broadcast overhead.

### Grounded AI Commentary
- The LLM never invents numbers or match facts—it only receives structured data supplied by the server.
- To control API costs, AI commentary is skipped while no viewers are connected (template text is still stored). Without an API key, the app degrades gracefully to template commentary, strict rule-based Q&A, and a word-list moderator.
- See `WALKTHROUGH.md` for the full end-to-end flow of grounded commentary.

---

## 4. API & Protocol Design

- **Predictions & Overs:** `over` is 1-based (first over is `1`). Only the next unstarted over accepts picks: locked overs return `409`, and picks too far ahead return `400`. `"3 for the next one"` is interpreted as 3 points for the neighbouring bucket.
- **Auth:** Signup and login accept `{email, password}` (`username` is accepted as an alias). Signup always creates a fan account; the admin account is configured via `ADMIN_EMAIL` / `ADMIN_PASSWORD`.
- **Ball History:** `balls?since=N` returns up to 5,000 balls plus `hasMore`; without `since`, it returns the latest 120 balls.
- **Simulation:** `simulate` accepts `{outcome?: dot|single|two|three|four|six|wide|noball|wicket, count?: 1-36}`.
- **WebSocket Messages:** Core live ball events always use `type: "ball"`. Additional message types include `synced`, `commentary`, `chat`, and `leaderboard`.
- **Retention:** Balls and chat are pruned after `RETENTION_DAYS` (default `7`) to keep disk usage bounded.

---

## 5. Configuration & Deployment Notes

### Key Environment Settings
- `DATABASE_URL` — Postgres connection string (falls back to PGlite in `./data` if unset).
- `REDIS_URL` — Redis connection string (falls back to in-process pub/sub if unset).
- `BALL_INTERVAL_MS` — Default `2500` (capped at `2900`).
- `SIMULATOR` — Set to `off` to disable the built-in simulator.
- `COMMENTARY_WHEN_IDLE` — Set to `on` to generate AI commentary even when no viewers are connected.
- `LLM_TIMEOUT_MS` — Timeout for LLM commentary calls.
- `RETENTION_DAYS` — History retention window (default `7`).
- `ADMIN_EMAIL` / `ADMIN_PASSWORD` — Admin credentials.

### Deployment & Health
- Recommended host: a single always-on Linux VM (1–2 GB RAM) running Docker Compose. Free-tier sleeping web services (like Render's free tier) or usage-capped databases are a poor fit for continuous 24/7 simulation.
- Health check: `GET /api/health` (recommended target for an external uptime monitor).
- Local verification:
  - `npm test`
  - `npm run loadtest -- http://localhost:3000 50 30`
# Krikbuzz Live — Real-Time AI Cricket Match Centre

Mobile-first live cricket match centre with sub-second WebSocket fan-out, gap-free catch-up replay, over predictions & leaderboard, rate-limited AI-moderated chat, strictly grounded AI commentary & Q&A, and one-tap live score sharing.

## Features Covered

### Mandatory

- **M1 Auth & Roles**: Salted `scrypt` password hashing + HS256 JWT Bearer auth. Signup **always** assigns `fan` server-side. `POST /api/matches/:id/simulate` strictly requires `admin`.
- **M2 Live Feed & Scorecard**: Every ball is stored in SQLite (WAL mode) with a monotonically increasing `seq`. Overs count **legal balls only** (wides/no-balls add extras and re-bowl).git remote add origin https://github.com/parmarrita2805-web/krikbuzz-web.git
- **M3 Realtime & Replay**: Native WebSocket hub at `/ws?matchId=<id>&since=<seq>` with single-serialization fan-out (tested with **50 simultaneous clients < 1s**) and an atomic catch-up buffer so reconnecting fans never miss or duplicate a ball.
- **M4 Predictions**: Predict `0-5`, `6-10`, or `11+` runs before an over starts. Enforced server-side lock once the first ball is bowled, `UNIQUE` constraint prevents double predictions, automatic scoring after over completion (`10` exact, `3` adjacent), live WS leaderboard updates.
- **M5 Fan Chat**: Realtime WebSocket chat per match with sliding-window rate limit (`5` messages / `10s` → HTTP `429`) and AI/rule moderation blocking abuse (HTTP `422`).
- **M6 AI Features**:
  - One-line ball commentary generated **asynchronously** from the delivery JSON only (never blocks live ball broadcast).
  - _Ask the Match_ grounded Q&A using a verified JSON fact sheet + **post-generation numeric guardrail** that rejects any number not present in the stored data and refuses out-of-scope questions.
- **M7 Product Quality**: Responsive mobile-first UI, loading/empty/error states, live-region screen-reader updates, keyboard focus styles.

### Good to Have

- **G1 Horizontal WS Scaling**: Built-in Redis pub/sub bus (`server/src/redisBus.js`) + `docker-compose.yml` running **2 backend instances (`api-1`, `api-2`) + Redis + Nginx**.
- **G2 AI Innings Summary**: 3 grounded bullet highlights broadcast automatically when an innings concludes.

### Bonus

- **PWA Offline Scorecard**: `manifest.webmanifest`, `sw.js` network-first scorecard cache + `localStorage` fallback.
- **Wicket Push Notifications**: Opt-in browser/Service Worker notification alerts on wickets.
- **Voice "Ask the Match"**: Built-in Web Speech API microphone button inside the AI panel.
- **Live Score Sharing**: Use the scoreboard's **Share** button to share the match title, batting score, overs, status, target (when available), result (when available), and current page link. Uses the device's native share sheet when supported, with a clipboard fallback; the button shows brief success or error feedback.

---

## Quick Start in VS Code

1. **Open the folder in VS Code**:
   ```bash
   code krikbuzz-live
   ```
2. **Copy env template** (optional — works offline out of the box!):
   ```bash
   cp .env.example .env
   ```
   To enable a live LLM (Gemini, Groq, OpenRouter, or OpenAI), set `AI_PROVIDER` and its API key in `.env`.
3. **Install all dependencies**:
   ```bash
   npm install && npm run install:all
   ```
4. **Run dev mode (API + React Vite)**:
   ```bash
   npm run dev
   ```

   - Frontend: `http://localhost:5173`
   - API / WebSocket: `http://localhost:3001` (`ws://localhost:3001/ws?matchId=demo&since=0`)
5. **Or use VS Code Tasks / F5**:
   - `Terminal → Run Task → Dev: API + Web`
   - `Run and Debug → Debug API Server` or `Debug Unit + Contract Tests`

### Seeded Demo Accounts

| Role  | Email                 | Password     |
| :---- | :-------------------- | :----------- |
| Fan   | `fan@krikbuzz.live`   | `fan12345`   |
| Admin | `admin@krikbuzz.live` | `admin12345` |

---

## Production Single-Server Run

```bash
npm run build
npm start
```

Serves API, WebSocket hub, and the compiled React app together on `http://localhost:3001`.

## Multi-Instance Redis Scaling (G1)

```bash
docker compose up --build
```

Starts Redis, `api-1` (simulator on), `api-2` (simulator off), and Nginx load balancer on `http://localhost:8080`.

## Running Tests

```bash
npm test
```

Runs unit tests (cricket laws, extras, scrypt auth, JWT tampering, hallucination guardrails) and end-to-end contract tests (auth/RBAC, prediction locking/scoring, chat 422/429, grounded Q&A, reconnect replay, and **50 simultaneous WebSocket clients receiving live balls under 1s**).

---

## API Contract Reference

| Endpoint                                 | Description                                                              |
| :--------------------------------------- | :----------------------------------------------------------------------- | ------- | ------- | ------ | ------------------ |
| `GET /api/health`                        | `{ "status": "ok", ... }`                                                |
| `POST /api/auth/signup`                  | `{ email, password, name }` → `{ token, user }` (always role `fan`)      |
| `POST /api/auth/login`                   | `{ email, password }` → `{ token, user }`                                |
| `GET /api/matches`                       | Lists all matches with live scorecards                                   |
| `GET /api/matches/:id/balls?since=<seq>` | Returns `{ balls: [...] }` strictly after `seq`                          |
| `WS /ws?matchId=<id>&since=<seq>`        | Replays missed balls in order, then streams `{ type: "ball", seq, ... }` |
| `POST /api/matches/:id/predictions`      | Auth required. `{ innings, over, bucket }` (`0-5`, `6-10`, `11+`)        |
| `GET /api/matches/:id/leaderboard`       | Ranked fan leaderboard                                                   |
| `POST /api/matches/:id/chat`             | Auth required. `{ text }`. `429` rate limit, `422` moderation block      |
| `POST /api/matches/:id/ask`              | `{ question }` → `{ answer, refused, source }`                           |
| `POST /api/matches/:id/simulate`         | Admin only (`401`/`403` otherwise). `{ action: "step"                    | "burst" | "start" | "stop" | "reset", force? }` |

---

## Walkthrough Prep (Answers to the 3 Key Questions)

1. **How does a reconnecting fan get every missed ball without gaps or duplicates?**
   - Client tracks `lastSeqRef` and reconnects to `/ws?matchId=demo&since=<lastSeq>`.
   - In `server/src/wsHub.js`, the server registers the socket in `catchingUp` mode with a per-client `buffer` _before_ reading SQLite.
   - It queries `SELECT * FROM balls WHERE match_id = ? AND seq > ? ORDER BY seq ASC`, sends every missed ball in order while updating `lastSentSeq`, then drains `buffer` skipping any ball with `seq <= lastSentSeq`, and finally switches to direct live streaming.

2. **How do you stop the AI from inventing stats?**
   - `server/src/scorecard.js` computes every figure deterministically from stored balls into `buildGroundedFacts()`.
   - Out-of-scope topics (weather, umpire, next match, salaries, betting) are rejected immediately before calling the LLM.
   - The LLM runs at `temperature: 0` with _only_ the verified JSON facts and explicit `REFUSE:` instructions.
   - `verifyNumbersAgainstFacts()` in `server/src/ai.js` extracts every number from the LLM's reply and rejects the response if any number does not exist in the JSON fact sheet, falling back to the deterministic engine.

3. **What breaks first at 100,000 concurrent fans?**
   - **Single-process WS file descriptors & RAM**: one Node process hits CPU/GC/FD limits well before 100k sockets → shard across multiple WS gateway instances behind an L4/L7 LB using Redis pub/sub (already wired in `redisBus.js`) or NATS/Kafka.
   - **SQLite write lock & local catch-up queries**: move persistence to Postgres with read replicas for `/balls?since=` and keep a hot Redis Sorted Set / Stream ring buffer of the last ~500 balls per match so reconnect storms hit RAM instead of disk.
   - **In-memory chat rate limiter**: move sliding-window counters to Redis (`INCR` + `EXPIRE` / Lua script) so limits are consistent across instances.
   - **Broadcast thundering herd & payload size**: coalesce/send compact delta payloads (not full scorecard snapshots on every ball), add jitter to client reconnect backoff, and offload static assets to a CDN.
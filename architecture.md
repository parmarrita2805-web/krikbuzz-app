# Krikbuzz Live Architecture

## Overview

Krikbuzz Live is a React single-page application backed by a Node.js/Express API. The API stores match, delivery, user, prediction, chat, and innings-summary data in SQLite. HTTP is used for initial page data and user actions; a WebSocket connection streams live match updates and supports gap-free delivery replay after reconnects.

```mermaid
flowchart LR
    Browser["React client<br/>Vite build / PWA"]
    API["Node.js API<br/>Express + HTTP"]
    WS["WebSocket hub"]
    Sim["Match simulator"]
    Services["Auth · Predictions · AI"]
    DB[("SQLite<br/>WAL")]
    Redis[("Redis Pub/Sub<br/>optional")]

    Browser -->|"HTTP /api/*"| API
    Browser <-->|"/ws · live events & replay"| WS
    API --> WS
    API --> Services
    API --> DB
    Sim --> DB
    Sim --> Services
    Sim --> WS
    WS <-->|"cross-instance broadcasts"| Redis
```

## Repository layout

```text
client/
  src/
    App.jsx                    App shell, navigation, auth, and panels
    api.js                     HTTP client, stored auth, WebSocket URL
    hooks/useMatchStream.js    Initial hydration, live updates, replay, reconnect
    components/                Scoreboard, ball feed, scorecard, chat, AI, predictions
    index.css                  Global styles and responsive design
  public/
    sw.js                      Offline scorecard cache and notification support
    manifest.webmanifest       PWA metadata
server/
  src/
    index.js                   Server composition and startup
    app.js                     HTTP routes, middleware, static app serving
    config.js                  Environment-backed configuration
    db.js                      SQLite schema, seed data, and database setup
    simulator.js               Ball generation and innings/match transitions
    scorecard.js               Cricket calculations and normalized scorecards
    wsHub.js                   WebSocket rooms, replay, and live fan-out
    auth.js                    Passwords, tokens, and authorization middleware
    predictions.js             Prediction lock, scoring, and leaderboard
    ai.js                      Commentary, innings summary, and grounded Q&A
    redisBus.js                Optional cross-instance event distribution
  test/                        Unit and API/WebSocket contract tests
docker-compose.yml             Two API instances, Redis, and Nginx gateway
nginx.conf                     Reverse proxy and load-balancing configuration
```

## Runtime responsibilities

### Client

- `main.jsx` mounts the React application and registers the service worker in production.
- `App.jsx` owns the match page layout, view tabs, sign-in state, wicket notification opt-in, and component composition.
- `useMatchStream` hydrates the interface with HTTP requests, caches the latest scorecard in `localStorage`, and opens the live WebSocket.
- `api.js` adds bearer tokens to authenticated requests and builds the WebSocket URL.
- `ScoreboardHeader` renders the current score and provides client-side sharing. Sharing includes the match title, score, overs, status, target/result when available, and page URL; it uses the Web Share API when possible and clipboard fallback otherwise.
- Other components render the ball feed, scorecard, prediction controls, leaderboard, moderated chat, AI Q&A, innings summary, admin controls, and authentication modal.

### Server

- `index.js` creates the database and domain services, then wires the Express app, simulator, WebSocket hub, and optional Redis bus to the HTTP server.
- `app.js` exposes the REST API, applies CORS and JSON parsing, authenticates requests, and serves the built client when present.
- `db.js` initializes SQLite in WAL mode, creates tables, and seeds the demo match/accounts.
- `scorecard.js` converts persisted deliveries into innings statistics and scorecard payloads.
- `simulator.js` advances the match, persists each delivery, updates predictions, and publishes match events.
- `predictions.js` enforces prediction windows and scores predictions when an over completes.
- `ai.js` produces commentary and innings summaries asynchronously and answers questions against verified match facts.
- `auth.js` implements password hashing, signed authentication tokens, and role checks.

## Live match data flow

1. The client fetches the match scorecard, balls, chat history, and leaderboard through HTTP.
2. The client opens `/ws?matchId=<id>&since=<last-sequence>`.
3. The WebSocket hub registers the client in catch-up mode before querying persisted deliveries after the supplied sequence.
4. It replays missed deliveries in ascending sequence order, drains events buffered during replay without duplicates, and switches the client to live fan-out.
5. The simulator stores each delivery in SQLite, derives an updated scorecard, scores completed-over predictions, and publishes the relevant events.
6. The browser merges events by delivery sequence and updates the scoreboard and panels. Commentary and innings summaries can arrive as separate events after the delivery.
7. If the connection drops, the client reconnects with exponential backoff using its latest sequence. When offline, cached scorecard data remains available.

```mermaid
sequenceDiagram
    participant UI as React client
    participant API as Express API
    participant WS as WebSocket hub
    participant DB as SQLite
    participant Sim as Simulator

    UI->>API: GET match, balls, chat, leaderboard
    API->>DB: Read persisted match data
    API-->>UI: Initial page data
    UI->>WS: Connect with last sequence
    WS->>DB: Read balls after sequence
    WS-->>UI: Ordered replay, then live stream
    Sim->>DB: Persist delivery and match state
    Sim->>WS: Publish ball / scorecard event
    WS-->>UI: Live event
```

## API and event interfaces

### HTTP API

| Area | Routes | Purpose |
| --- | --- | --- |
| Health | `GET /api/health` | Service, WebSocket client, Redis, and AI status |
| Auth | `POST /api/auth/signup`, `POST /api/auth/login`, `GET /api/auth/me` | Account creation, login, and current user |
| Matches | `GET /api/matches`, `GET /api/matches/:id`, `GET /api/matches/:id/balls` | Match list, scorecard, and sequence-based ball history |
| Predictions | `GET/POST /api/matches/:id/predictions`, `GET /api/matches/:id/leaderboard` | User picks and match rankings |
| Chat | `GET/POST /api/matches/:id/chat` | Read and send moderated match chat |
| AI | `POST /api/matches/:id/ask` | Ask a match-grounded question |
| Simulator | `POST /api/matches/:id/simulate` | Admin-only simulator controls |

Authenticated endpoints use a bearer token. Signup assigns the `fan` role server-side; simulator control requires the `admin` role.

### WebSocket

Connect to `/ws?matchId=<id>&since=<seq>`. Server events include the initial `hello` snapshot, replayed/live `ball` updates, `replay_complete`, asynchronous `commentary`, `chat`, `leaderboard`, `innings_summary`, and match `snapshot` events.

## Persistence and scaling

SQLite is the source of truth for match and user data. WAL mode is enabled for concurrent reads and writes. The optional Redis Pub/Sub bus forwards WebSocket events between API instances; each event is broadcast locally and published with its origin instance so it is not broadcast twice by the originating server.

The Docker Compose setup starts Redis, two API instances, a shared SQLite volume, and an Nginx gateway. In this topology, `api-1` runs the match simulator and `api-2` does not. Both instances use the shared database volume.

## Configuration

Runtime settings are read in `server/src/config.js` from environment variables (loaded from `.env` when available). Important settings include:

- `PORT`, `INSTANCE_ID`, `DB_PATH`
- `JWT_SECRET`, `JWT_EXPIRES_IN_SECONDS`
- `REDIS_URL`, `CORS_ORIGIN`
- `SIM_ENABLED`, `SIM_INTERVAL_MS`, `SIM_OVERS_PER_INNINGS`, `SIM_BREAK_MS`
- `AI_PROVIDER`, provider API keys, `AI_MODEL`, `AI_TIMEOUT_MS`
- `CHAT_RATE_LIMIT_MAX`, `CHAT_RATE_LIMIT_WINDOW_MS`

Keep secrets in environment configuration; do not add credentials to this document or source control.

## Build and tests

- `npm run dev` starts the API and Vite development server.
- `npm run build` creates the production client bundle.
- `npm start` starts the server, which serves the built client when available.
- `npm test` runs backend unit and API/WebSocket contract tests.
- `docker compose up --build` starts the multi-instance Redis/Nginx topology.
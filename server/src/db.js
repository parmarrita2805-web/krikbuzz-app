const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const { DatabaseSync } = require('node:sqlite');
const config = require('./config');

// Seeded match lineups (realistic India vs Australia T20 demo match)
const DEMO_TEAMS = {
  teamA: {
    code: 'IND',
    name: 'India',
    color: '#1d4ed8',
    batters: [
      'Rohit Sharma',
      'Shubman Gill',
      'Virat Kohli',
      'Suryakumar Yadav',
      'Hardik Pandya',
      'Rishabh Pant',
      'Ravindra Jadeja',
      'Axar Patel',
      'Jasprit Bumrah',
      'Arshdeep Singh',
      'Kuldeep Yadav',
    ],
    bowlers: [
      'Jasprit Bumrah',
      'Arshdeep Singh',
      'Hardik Pandya',
      'Kuldeep Yadav',
      'Axar Patel',
      'Ravindra Jadeja',
    ],
  },
  teamB: {
    code: 'AUS',
    name: 'Australia',
    color: '#ca8a04',
    batters: [
      'Travis Head',
      'Mitchell Marsh',
      'Steve Smith',
      'Glenn Maxwell',
      'Marcus Stoinis',
      'Tim David',
      'Josh Inglis',
      'Pat Cummins',
      'Mitchell Starc',
      'Adam Zampa',
      'Josh Hazlewood',
    ],
    bowlers: [
      'Mitchell Starc',
      'Pat Cummins',
      'Josh Hazlewood',
      'Adam Zampa',
      'Glenn Maxwell',
      'Marcus Stoinis',
    ],
  },
};

function hashPasswordSync(password) {
  const salt = crypto.randomBytes(16).toString('hex');
  const derived = crypto.scryptSync(password, salt, 64).toString('hex');
  return `${salt}:${derived}`;
}

function createDatabase(dbPath = config.dbPath) {
  if (dbPath !== ':memory:') {
    fs.mkdirSync(path.dirname(dbPath), { recursive: true });
  }

  const db = new DatabaseSync(dbPath);
  db.exec('PRAGMA journal_mode = WAL;');
  db.exec('PRAGMA foreign_keys = ON;');
  db.exec('PRAGMA busy_timeout = 5000;');

  db.exec(`
    CREATE TABLE IF NOT EXISTS users (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      email TEXT NOT NULL UNIQUE COLLATE NOCASE,
      password_hash TEXT NOT NULL,
      name TEXT NOT NULL,
      role TEXT NOT NULL DEFAULT 'fan' CHECK(role IN ('fan', 'admin')),
      created_at TEXT NOT NULL DEFAULT (datetime('now'))
    );

    CREATE TABLE IF NOT EXISTS matches (
      id TEXT PRIMARY KEY,
      title TEXT NOT NULL,
      format TEXT NOT NULL DEFAULT 'T20',
      venue TEXT NOT NULL,
      status TEXT NOT NULL DEFAULT 'live' CHECK(status IN ('upcoming', 'live', 'innings_break', 'completed')),
      team_a_json TEXT NOT NULL,
      team_b_json TEXT NOT NULL,
      max_overs INTEGER NOT NULL DEFAULT 6,
      current_round INTEGER NOT NULL DEFAULT 1,
      current_innings INTEGER NOT NULL DEFAULT 1,
      target INTEGER,
      toss_text TEXT NOT NULL,
      result_text TEXT,
      next_seq INTEGER NOT NULL DEFAULT 1,
      sim_running INTEGER NOT NULL DEFAULT 1,
      updated_at TEXT NOT NULL DEFAULT (datetime('now'))
    );

    CREATE TABLE IF NOT EXISTS balls (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      match_id TEXT NOT NULL REFERENCES matches(id) ON DELETE CASCADE,
      seq INTEGER NOT NULL,
      round INTEGER NOT NULL DEFAULT 1,
      innings INTEGER NOT NULL CHECK(innings IN (1, 2)),
      over_num INTEGER NOT NULL,         -- 0-indexed over (0 = 1st over)
      ball_in_over INTEGER NOT NULL,     -- 1..6 for legal balls; 0 or current legal count for extras
      is_legal INTEGER NOT NULL DEFAULT 1,
      batter TEXT NOT NULL,
      non_striker TEXT NOT NULL,
      bowler TEXT NOT NULL,
      batting_team TEXT NOT NULL,
      bowling_team TEXT NOT NULL,
      runs_batter INTEGER NOT NULL DEFAULT 0,
      extras INTEGER NOT NULL DEFAULT 0,
      extra_type TEXT,                   -- 'WD', 'NB', or NULL
      total_runs INTEGER NOT NULL DEFAULT 0,
      is_wicket INTEGER NOT NULL DEFAULT 0,
      wicket_kind TEXT,
      dismissed_batter TEXT,
      label TEXT NOT NULL,               -- '0','1','2','3','4','6','W','WD','NB'
      commentary TEXT,
      commentary_source TEXT,
      created_at TEXT NOT NULL DEFAULT (datetime('now')),
      UNIQUE(match_id, seq)
    );

    CREATE INDEX IF NOT EXISTS idx_balls_match_seq ON balls(match_id, seq);
    CREATE INDEX IF NOT EXISTS idx_balls_match_round_inn ON balls(match_id, round, innings, over_num);

    CREATE TABLE IF NOT EXISTS predictions (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      match_id TEXT NOT NULL REFERENCES matches(id) ON DELETE CASCADE,
      round INTEGER NOT NULL DEFAULT 1,
      user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      innings INTEGER NOT NULL CHECK(innings IN (1, 2)),
      over_num INTEGER NOT NULL,         -- 1-indexed over matching API contract
      bucket TEXT NOT NULL CHECK(bucket IN ('0-5', '6-10', '11+')),
      actual_runs INTEGER,
      actual_bucket TEXT,
      points_awarded INTEGER,
      status TEXT NOT NULL DEFAULT 'pending' CHECK(status IN ('pending', 'scored')),
      created_at TEXT NOT NULL DEFAULT (datetime('now')),
      UNIQUE(match_id, round, user_id, innings, over_num)
    );

    CREATE INDEX IF NOT EXISTS idx_predictions_match_user ON predictions(match_id, user_id);
    CREATE INDEX IF NOT EXISTS idx_predictions_scoring ON predictions(match_id, round, innings, over_num, status);

    CREATE TABLE IF NOT EXISTS chat_messages (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      match_id TEXT NOT NULL REFERENCES matches(id) ON DELETE CASCADE,
      user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      user_name TEXT NOT NULL,
      user_role TEXT NOT NULL DEFAULT 'fan',
      text TEXT NOT NULL,
      created_at TEXT NOT NULL DEFAULT (datetime('now'))
    );

    CREATE INDEX IF NOT EXISTS idx_chat_match_id ON chat_messages(match_id, id);

    CREATE TABLE IF NOT EXISTS innings_summaries (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      match_id TEXT NOT NULL REFERENCES matches(id) ON DELETE CASCADE,
      round INTEGER NOT NULL DEFAULT 1,
      innings INTEGER NOT NULL,
      batting_team TEXT NOT NULL,
      score_line TEXT NOT NULL,
      highlights_json TEXT NOT NULL,
      source TEXT NOT NULL DEFAULT 'grounded-engine',
      created_at TEXT NOT NULL DEFAULT (datetime('now')),
      UNIQUE(match_id, round, innings)
    );
  `);

  seedDefaults(db);
  return db;
}

function seedDefaults(db) {
  // Seed demo admin & fan accounts if missing
  const findUser = db.prepare('SELECT id FROM users WHERE email = ?');
  const insertUser = db.prepare(
    'INSERT INTO users (email, password_hash, name, role) VALUES (?, ?, ?, ?)'
  );

  if (!findUser.get('admin@krikbuzz.live')) {
    insertUser.run('admin@krikbuzz.live', hashPasswordSync('admin12345'), 'Match Referee', 'admin');
  }
  if (!findUser.get('fan@krikbuzz.live')) {
    insertUser.run('fan@krikbuzz.live', hashPasswordSync('fan12345'), 'Aarav (Fan)', 'fan');
  }

  // Seed the always-live "demo" match required by the contract
  const findMatch = db.prepare('SELECT id FROM matches WHERE id = ?');
  if (!findMatch.get('demo')) {
    db.prepare(`
      INSERT INTO matches (
        id, title, format, venue, status, team_a_json, team_b_json,
        max_overs, current_round, current_innings, toss_text, next_seq, sim_running
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `).run(
      'demo',
      'IND vs AUS · Live T20 Showdown',
      'T20',
      'Wankhede Stadium, Mumbai',
      'live',
      JSON.stringify(DEMO_TEAMS.teamA),
      JSON.stringify(DEMO_TEAMS.teamB),
      config.simOversPerInnings,
      1,
      1,
      'India won the toss and elected to bat first',
      1,
      config.simEnabled ? 1 : 0
    );
  }
}

module.exports = {
  createDatabase,
  hashPasswordSync,
  DEMO_TEAMS,
};

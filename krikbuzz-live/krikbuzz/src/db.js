import { config } from './config.js';

const SCHEMA = `
CREATE TABLE IF NOT EXISTS users(
  id SERIAL PRIMARY KEY, email TEXT UNIQUE NOT NULL, name TEXT NOT NULL,
  pass_hash TEXT NOT NULL, role TEXT NOT NULL DEFAULT 'fan' CHECK (role IN ('fan','admin')),
  created TIMESTAMPTZ NOT NULL DEFAULT now());
CREATE TABLE IF NOT EXISTS match_state(match_id TEXT PRIMARY KEY, state JSONB NOT NULL);
CREATE TABLE IF NOT EXISTS balls(
  match_id TEXT NOT NULL, seq INTEGER NOT NULL, game INTEGER NOT NULL, innings INTEGER NOT NULL,
  over_no INTEGER NOT NULL, data JSONB NOT NULL, commentary TEXT NOT NULL, source TEXT NOT NULL,
  created TIMESTAMPTZ NOT NULL DEFAULT now(), PRIMARY KEY(match_id, seq));
CREATE INDEX IF NOT EXISTS balls_game ON balls(match_id, game, innings, over_no);
CREATE TABLE IF NOT EXISTS predictions(
  user_id INTEGER NOT NULL REFERENCES users(id), match_id TEXT NOT NULL, game INTEGER NOT NULL,
  innings INTEGER NOT NULL, over_no INTEGER NOT NULL, bucket TEXT NOT NULL, points INTEGER,
  created TIMESTAMPTZ NOT NULL DEFAULT now(),
  PRIMARY KEY(user_id, match_id, game, innings, over_no));
CREATE INDEX IF NOT EXISTS predictions_over ON predictions(match_id, game, innings, over_no);
CREATE TABLE IF NOT EXISTS chat(
  id SERIAL PRIMARY KEY, match_id TEXT NOT NULL, user_id INTEGER NOT NULL, name TEXT NOT NULL,
  text TEXT NOT NULL, created TIMESTAMPTZ NOT NULL DEFAULT now());
CREATE TABLE IF NOT EXISTS push_subs(endpoint TEXT PRIMARY KEY, user_id INTEGER NOT NULL, sub JSONB NOT NULL);
CREATE TABLE IF NOT EXISTS meta(k TEXT PRIMARY KEY, v JSONB NOT NULL);
`;

// Postgres when DATABASE_URL is set; otherwise PGlite (embedded Postgres) so dev needs no setup.
export async function openDb() {
  if (config.databaseUrl) {
    const { default: pg } = await import('pg');
    const pool = new pg.Pool({ connectionString: config.databaseUrl, max: 10 });
    pool.on('error', (err) => console.error('pg pool', err.message));
    const boot = await pool.connect();
    try {
      await boot.query('SELECT pg_advisory_lock(7001)');   // two instances may boot together
      await boot.query(SCHEMA);
      await boot.query('SELECT pg_advisory_unlock(7001)');
    } finally { boot.release(); }

    return {
      query: async (sql, p) => (await pool.query(sql, p)).rows,
      async tx(fn) {
        const c = await pool.connect();
        try {
          await c.query('BEGIN');
          const out = await fn(async (sql, p) => (await c.query(sql, p)).rows);
          await c.query('COMMIT');
          return out;
        } catch (err) {
          await c.query('ROLLBACK').catch(() => {});
          throw err;
        } finally { c.release(); }
      },
      // Session advisory lock: exactly one instance drives the simulator; fails over if it dies.
      async leader(onChange) {
        let client = null;
        const attempt = async () => {
          if (client) return;
          let c;
          try {
            c = await pool.connect();
            const { rows } = await c.query('SELECT pg_try_advisory_lock(7002) AS ok');
            if (!rows[0].ok) return c.release();
            client = c;
            c.on('error', () => { client = null; onChange(false); c.release(true); });
            onChange(true);
          } catch (err) { c?.release(true); console.error('leader', err.message); }
        };
        await attempt();
        const timer = setInterval(attempt, 5000);
        return () => { clearInterval(timer); client?.release(true); client = null; };
      },
      close: () => pool.end(),
    };
  }

  const { PGlite } = await import('@electric-sql/pglite');
  const db = new PGlite(config.pgliteDir === 'memory' ? undefined : config.pgliteDir);
  await db.exec(SCHEMA);
  return {
    query: async (sql, p) => (await db.query(sql, p)).rows,
    tx: (fn) => db.transaction((t) => fn(async (sql, p) => (await t.query(sql, p)).rows)),
    async leader(onChange) { onChange(true); return () => {}; },
    close: () => db.close(),
  };
}

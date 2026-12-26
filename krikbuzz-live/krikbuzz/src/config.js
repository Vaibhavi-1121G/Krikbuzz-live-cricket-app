import { randomBytes } from 'node:crypto';
const e = process.env;
const num = (v, d) => (v === undefined || v === '' ? d : Number(v));

if (e.NODE_ENV === 'production' && (!e.JWT_SECRET || !e.DATABASE_URL)) {
  throw new Error('JWT_SECRET and DATABASE_URL are required in production');
}

export const config = {
  port: num(e.PORT, 3000),
  databaseUrl: e.DATABASE_URL || '',
  pgliteDir: e.PGLITE_DIR || './data',          // local dev only; 'memory' for tests
  redisUrl: e.REDIS_URL || '',
  jwtSecret: e.JWT_SECRET || randomBytes(32).toString('hex'),
  adminEmail: (e.ADMIN_EMAIL || '').toLowerCase(),
  adminPassword: e.ADMIN_PASSWORD || '',
  // Must stay <= 3000 (contract: at least one ball every 3 seconds).
  ballIntervalMs: Math.min(num(e.BALL_INTERVAL_MS, 2500), 2900),
  simulator: e.SIMULATOR !== 'off',
  retentionDays: num(e.RETENTION_DAYS, 7),
  llm: {
    provider: e.LLM_PROVIDER || (e.ANTHROPIC_API_KEY ? 'anthropic' : e.LLM_API_KEY ? 'openai' : 'none'),
    apiKey: e.ANTHROPIC_API_KEY || e.LLM_API_KEY || '',
    baseUrl: e.LLM_BASE_URL || '',
    model: e.LLM_MODEL || (e.ANTHROPIC_API_KEY ? 'claude-haiku-5-5' : ''),
    timeoutMs: num(e.LLM_TIMEOUT_MS, 4000),
  },
  // Spend control: skip AI commentary when nobody is watching (template text is still stored).
  commentaryWhenIdle: e.COMMENTARY_WHEN_IDLE === 'on',
};

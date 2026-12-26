// Pub/sub + rate limiting. Redis when REDIS_URL is set (needed for 2+ instances), else in-process.
import { EventEmitter } from 'node:events';
import { config } from './config.js';

export async function openBus() {
  if (!config.redisUrl) {
    const em = new EventEmitter();
    const hits = new Map();
    return {
      publish: async (msg) => { setImmediate(() => em.emit('m', structuredClone(msg))); },
      subscribe: async (fn) => { em.on('m', fn); },
      async allow(key, limit, windowMs) {
        const now = Date.now();
        const list = (hits.get(key) || []).filter((t) => now - t < windowMs);
        const ok = list.length < limit;
        if (ok) list.push(now);
        hits.set(key, list);
        return ok;
      },
      async presence(n) { this.watching = n > 0; }, async anyoneWatching() { return !!this.watching; },
      close: async () => em.removeAllListeners(),
    };
  }
  const { default: Redis } = await import('ioredis');
  const pub = new Redis(config.redisUrl, { maxRetriesPerRequest: 2 });
  const sub = new Redis(config.redisUrl);
  for (const r of [pub, sub]) r.on('error', (e) => console.error('redis', e.message));
  // Sliding window, atomic in Lua so the limit holds across instances.
  pub.defineCommand('slide', { numberOfKeys: 1, lua: `
    redis.call('ZREMRANGEBYSCORE', KEYS[1], 0, ARGV[1]-ARGV[3])
    if redis.call('ZCARD', KEYS[1]) >= tonumber(ARGV[2]) then return 0 end
    redis.call('ZADD', KEYS[1], ARGV[1], ARGV[4])
    redis.call('PEXPIRE', KEYS[1], ARGV[3])
    return 1` });
  return {
    publish: (msg) => pub.publish('kb', JSON.stringify(msg)),
    async subscribe(fn) {
      await sub.subscribe('kb');
      sub.on('message', (_c, raw) => fn(JSON.parse(raw)));
    },
    allow: async (key, limit, windowMs) =>
      (await pub.slide(`rl:${key}`, Date.now(), limit, windowMs, `${Date.now()}-${Math.random()}`)) === 1,
    presence: (n) => (n > 0 ? pub.set('kb:watching', 1, 'EX', 15) : null),
    anyoneWatching: async () => (await pub.exists('kb:watching')) === 1,
    close: async () => { pub.disconnect(); sub.disconnect(); },
  };
}

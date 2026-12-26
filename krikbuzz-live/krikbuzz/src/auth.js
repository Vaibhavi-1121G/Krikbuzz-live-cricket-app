import { scrypt, randomBytes, timingSafeEqual, createHmac } from 'node:crypto';
import { promisify } from 'node:util';
import { config } from './config.js';

const kdf = promisify(scrypt);
const b64 = (o) => Buffer.from(JSON.stringify(o)).toString('base64url');
const mac = (s) => createHmac('sha256', config.jwtSecret).update(s).digest('base64url');

export async function hashPassword(pw) {
  const salt = randomBytes(16);
  return `${salt.toString('hex')}:${(await kdf(pw, salt, 32)).toString('hex')}`;
}
export async function checkPassword(pw, stored) {
  const [salt, hash] = stored.split(':');
  return timingSafeEqual(await kdf(pw, Buffer.from(salt, 'hex'), 32), Buffer.from(hash, 'hex'));
}
export function sign(uid, ttl = 60 * 60 * 24 * 45) {
  const body = `${b64({ alg: 'HS256', typ: 'JWT' })}.${b64({ sub: uid, exp: Math.floor(Date.now() / 1000) + ttl })}`;
  return `${body}.${mac(body)}`;
}
export function verify(token) {
  const [h, p, s] = String(token).split('.');
  if (!s) return null;
  const good = Buffer.from(mac(`${h}.${p}`)), got = Buffer.from(s);
  if (good.length !== got.length || !timingSafeEqual(good, got)) return null;
  const c = JSON.parse(Buffer.from(p, 'base64url'));
  return c.exp > Date.now() / 1000 ? c : null;
}

export async function seedAdmin(db) {
  if (!config.adminEmail || !config.adminPassword) return;
  await db.query(`INSERT INTO users(email,name,pass_hash,role) VALUES($1,'Admin',$2,'admin')
    ON CONFLICT (email) DO UPDATE SET role='admin', pass_hash=$2`,
    [config.adminEmail, await hashPassword(config.adminPassword)]);
}

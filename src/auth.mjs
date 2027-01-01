// The optional password. Without one, everybody who gets past the host check is in.
import { createHmac, randomBytes, scryptSync, timingSafeEqual } from 'node:crypto';
import { AppError } from './errors.mjs';

const COOKIE = 'slab_session', SESSION_MS = 30 * 24 * 60 * 60_000;
const PER_IP = { max: 8, ms: 15 * 60_000 }, OVERALL = { max: 60, ms: 60 * 60_000 };

export function createAuth({ password = '', now = Date.now } = {}) {
  if (!password) return { required: false, signedIn: () => true };

  // Salt, signing key and sessions live in memory only: a restart signs everybody out.
  const salt = randomBytes(16), secret = randomBytes(32), hash = (s) => scryptSync(s, salt, 32), expected = hash(password);
  const sign = (id) => createHmac('sha256', secret).update(id).digest('base64url');
  const sessions = new Map(); // id → when it ends
  let failures = []; // { ip, at }, never longer than OVERALL.max

  const cookie = (value, seconds, secure) => `${COOKIE}=${value}; Path=/; Max-Age=${seconds}; HttpOnly; SameSite=Strict${secure ? '; Secure' : ''}`;
  /** The session a request carries, or null. */
  function sessionOf(req) {
    const m = /(?:^|;\s*)slab_session=([\w-]+)\.([\w-]+)(?:;|$)/.exec(req.headers.cookie ?? ''); if (!m) return null;
    const given = Buffer.from(m[2]), good = Buffer.from(sign(m[1]));
    return given.length === good.length && timingSafeEqual(given, good) && sessions.get(m[1]) > now() ? m[1] : null;
  }
  return {
    required: true,
    signedIn: (req) => sessionOf(req) !== null,
    /** Returns the Set-Cookie value. Every wrong try counts, against its address and against all of them together. */
    login(given, ip, secure) {
      const t = now();
      failures = failures.filter((f) => t - f.at < OVERALL.ms);
      if (failures.length >= OVERALL.max || failures.filter((f) => f.ip === ip && t - f.at < PER_IP.ms).length >= PER_IP.max) throw new AppError(429, 'Too many wrong passwords. Wait a while, then try again.', 'too_many_tries');
      if (typeof given !== 'string' || !timingSafeEqual(hash(given), expected)) { failures.push({ ip, at: t }); throw new AppError(401, 'That password is not right.', 'bad_password'); }
      failures = failures.filter((f) => f.ip !== ip);
      for (const [id, end] of sessions) if (end <= t) sessions.delete(id);
      const id = randomBytes(24).toString('base64url');
      sessions.set(id, t + SESSION_MS);
      return cookie(`${id}.${sign(id)}`, SESSION_MS / 1000, secure);
    },
    logout(req, secure) { sessions.delete(sessionOf(req)); return cookie('', 0, secure); },
  };
}

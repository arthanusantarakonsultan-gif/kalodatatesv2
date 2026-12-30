import crypto from 'node:crypto';
import type { Request, Response, NextFunction } from 'express';
import type { UserRole } from '../src/types';

export interface SessionTokenPayload {
  sub: string;
  role: UserRole;
  tv: number;
  iat: number;
  exp: number;
}

const EPHEMERAL_SIGNING_KEY = crypto.randomBytes(32).toString('hex');

export function getSigningSecret(): string {
  const envSecret = process.env.SESSION_SIGNING_SECRET?.trim();
  if (envSecret && envSecret.length >= 16) return envSecret;
  return EPHEMERAL_SIGNING_KEY;
}

export function getEnvAdminKey(): string {
  return (process.env.ADMIN_SECRET_KEY ?? '').trim();
}

export function hashSecret(plain: string): string {
  const salt = crypto.randomBytes(16).toString('hex');
  const derived = crypto.scryptSync(plain.trim(), salt, 64).toString('hex');
  return `${salt}:${derived}`;
}

export function verifyHashedSecret(plain: string, storedHash: string | null | undefined): boolean {
  if (!storedHash || !storedHash.includes(':')) return false;
  const [salt, keyHex] = storedHash.split(':');
  if (!salt || !keyHex) return false;
  try {
    const derived = crypto.scryptSync(plain.trim(), salt, 64);
    const expected = Buffer.from(keyHex, 'hex');
    if (derived.length !== expected.length) return false;
    return crypto.timingSafeEqual(derived, expected);
  } catch {
    return false;
  }
}

export function timingSafeEqualString(a: string, b: string): boolean {
  const ha = crypto.createHash('sha256').update(a).digest();
  const hb = crypto.createHash('sha256').update(b).digest();
  return crypto.timingSafeEqual(ha, hb);
}

export function fingerprintSecretKey(plain: string): string {
  return crypto
    .createHmac('sha256', getSigningSecret())
    .update(`key-fp:${plain.trim().toUpperCase()}`)
    .digest('hex');
}

export function maskSecretKey(plain: string): string {
  const s = plain.trim();
  if (s.length <= 8) return `${s.slice(0, 2)}••••`;
  return `${s.slice(0, 6)}••••${s.slice(-4)}`;
}

// AES-256-GCM key vault so Admin can inspect/copy generated client keys
function vaultKey(): Buffer {
  return crypto.createHash('sha256').update(`key-vault:${getSigningSecret()}`).digest();
}

export function sealSecret(plain: string): string {
  const iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv('aes-256-gcm', vaultKey(), iv);
  const data = Buffer.concat([cipher.update(plain.trim(), 'utf8'), cipher.final()]);
  return [iv, cipher.getAuthTag(), data].map((b) => b.toString('base64')).join('.');
}

export function openSecret(sealed: string | null | undefined): string | null {
  if (!sealed) return null;
  try {
    const parts = sealed.split('.').map((s) => Buffer.from(s, 'base64'));
    if (parts.length !== 3) return null;
    const [iv, tag, data] = parts;
    const decipher = crypto.createDecipheriv('aes-256-gcm', vaultKey(), iv, { authTagLength: 16 });
    decipher.setAuthTag(tag);
    return Buffer.concat([decipher.update(data), decipher.final()]).toString('utf8');
  } catch {
    return null;
  }
}

export function signSessionToken(sub: string, role: UserRole, tv: number, ttlSeconds = 60 * 60 * 24 * 7): string {
  const now = Math.floor(Date.now() / 1000);
  const payload: SessionTokenPayload = {
    sub,
    role,
    tv,
    iat: now,
    exp: now + ttlSeconds,
  };
  const body = Buffer.from(JSON.stringify(payload)).toString('base64url');
  const sig = crypto.createHmac('sha256', getSigningSecret()).update(body).digest('base64url');
  return `${body}.${sig}`;
}

export function verifySessionToken(token: string): SessionTokenPayload | null {
  const parts = token.split('.');
  if (parts.length !== 2) return null;
  const [body, sig] = parts;
  const expectedSig = crypto.createHmac('sha256', getSigningSecret()).update(body).digest('base64url');
  if (!timingSafeEqualString(sig, expectedSig)) return null;
  try {
    const payload = JSON.parse(Buffer.from(body, 'base64url').toString('utf8')) as SessionTokenPayload;
    if (!payload.sub || !payload.role || typeof payload.exp !== 'number') return null;
    if (payload.exp < Math.floor(Date.now() / 1000)) return null;
    return payload;
  } catch {
    return null;
  }
}

export function extractBearerToken(req: Request): string | null {
  const auth = req.headers.authorization;
  if (typeof auth === 'string' && auth.startsWith('Bearer ')) {
    const token = auth.slice(7).trim();
    if (token) return token;
  }
  // Support SSE EventSource via short-lived query token only on /api/sync/stream
  if (req.path === '/stream' && typeof req.query.token === 'string' && req.query.token.trim()) {
    return req.query.token.trim();
  }
  return null;
}

export function extractMediaToken(req: Request): string | null {
  const auth = req.headers.authorization;
  if (typeof auth === 'string' && auth.startsWith('Bearer ')) {
    const token = auth.slice(7).trim();
    if (token) return token;
  }
  if (typeof req.query.token === 'string' && req.query.token.trim()) {
    return req.query.token.trim();
  }
  return null;
}

// Sliding window rate limiter
const rateBuckets = new Map<string, number[]>();

export function checkRateLimit(bucketKey: string, maxRequests: number, windowMs: number): { allowed: boolean; retryAfterSeconds: number } {
  const now = Date.now();
  const cutoff = now - windowMs;
  const hits = (rateBuckets.get(bucketKey) ?? []).filter((ts) => ts > cutoff);
  if (hits.length >= maxRequests) {
    const oldest = hits[0] ?? now;
    rateBuckets.set(bucketKey, hits);
    return { allowed: false, retryAfterSeconds: Math.max(1, Math.ceil((oldest + windowMs - now) / 1000)) };
  }
  hits.push(now);
  rateBuckets.set(bucketKey, hits);
  if (rateBuckets.size > 2000) {
    for (const [k, list] of rateBuckets.entries()) {
      const pruned = list.filter((ts) => ts > cutoff);
      if (pruned.length === 0) rateBuckets.delete(k);
      else rateBuckets.set(k, pruned);
    }
  }
  return { allowed: true, retryAfterSeconds: 0 };
}

export function getClientIp(req: Request): string {
  const xff = req.headers['x-forwarded-for'];
  if (typeof xff === 'string' && xff.trim()) {
    const parts = xff.split(',').map((s) => s.trim()).filter(Boolean);
    if (parts.length > 0) return parts[parts.length - 1].slice(0, 64);
  }
  return (req.socket?.remoteAddress || 'local').slice(0, 64);
}

export function generateClientSecretKey(plan = 'PRO'): string {
  const prefix = plan.replace(/[^A-Za-z]/g, '').slice(0, 3).toUpperCase() || 'PRO';
  const seg = () => crypto.randomBytes(2).toString('hex').toUpperCase();
  return `LD-${prefix}-${seg()}-${seg()}`;
}

export function noStoreMiddleware(_req: Request, res: Response, next: NextFunction): void {
  res.setHeader('Cache-Control', 'no-store, no-cache, must-revalidate');
  next();
}

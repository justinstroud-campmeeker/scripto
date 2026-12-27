// Passwords, session tokens and the admin key. WebCrypto only.

const enc = new TextEncoder();

export function toBase64url(bytes) {
  let s = '';
  for (const b of bytes) s += String.fromCharCode(b);
  return btoa(s).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

export function fromBase64url(text) {
  const b64 = text.replace(/-/g, '+').replace(/_/g, '/');
  const padded = b64 + '='.repeat((4 - (b64.length % 4)) % 4);
  return Uint8Array.from(atob(padded), (c) => c.charCodeAt(0));
}

/** A script id: 128 random bits, 22 URL-safe characters. */
export const randomId = () => toBase64url(crypto.getRandomValues(new Uint8Array(16)));
export const ID_PATTERN = /^[A-Za-z0-9_-]{22}$/;

/** Constant-time comparison of two byte arrays. */
export function sameBytes(a, b) {
  if (a.length !== b.length) return false;
  if (typeof crypto.subtle.timingSafeEqual === 'function') return crypto.subtle.timingSafeEqual(a, b);
  let diff = 0;
  for (let i = 0; i < a.length; i++) diff |= a[i] ^ b[i];
  return diff === 0;
}

// ------------------------------------------------------------- passwords --

async function pbkdf2(password, salt, iterations) {
  const key = await crypto.subtle.importKey('raw', enc.encode(password), 'PBKDF2', false, ['deriveBits']);
  const bits = await crypto.subtle.deriveBits({ name: 'PBKDF2', hash: 'SHA-256', salt, iterations }, key, 256);
  return new Uint8Array(bits);
}

/** What a script stores for its password. The iteration count is stored so it can be raised later. */
export async function hashPassword(password, iterations) {
  const salt = crypto.getRandomValues(new Uint8Array(16));
  const hash = await pbkdf2(password, salt, iterations);
  return { alg: 'pbkdf2-sha256', iterations, salt: toBase64url(salt), hash: toBase64url(hash) };
}

export async function verifyPassword(password, record) {
  if (!record || record.alg !== 'pbkdf2-sha256') return false;
  const hash = await pbkdf2(password, fromBase64url(record.salt), record.iterations);
  return sameBytes(hash, fromBase64url(record.hash));
}

export const MIN_PASSWORD = 10;
export const MAX_PASSWORD = 200;

export function checkPasswordRules(password) {
  if (typeof password !== 'string') return 'A password is required.';
  if (password.length < MIN_PASSWORD) return `The password needs at least ${MIN_PASSWORD} characters.`;
  if (password.length > MAX_PASSWORD) return `The password can have at most ${MAX_PASSWORD} characters.`;
  return null;
}

// -------------------------------------------------------------- sessions --

export const SESSION_SECONDS = 30 * 24 * 60 * 60;

async function hmacKey(secret) {
  return crypto.subtle.importKey('raw', enc.encode(secret), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign', 'verify']);
}

/** A signed token for one script: { s: script id, v: password version, e: expiry in seconds }. */
export async function signSession(secret, scriptId, passwordVersion, nowMs = Date.now()) {
  const payload = { s: scriptId, v: passwordVersion, e: Math.floor(nowMs / 1000) + SESSION_SECONDS };
  const body = toBase64url(enc.encode(JSON.stringify(payload)));
  const sig = new Uint8Array(await crypto.subtle.sign('HMAC', await hmacKey(secret), enc.encode(body)));
  return `${body}.${toBase64url(sig)}`;
}

/** The token's payload, if it's signed by us, unexpired and for this script. Otherwise null. */
export async function verifySession(secret, token, scriptId, nowMs = Date.now()) {
  if (typeof token !== 'string') return null;
  const dot = token.indexOf('.');
  if (dot < 1) return null;
  const body = token.slice(0, dot);
  try {
    const ok = await crypto.subtle.verify('HMAC', await hmacKey(secret), fromBase64url(token.slice(dot + 1)), enc.encode(body));
    if (!ok) return null;
    const payload = JSON.parse(new TextDecoder().decode(fromBase64url(body)));
    if (payload.s !== scriptId || !Number.isInteger(payload.v) || !(payload.e > nowMs / 1000)) return null;
    return payload;
  } catch {
    return null;
  }
}

export const SESSION_COOKIE = 'scripto_session';

export function sessionCookie(scriptId, token) {
  return `${SESSION_COOKIE}=${token}; Path=/api/s/${scriptId}/; Max-Age=${SESSION_SECONDS}; HttpOnly; Secure; SameSite=Strict`;
}

export function clearSessionCookie(scriptId) {
  return `${SESSION_COOKIE}=; Path=/api/s/${scriptId}/; Max-Age=0; HttpOnly; Secure; SameSite=Strict`;
}

export function readCookie(request, name) {
  const header = request.headers.get('Cookie') || '';
  for (const part of header.split(';')) {
    const eq = part.indexOf('=');
    if (eq > 0 && part.slice(0, eq).trim() === name) return part.slice(eq + 1).trim();
  }
  return null;
}

// ------------------------------------------------------------- admin key --

/** Whether the request carries the admin key ("Authorization: Bearer <key>"). */
export async function isAdmin(request, adminKey) {
  if (typeof adminKey !== 'string' || adminKey.length < 16) return false;
  const header = request.headers.get('Authorization') || '';
  if (!header.startsWith('Bearer ')) return false;
  const digest = async (s) => new Uint8Array(await crypto.subtle.digest('SHA-256', enc.encode(s)));
  return sameBytes(await digest(header.slice(7)), await digest(adminKey));
}

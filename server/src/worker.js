// Scripto online: serves the web app and the collaboration API. See docs/collaboration-design.md §4.
//
//   GET  /s/:id                         → redirect to /?s=:id (the app opens the script)
//   POST /api/scripts                   admin   create a shared script
//   GET  /api/scripts                   admin   list shared scripts
//   POST /api/s/:id/login               anyone  password (or the admin key) → session cookie
//   GET  /api/s/:id/session             cookie  is my session still good?
//   GET  /api/s/:id/ws                  cookie  WebSocket: sync and presence
//   GET  /api/s/:id/export              cookie  the script as a .scripto file (unless turned off)
//   POST /api/s/:id/logout              anyone  forget the session cookie
//   POST /api/s/:id/password            admin   change the password; signs everyone out
//   POST /api/s/:id/settings            admin   { allowDownload }
//   GET  /api/s/:id/status              admin   title, last change, who's connected
//   GET  /api/s/:id/snapshots           admin   daily snapshots
//   POST /api/s/:id/restore             admin   { snapshot } bring one back
//   GET  /api/s/:id/activity            admin   the activity log, newest first
//   DELETE /api/s/:id                   admin   stop sharing: delete it
//
// Everything else is the web app, from ../src.

import {
  ID_PATTERN, randomId, hashPassword, checkPasswordRules, signSession, verifySession, sessionCookie,
  clearSessionCookie, readCookie, isAdmin, fromBase64url, SESSION_COOKIE,
} from './auth.js';
import { HttpError, json, errorResponse, readJson, withServerTime } from './http.js';

export { ScriptRoom } from './room.js';
export { Registry } from './registry.js';

const MAX_PROJECT_BYTES = 1024 * 1024;

export default {
  async fetch(request, env) {
    const url = new URL(request.url);
    const share = url.pathname.match(/^\/s\/([^/]+)\/?$/);
    if (share && ID_PATTERN.test(share[1])) {
      return Response.redirect(`${url.origin}/?s=${share[1]}`, 302);
    }
    if (!url.pathname.startsWith('/api/')) return env.ASSETS.fetch(request);
    try {
      return withServerTime(await api(request, env, url));
    } catch (err) {
      if (err instanceof HttpError) return withServerTime(errorResponse(err));
      console.error(err);
      return withServerTime(json({ error: 'Something went wrong on the server.' }, 500));
    }
  },
};

async function api(request, env, url) {
  const method = request.method;
  if (url.pathname === '/api/time') return json({ now: Date.now() });

  if (url.pathname === '/api/scripts') {
    await requireAdmin(request, env);
    if (method === 'POST') return createScript(request, env, url);
    if (method === 'GET') return listScripts(env, url);
    throw new HttpError(405, 'Use GET or POST.');
  }

  const m = url.pathname.match(/^\/api\/s\/([^/]+)(?:\/([a-z]+))?\/?$/);
  if (!m || !ID_PATTERN.test(m[1])) throw new HttpError(404, 'Not found.');
  const [, id, action = ''] = m;
  const room = roomFor(env, id);
  const route = `${method} ${action}`;

  switch (route) {
    case 'POST login': {
      sameOrigin(request, url);
      const body = await readJson(request);
      // The admin key opens any script without its password (which isn't stored anywhere).
      if (await isAdmin(request, env.ADMIN_KEY)) {
        const version = await room.adminSession();
        if (version == null) throw new HttpError(404, 'This script isn’t shared, or the link is wrong.');
        const token = await signSession(sessionSecret(env), id, version);
        return json({ ok: true }, 200, { 'Set-Cookie': sessionCookie(id, token) });
      }
      const result = await room.login(body.password);
      if (result.missing) throw new HttpError(404, 'This script isn’t shared, or the link is wrong.');
      if (result.limited) {
        throw new HttpError(429, 'Too many wrong passwords. Try again later.', { 'Retry-After': String(result.retryAfter) });
      }
      if (!result.ok) throw new HttpError(401, 'That password isn’t right.');
      const token = await signSession(sessionSecret(env), id, result.passwordVersion);
      return json({ ok: true }, 200, { 'Set-Cookie': sessionCookie(id, token) });
    }
    case 'POST logout':
      sameOrigin(request, url);
      return json({ ok: true }, 200, { 'Set-Cookie': clearSessionCookie(id) });
    case 'GET session': {
      const session = await currentSession(request, env, id, room);
      return json({ ok: Boolean(session) });
    }
    case 'GET ws': {
      if (request.headers.get('Upgrade') !== 'websocket') throw new HttpError(426, 'Expected a WebSocket.');
      sameOrigin(request, url, { required: true });
      const session = await currentSession(request, env, id, room);
      if (!session) throw new HttpError(401, 'Sign in again.');
      const headers = new Headers(request.headers);
      headers.set('X-Scripto-Password-Version', String(session.v));
      return room.fetch(new Request(request, { headers }));
    }
    case 'GET export': {
      const admin = await isAdmin(request, env.ADMIN_KEY);
      if (!admin) {
        const session = await currentSession(request, env, id, room);
        if (!session) throw new HttpError(401, 'Sign in again.');
        const status = await room.status();
        if (!status.allowDownload) throw new HttpError(403, 'Downloads are turned off for this script.');
      }
      const project = await room.exportProject();
      if (!project) throw new HttpError(404, 'Not found.');
      const name = `${(project.series?.title || 'Scripto').replace(/[\\/:*?"<>|\r\n]+/g, '').trim() || 'Scripto'}.scripto`;
      return new Response(JSON.stringify(project, null, 2), {
        headers: {
          'Content-Type': 'application/json; charset=utf-8',
          'Content-Disposition': `attachment; filename*=UTF-8''${encodeURIComponent(name)}`,
          'Cache-Control': 'no-store',
        },
      });
    }
    default:
      break;
  }

  // Everything else is for the admin.
  await requireAdmin(request, env);
  if (!(await room.exists())) throw new HttpError(404, 'Not found.');
  switch (route) {
    case 'GET status':
      return json({ id, url: shareUrl(url, id), ...(await room.status()) });
    case 'POST password': {
      const { password } = await readJson(request);
      const problem = checkPasswordRules(password);
      if (problem) throw new HttpError(400, problem);
      await room.setPassword(await hashPassword(password, iterations(env)));
      return json({ ok: true });
    }
    case 'POST settings':
      await room.setSettings(await readJson(request));
      return json({ ok: true, ...(await room.status()) });
    case 'GET snapshots':
      return json({ snapshots: await room.listSnapshots() });
    case 'GET activity':
      return json({ activity: await room.listActivity(Number(url.searchParams.get('limit')) || 200) });
    case 'POST restore': {
      const { snapshot } = await readJson(request);
      if (!(await room.restore(Number(snapshot)))) throw new HttpError(404, 'No such snapshot.');
      return json({ ok: true });
    }
    case 'DELETE ':
      await room.destroy();
      await registry(env).remove(id);
      return json({ ok: true });
    default:
      throw new HttpError(404, 'Not found.');
  }
}

async function createScript(request, env, url) {
  const body = await readJson(request, Math.ceil(MAX_PROJECT_BYTES * 1.4));
  const problem = checkPasswordRules(body.password);
  if (problem) throw new HttpError(400, problem);
  let update;
  try {
    update = fromBase64url(String(body.update || ''));
  } catch {
    throw new HttpError(400, 'The project must be a Yjs update, in base64url.');
  }
  if (!update.length || update.length > MAX_PROJECT_BYTES) throw new HttpError(400, 'The project is empty or too large.');
  const id = randomId();
  const room = roomFor(env, id);
  const result = await room.init({ password: await hashPassword(body.password, iterations(env)), update });
  if (result.error) throw new HttpError(400, `That project couldn’t be shared: ${result.error}`);
  await registry(env).add(id, Date.now());
  return json({ id, url: shareUrl(url, id) }, 201);
}

async function listScripts(env, url) {
  const rows = await registry(env).list();
  const scripts = await Promise.all(
    rows.map(async ({ id }) => {
      const status = await roomFor(env, id).status();
      return status && { id, url: shareUrl(url, id), ...status };
    }),
  );
  return json({ scripts: scripts.filter(Boolean) });
}

// ------------------------------------------------------------- helpers --

const roomFor = (env, id) => env.ROOMS.get(env.ROOMS.idFromName(id));
const registry = (env) => env.REGISTRY.get(env.REGISTRY.idFromName('registry'));
const shareUrl = (url, id) => `${url.origin}/s/${id}`;

/** The key that signs session cookies. Without a real one, no sessions at all. */
function sessionSecret(env) {
  const secret = env.SESSION_SECRET;
  if (typeof secret !== 'string' || secret.length < 32) {
    throw new HttpError(503, 'The server isn’t set up yet: SESSION_SECRET is missing.');
  }
  return secret;
}

function iterations(env) {
  const n = Number(env.PBKDF2_ITERATIONS);
  return Number.isInteger(n) && n >= 1000 && n <= 100_000 ? n : 100_000;
}

async function requireAdmin(request, env) {
  if (!(await isAdmin(request, env.ADMIN_KEY))) throw new HttpError(401, 'This needs the admin key.');
}

/** The session in this request's cookie, if it's valid and its password is still current. */
async function currentSession(request, env, id, room) {
  const session = await verifySession(sessionSecret(env), readCookie(request, SESSION_COOKIE), id);
  if (!session) return null;
  return (await room.sessionValid(session.v)) ? session : null;
}

/**
 * Refuse cross-site requests. Cookies are SameSite=Strict already; this also covers WebSockets,
 * which browsers open cross-site with an Origin header.
 */
function sameOrigin(request, url, { required = false } = {}) {
  const origin = request.headers.get('Origin');
  if (!origin ? required : origin !== url.origin) throw new HttpError(403, 'Cross-site requests aren’t allowed.');
}

// One shared script: its Yjs document, password, sessions and connected people.
//
// Storage (the Durable Object's SQLite database), created by init(), so an id nobody shared
// never gets any storage:
//   meta       key/value: created, updated, password (JSON), passwordVersion, dirty, allowDownload
//   updates    Yjs updates since the last compaction, applied in order on load
//   snapshots  daily copies of the project as plain JSON, kept 30 days
//   failures   times of recent wrong passwords, for the rate limit
//   activity   who visited and what the admin did, kept 30 days and at most ACTIVITY_MAX rows
//
// The activity log is cheap on storage writes: a visit is one row when someone joins and one
// when they leave (with how many changes they sent, counted in the socket's attachment rather
// than written per change), and a reconnect within a couple of minutes continues the visit.
//
// The sync protocol is y-protocols' (sync and awareness messages), so a standard Yjs WebSocket
// provider can talk to it. WebSockets use the Hibernation API: between messages the object can
// be evicted from memory, and is rebuilt from storage on the next message.

import { DurableObject } from 'cloudflare:workers';
import * as Y from '../../src/vendor/yjs.mjs';
import { readProject, ProjectBinding } from '../../src/js/collab/binding.js';
import { verifyPassword } from './auth.js';

const { syncProtocol, encoding, decoding } = Y;

const MESSAGE_SYNC = 0;
const MESSAGE_AWARENESS = 1;

const COMPACT_AFTER = 500; // updates
const MAX_MESSAGE_BYTES = 1024 * 1024;
const DAY = 24 * 60 * 60 * 1000;
const SNAPSHOT_DAYS = 30;
const LOGIN_WINDOW = 15 * 60 * 1000;
const LOGIN_FAILURES = 10;
const ACTIVITY_DAYS = 30;
const ACTIVITY_MAX = 2000;
const VISIT_GAP = 2 * 60 * 1000; // a reconnect within this continues the same visit

/** WebSocket close codes the client acts on. */
export const CLOSE_PASSWORD_CHANGED = 4001;
export const CLOSE_STOPPED_SHARING = 4002;
export const CLOSE_TOO_LARGE = 4009;

const ACTIVITY_TABLE =
  'CREATE TABLE IF NOT EXISTS activity (id INTEGER PRIMARY KEY AUTOINCREMENT, at INTEGER NOT NULL, kind TEXT NOT NULL, who TEXT NOT NULL, detail TEXT)';

export class ScriptRoom extends DurableObject {
  constructor(ctx, env) {
    super(ctx, env);
    this.sql = ctx.storage.sql;
    this.ready =
      this.sql.exec("SELECT name FROM sqlite_master WHERE type = 'table' AND name = 'meta'").toArray().length > 0;
    // Presence: the latest awareness entry from each client, kept in memory only. Clients resend
    // theirs every 15 seconds, so after an eviction the list fills again on its own.
    this.awareness = new Map(); // clientID → { clock, state }
    if (this.ready) {
      this.sql.exec(ACTIVITY_TABLE); // scripts shared before the log existed
      this.loadDoc();
    }
  }

  // --------------------------------------------------------------- storage --

  createTables() {
    this.sql.exec('CREATE TABLE IF NOT EXISTS meta (key TEXT PRIMARY KEY, value TEXT NOT NULL)');
    this.sql.exec('CREATE TABLE IF NOT EXISTS updates (seq INTEGER PRIMARY KEY AUTOINCREMENT, data BLOB NOT NULL)');
    this.sql.exec('CREATE TABLE IF NOT EXISTS snapshots (id INTEGER PRIMARY KEY AUTOINCREMENT, at INTEGER NOT NULL, project TEXT NOT NULL)');
    this.sql.exec('CREATE TABLE IF NOT EXISTS failures (at INTEGER NOT NULL)');
    this.sql.exec(ACTIVITY_TABLE);
  }

  /** One line in the activity log. `who` is a display name, or '' for the server itself. */
  log(kind, who = '', detail = null) {
    this.sql.exec('INSERT INTO activity (at, kind, who, detail) VALUES (?, ?, ?, ?)', Date.now(), kind, who, detail == null ? null : JSON.stringify(detail));
    this.sql.exec('DELETE FROM activity WHERE id <= (SELECT MAX(id) FROM activity) - ?', ACTIVITY_MAX);
  }

  listActivity(limit = 200) {
    if (!this.ready) return [];
    return this.sql
      .exec('SELECT id, at, kind, who, detail FROM activity ORDER BY id DESC LIMIT ?', Math.min(Math.max(1, limit | 0), 500))
      .toArray()
      .map((r) => ({ ...r, detail: r.detail == null ? null : JSON.parse(r.detail) }));
  }

  /** Someone's presence appeared: start a visit, or continue one that just ended. */
  visitStarted(name) {
    const last = this.sql
      .exec("SELECT id, at, kind, detail FROM activity WHERE who = ? AND kind IN ('joined', 'left') ORDER BY id DESC LIMIT 1", name)
      .toArray()[0];
    if (last?.kind === 'left' && Date.now() - last.at < VISIT_GAP) {
      const d = JSON.parse(last.detail || '{}');
      this.sql.exec('DELETE FROM activity WHERE id = ?', last.id);
      return { since: d.since ?? last.at, changes: d.changes ?? 0 };
    }
    if (last?.kind === 'joined') return { since: last.at, changes: 0 }; // here on another connection too
    this.log('joined', name);
    return { since: Date.now(), changes: 0 };
  }

  /** Someone's presence went away: one row with how long they stayed and what they changed. */
  visitEnded(name, visit) {
    if (!name || !visit) return;
    const stillHere = [...this.awareness.values()].some((a) => a.state?.user?.name === name);
    if (stillHere) return;
    this.log('left', name, { since: visit.since, changes: visit.changes });
  }

  getMeta(key, fallback = null) {
    const row = this.sql.exec('SELECT value FROM meta WHERE key = ?', key).toArray()[0];
    return row ? JSON.parse(row.value) : fallback;
  }

  setMeta(key, value) {
    this.sql.exec('INSERT OR REPLACE INTO meta (key, value) VALUES (?, ?)', key, JSON.stringify(value));
  }

  loadDoc() {
    this.doc = new Y.Doc();
    for (const row of this.sql.exec('SELECT data FROM updates ORDER BY seq')) {
      Y.applyUpdate(this.doc, new Uint8Array(row.data), 'storage');
    }
    this.doc.on('update', (update, origin) => this.onUpdate(update, origin));
  }

  /** Every change to the document, from a client, a restore or init: store it and pass it on. */
  onUpdate(update, origin) {
    if (origin === 'storage') return;
    this.sql.exec('INSERT INTO updates (data) VALUES (?)', update);
    this.setMeta('updated', Date.now());
    if (!this.getMeta('dirty', false)) {
      this.setMeta('dirty', true);
      this.scheduleSnapshot();
    }
    const message = encodeMessage(MESSAGE_SYNC, (e) => syncProtocol.writeUpdate(e, update));
    this.broadcast(message, origin);
    const count = this.sql.exec('SELECT COUNT(*) AS n FROM updates').one().n;
    if (count > COMPACT_AFTER) this.compact();
  }

  /** Replace the stored updates with one update holding the whole document. */
  compact() {
    const state = Y.encodeStateAsUpdate(this.doc);
    this.ctx.storage.transactionSync(() => {
      this.sql.exec('DELETE FROM updates');
      this.sql.exec('INSERT INTO updates (data) VALUES (?)', state);
    });
  }

  async scheduleSnapshot() {
    if ((await this.ctx.storage.getAlarm()) == null) await this.ctx.storage.setAlarm(Date.now() + DAY);
  }

  /** Once a day while there are changes: keep a plain JSON copy of the project. */
  async alarm() {
    if (!this.ready) return;
    if (this.getMeta('dirty', false)) {
      this.takeSnapshot();
      this.setMeta('dirty', false);
    }
    this.sql.exec('DELETE FROM snapshots WHERE at < ?', Date.now() - SNAPSHOT_DAYS * DAY);
    this.sql.exec('DELETE FROM activity WHERE at < ?', Date.now() - ACTIVITY_DAYS * DAY);
  }

  takeSnapshot() {
    this.sql.exec('INSERT INTO snapshots (at, project) VALUES (?, ?)', Date.now(), JSON.stringify(readProject(this.doc)));
  }

  // ------------------------------------------------------------------ RPC --
  // Called by the Worker, which has already checked the admin key or the session cookie.

  exists() {
    return this.ready;
  }

  /** Create the script from the sharer's document. Returns { error } if it can't. */
  init({ password, update }) {
    if (this.ready) return { error: 'This script already exists.' };
    const doc = new Y.Doc();
    try {
      Y.applyUpdate(doc, update);
    } catch {
      return { error: 'That is not a Yjs document.' };
    }
    const project = readProject(doc);
    if (project.app !== 'scripto' || !Array.isArray(project.episodes)) return { error: 'That is not a Scripto project.' };
    this.createTables();
    this.ready = true;
    const now = Date.now();
    this.setMeta('created', now);
    this.setMeta('password', password);
    this.setMeta('passwordVersion', 1);
    this.setMeta('allowDownload', true);
    this.loadDoc();
    Y.applyUpdate(this.doc, update, 'init');
    this.takeSnapshot(); // the state it was shared in, so it can always be restored
    this.setMeta('dirty', false);
    this.log('shared');
    return { created: now };
  }

  status() {
    if (!this.ready) return null;
    const project = readProject(this.doc);
    return {
      title: project.series?.title || '',
      created: this.getMeta('created'),
      updated: this.getMeta('updated', this.getMeta('created')),
      connected: this.ctx.getWebSockets().length,
      people: [...this.awareness.values()].map((a) => a.state?.user?.name).filter(Boolean),
      allowDownload: this.getMeta('allowDownload', true),
    };
  }

  /** Check a password, with a limit of LOGIN_FAILURES wrong ones per LOGIN_WINDOW. */
  async login(password) {
    if (!this.ready) return { ok: false, missing: true };
    const now = Date.now();
    this.sql.exec('DELETE FROM failures WHERE at < ?', now - LOGIN_WINDOW);
    const recent = this.sql.exec('SELECT COUNT(*) AS n, MIN(at) AS first FROM failures').one();
    if (recent.n >= LOGIN_FAILURES) {
      if (!this.getMeta('lockLogged', false)) {
        this.setMeta('lockLogged', true);
        this.log('locked', '', { minutes: LOGIN_WINDOW / 60000 });
      }
      return { ok: false, limited: true, retryAfter: Math.ceil((recent.first + LOGIN_WINDOW - now) / 1000) };
    }
    if (await verifyPassword(String(password ?? ''), this.getMeta('password'))) {
      return { ok: true, passwordVersion: this.getMeta('passwordVersion') };
    }
    this.sql.exec('INSERT INTO failures (at) VALUES (?)', now);
    // One log line per window of wrong passwords, not one per guess.
    if (recent.n === 0) {
      this.setMeta('lockLogged', false);
      this.log('wrong-password');
    }
    return { ok: false };
  }

  /** The admin signs in with the admin key: the current password version, or null. */
  adminSession() {
    return this.ready ? this.getMeta('passwordVersion') : null;
  }

  /** Whether a session issued for this password version is still good. */
  sessionValid(passwordVersion) {
    return this.ready && passwordVersion === this.getMeta('passwordVersion');
  }

  /** New password: every session ends, and everyone connected is disconnected. */
  setPassword(password) {
    if (!this.ready) return false;
    this.setMeta('password', password);
    this.setMeta('passwordVersion', this.getMeta('passwordVersion') + 1);
    this.sql.exec('DELETE FROM failures');
    this.log('password');
    for (const ws of this.ctx.getWebSockets()) ws.close(CLOSE_PASSWORD_CHANGED, 'The password changed.');
    return true;
  }

  setSettings({ allowDownload }) {
    if (!this.ready) return false;
    if (typeof allowDownload === 'boolean' && allowDownload !== this.getMeta('allowDownload', true)) {
      this.setMeta('allowDownload', allowDownload);
      this.log('downloads', '', { on: allowDownload });
    }
    return true;
  }

  /** Stop sharing: disconnect everyone and delete everything. */
  async destroy() {
    for (const ws of this.ctx.getWebSockets()) ws.close(CLOSE_STOPPED_SHARING, 'This script is no longer shared.');
    await this.ctx.storage.deleteAlarm();
    await this.ctx.storage.deleteAll();
    this.ready = false;
    this.doc = null;
    this.awareness.clear();
  }

  exportProject() {
    return this.ready ? readProject(this.doc) : null;
  }

  listSnapshots() {
    return this.ready ? this.sql.exec('SELECT id, at FROM snapshots ORDER BY at DESC').toArray() : [];
  }

  /**
   * Bring back a snapshot. It's applied as an ordinary change, a commit by the server, so
   * everyone connected sees it straight away, and it can itself be undone by restoring again.
   */
  restore(snapshotId) {
    if (!this.ready) return false;
    const row = this.sql.exec('SELECT at, project FROM snapshots WHERE id = ?', snapshotId).toArray()[0];
    if (!row) return false;
    this.log('restored', '', { from: row.at });
    this.takeSnapshot(); // the state just before, in case the restore was a mistake
    const live = {};
    const binding = new ProjectBinding(this.doc, live);
    for (const key of Object.keys(live)) delete live[key];
    Object.assign(live, JSON.parse(row.project));
    binding.pushLocal();
    binding.destroy();
    return true;
  }

  // ------------------------------------------------------------- sockets --

  /** The Worker forwards WebSocket upgrades here, with the session's password version. */
  async fetch(request) {
    if (request.headers.get('Upgrade') !== 'websocket') return new Response('Expected a WebSocket.', { status: 426 });
    const version = Number(request.headers.get('X-Scripto-Password-Version'));
    if (!this.sessionValid(version)) return new Response('Sign in again.', { status: 401 });
    const pair = new WebSocketPair();
    const [client, server] = Object.values(pair);
    this.ctx.acceptWebSocket(server);
    server.serializeAttachment({ passwordVersion: version, clients: {}, names: {}, visits: {}, changes: 0 });
    server.send(encodeMessage(MESSAGE_SYNC, (e) => syncProtocol.writeSyncStep1(e, this.doc)));
    if (this.awareness.size) server.send(encodeAwareness(this.awareness));
    return new Response(null, { status: 101, webSocket: client });
  }

  webSocketMessage(ws, message) {
    if (!this.ready) return ws.close(CLOSE_STOPPED_SHARING, 'This script is no longer shared.');
    const attachment = ws.deserializeAttachment() || {};
    if (!this.sessionValid(attachment.passwordVersion)) return ws.close(CLOSE_PASSWORD_CHANGED, 'The password changed.');
    if (typeof message === 'string') return; // the protocol is binary only
    if (message.byteLength > MAX_MESSAGE_BYTES) return ws.close(CLOSE_TOO_LARGE, 'That change is too large.');
    const data = new Uint8Array(message);
    try {
      const decoder = decoding.createDecoder(data);
      const type = decoding.readVarUint(decoder);
      if (type === MESSAGE_SYNC) {
        const encoder = encoding.createEncoder();
        encoding.writeVarUint(encoder, MESSAGE_SYNC);
        // Updates are applied with this socket as the origin, so onUpdate doesn't echo them back.
        const kind = syncProtocol.readSyncMessage(decoder, encoder, this.doc, ws);
        if (encoding.length(encoder) > 1) ws.send(encoding.toUint8Array(encoder));
        if (kind === syncProtocol.messageYjsUpdate) {
          // Counted in the socket's attachment, so a change costs no extra storage write.
          for (const visit of Object.values(attachment.visits || {})) if (visit) visit.changes += 1;
          ws.serializeAttachment(attachment);
        }
      } else if (type === MESSAGE_AWARENESS) {
        const entries = decodeAwareness(decoding.readVarUint8Array(decoder));
        for (const { clientID, clock, state } of entries) {
          const known = this.awareness.get(clientID);
          if (known && known.clock >= clock) continue;
          attachment.names ||= {};
          attachment.visits ||= {};
          const name = attachment.names[clientID];
          if (state === null) {
            this.awareness.delete(clientID);
            delete attachment.clients[clientID];
            delete attachment.names[clientID];
            const visit = attachment.visits[clientID];
            delete attachment.visits[clientID];
            this.visitEnded(name, visit);
          } else {
            this.awareness.set(clientID, { clock, state });
            attachment.clients[clientID] = clock;
            const now = String(state.user?.name || '').slice(0, 60);
            if (now && now !== name) {
              if (name) this.visitEnded(name, attachment.visits[clientID]);
              attachment.names[clientID] = now;
              attachment.visits[clientID] = this.visitStarted(now);
            }
          }
        }
        ws.serializeAttachment(attachment);
        this.broadcast(data, ws);
      }
    } catch (err) {
      console.error('Bad message', err);
      ws.close(1003, 'That message could not be read.');
    }
  }

  webSocketClose(ws) {
    this.dropSocket(ws);
  }

  webSocketError(ws) {
    this.dropSocket(ws);
  }

  /** Tell everyone else that this socket's people left, and compact once the room is empty. */
  dropSocket(ws) {
    const { clients = {}, names = {}, visits = {} } = ws.deserializeAttachment() || {};
    const gone = Object.entries(clients).map(([id, clock]) => ({ clientID: Number(id), clock: clock + 1, state: null }));
    for (const { clientID } of gone) this.awareness.delete(clientID);
    if (this.ready) for (const id of Object.keys(names)) this.visitEnded(names[id], visits[id]);
    if (gone.length) this.broadcast(encodeAwarenessEntries(gone), ws);
    const others = this.ctx.getWebSockets().filter((s) => s !== ws);
    if (!others.length && this.ready) this.compact();
  }

  broadcast(message, except) {
    for (const ws of this.ctx.getWebSockets()) {
      if (ws === except) continue;
      try {
        ws.send(message);
      } catch {
        // A socket that's closing; its close handler cleans up.
      }
    }
  }
}

// ----------------------------------------------------------- encoding --

function encodeMessage(type, write) {
  const encoder = encoding.createEncoder();
  encoding.writeVarUint(encoder, type);
  write(encoder);
  return encoding.toUint8Array(encoder);
}

/** y-protocols' awareness update: count, then (clientID, clock, state as JSON) for each. */
function decodeAwareness(update) {
  const decoder = decoding.createDecoder(update);
  const count = decoding.readVarUint(decoder);
  const entries = [];
  for (let i = 0; i < count; i++) {
    const clientID = decoding.readVarUint(decoder);
    const clock = decoding.readVarUint(decoder);
    const state = JSON.parse(decoding.readVarString(decoder));
    entries.push({ clientID, clock, state });
  }
  return entries;
}

function encodeAwarenessEntries(entries) {
  return encodeMessage(MESSAGE_AWARENESS, (e) => {
    const inner = encoding.createEncoder();
    encoding.writeVarUint(inner, entries.length);
    for (const { clientID, clock, state } of entries) {
      encoding.writeVarUint(inner, clientID);
      encoding.writeVarUint(inner, clock);
      encoding.writeVarString(inner, JSON.stringify(state));
    }
    encoding.writeVarUint8Array(e, encoding.toUint8Array(inner));
  });
}

const encodeAwareness = (map) => encodeAwarenessEntries([...map].map(([clientID, a]) => ({ clientID, ...a })));

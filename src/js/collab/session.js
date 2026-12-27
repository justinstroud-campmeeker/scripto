// The network and storage side of a shared script: the server API, the WebSocket that keeps
// the shared document in sync, and the copy kept in this browser (IndexedDB) for offline use.
// No app state in here; online.js connects it to the app.

import * as Y from '../../vendor/yjs.mjs';
import { ProjectBinding, isEmpty } from './binding.js';

const { syncProtocol, awarenessProtocol, encoding, decoding, IndexeddbPersistence, clearIndexeddb } = Y;

const MESSAGE_SYNC = 0;
const MESSAGE_AWARENESS = 1;

/** WebSocket close codes from the server (server/src/room.js). */
const CLOSE_PASSWORD_CHANGED = 4001;
const CLOSE_STOPPED_SHARING = 4002;

// ---------------------------------------------------------------- clock --

// Commit times use the server's clock, so a device whose clock is wrong still orders its
// commits sensibly. Every API response carries the server's time.
let clockOffset = 0;
export const serverNow = () => Date.now() + clockOffset;

function noteServerTime(res) {
  const t = Number(res.headers.get('X-Server-Time'));
  if (t > 0) clockOffset = t - Date.now();
}

// ------------------------------------------------------------------ API --

export class ApiError extends Error {
  constructor(message, status, retryAfter) {
    super(message);
    this.status = status;
    this.retryAfter = retryAfter;
  }
}

/** Call the server. Throws ApiError for an error answer, TypeError when it can't be reached. */
export async function api(path, { method = 'GET', body, adminKey } = {}) {
  const headers = {};
  if (body !== undefined) headers['Content-Type'] = 'application/json';
  if (adminKey) headers.Authorization = `Bearer ${adminKey}`;
  const res = await fetch(path, {
    method,
    headers,
    body: body === undefined ? undefined : JSON.stringify(body),
    credentials: 'same-origin',
    cache: 'no-store',
  });
  noteServerTime(res);
  let data = null;
  try {
    data = await res.json();
  } catch {
    // Not JSON: the status is all there is.
  }
  if (!res.ok) {
    throw new ApiError(data?.error || `The server answered ${res.status}.`, res.status, Number(res.headers.get('Retry-After')) || 0);
  }
  return data;
}

/** Whether this page is served by the Scripto server (not GitHub Pages, not Electron). */
export async function serverAvailable() {
  if (!/^https?:$/.test(location.protocol)) return false;
  try {
    const res = await fetch('/api/time', { cache: 'no-store' });
    if (!res.ok || !res.headers.get('X-Server-Time')) return false;
    noteServerTime(res);
    return true;
  } catch {
    return false;
  }
}

function toBase64url(bytes) {
  let s = '';
  for (let i = 0; i < bytes.length; i += 0x8000) s += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return btoa(s).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

/** Upload a document as a new shared script. Admin only. Returns { id, url }. */
export function createScript(doc, password, adminKey) {
  const update = toBase64url(Y.encodeStateAsUpdate(doc));
  return api('/api/scripts', { method: 'POST', body: { password, update }, adminKey });
}

export const signIn = (id, password) => api(`/api/s/${id}/login`, { method: 'POST', body: { password } });

/** The admin signs in to any script with the admin key, no password needed. */
export const adminSignIn = (id, adminKey) => api(`/api/s/${id}/login`, { method: 'POST', body: {}, adminKey });

/** true: signed in. false: the password is needed. Throws when the server can't be reached. */
export async function hasSession(id) {
  return Boolean((await api(`/api/s/${id}/session`)).ok);
}

const storeName = (id) => `scripto-online-${id}`;

/** Forget this browser's copy of a shared script. */
export const forgetLocalCopy = (id) => clearIndexeddb(storeName(id));

// -------------------------------------------------------------- session --

/**
 * One open shared script.
 *
 *   const s = new Session(id, { name, onStatus, onRemote, onSignIn, onStopped })
 *   await s.load()             // this browser's copy; true if there is one
 *   s.connect()                // sync with the server, and keep reconnecting
 *   await s.firstSync          // the server's copy has arrived
 *   s.bind(project)            // keep `project` and the document in step
 *
 * status: 'connecting' | 'live' | 'offline' | 'signin' | 'stopped'
 */
export class Session {
  constructor(id, { name = '', onStatus = () => {}, onRemote = () => {}, onSignIn = () => {}, onStopped = () => {} } = {}) {
    this.id = id;
    this.doc = new Y.Doc();
    this.awareness = new awarenessProtocol.Awareness(this.doc);
    this.awareness.setLocalStateField('user', { name });
    this.callbacks = { onStatus, onRemote, onSignIn, onStopped };
    this.status = 'connecting';
    this.ws = null;
    this.retry = 0;
    this.closedByUs = false;
    this.binding = null;
    this.undoManager = null;
    this.firstSync = new Promise((resolve) => (this.resolveFirstSync = resolve));

    this.onDocUpdate = (update, origin) => {
      if (origin !== this) this.send(MESSAGE_SYNC, (e) => syncProtocol.writeUpdate(e, update));
    };
    this.doc.on('update', this.onDocUpdate);
    this.onAwarenessUpdate = ({ added, updated, removed }, origin) => {
      if (origin !== 'local') return;
      const changed = [...added, ...updated, ...removed];
      this.send(MESSAGE_AWARENESS, (e) =>
        encoding.writeVarUint8Array(e, awarenessProtocol.encodeAwarenessUpdate(this.awareness, changed)),
      );
    };
    this.awareness.on('update', this.onAwarenessUpdate);
    this.onOnline = () => this.status === 'offline' && this.reconnectNow();
    window.addEventListener('online', this.onOnline);
  }

  /** Load this browser's copy. Resolves to true if it holds a script. */
  async load() {
    this.idb = new IndexeddbPersistence(storeName(this.id), this.doc);
    await this.idb.whenSynced;
    return !isEmpty(this.doc);
  }

  bind(project) {
    this.binding = new ProjectBinding(this.doc, project, {
      now: serverNow,
      onRemote: (p, tr) => this.callbacks.onRemote(p, tr),
    });
    this.undoManager = this.binding.createUndoManager();
    return this.binding;
  }

  setStatus(status) {
    if (this.status === status) return;
    this.status = status;
    this.callbacks.onStatus(status);
  }

  // ------------------------------------------------------------ socket --

  connect() {
    if (this.closedByUs || this.ws) return;
    this.setStatus(this.status === 'live' ? 'connecting' : this.status === 'offline' ? 'offline' : 'connecting');
    const url = `${location.protocol === 'https:' ? 'wss' : 'ws'}://${location.host}/api/s/${this.id}/ws`;
    let opened = false;
    const ws = new WebSocket(url);
    ws.binaryType = 'arraybuffer';
    this.ws = ws;
    ws.onopen = () => {
      opened = true;
      this.retry = 0;
      this.send(MESSAGE_SYNC, (e) => syncProtocol.writeSyncStep1(e, this.doc));
      if (this.awareness.getLocalState()) {
        this.send(MESSAGE_AWARENESS, (e) =>
          encoding.writeVarUint8Array(e, awarenessProtocol.encodeAwarenessUpdate(this.awareness, [this.doc.clientID])),
        );
      }
    };
    ws.onmessage = (e) => this.receive(new Uint8Array(e.data));
    ws.onclose = (e) => {
      if (this.ws === ws) this.ws = null;
      this.forgetOthers();
      if (this.closedByUs) return;
      if (e.code === CLOSE_PASSWORD_CHANGED) return this.needSignIn();
      if (e.code === CLOSE_STOPPED_SHARING) return this.stopped();
      this.setStatus('offline');
      this.scheduleReconnect(opened);
    };
  }

  /** Try again later. A refused upgrade looks like any other failure, so ask the server why. */
  scheduleReconnect(wasOpen) {
    clearTimeout(this.retryTimer);
    const delay = wasOpen && this.retry === 0 ? 500 : Math.min(30_000, 1000 * 2 ** this.retry);
    this.retry++;
    this.retryTimer = setTimeout(() => this.reconnectNow(), delay);
  }

  async reconnectNow() {
    clearTimeout(this.retryTimer);
    if (this.closedByUs || this.ws) return;
    try {
      if (!(await hasSession(this.id))) return this.needSignIn();
    } catch (err) {
      if (err instanceof ApiError && err.status === 404) return this.stopped();
      this.setStatus('offline');
      return this.scheduleReconnect(false); // can't reach the server: stay offline
    }
    this.connect();
  }

  needSignIn() {
    this.setStatus('signin');
    this.callbacks.onSignIn();
  }

  stopped() {
    this.setStatus('stopped');
    this.callbacks.onStopped();
  }

  send(type, write) {
    if (!this.ws || this.ws.readyState !== WebSocket.OPEN) return;
    const e = encoding.createEncoder();
    encoding.writeVarUint(e, type);
    write(e);
    this.ws.send(encoding.toUint8Array(e));
  }

  receive(data) {
    const decoder = decoding.createDecoder(data);
    const type = decoding.readVarUint(decoder);
    if (type === MESSAGE_SYNC) {
      const e = encoding.createEncoder();
      encoding.writeVarUint(e, MESSAGE_SYNC);
      const kind = syncProtocol.readSyncMessage(decoder, e, this.doc, this);
      if (encoding.length(e) > 1) this.ws?.send(encoding.toUint8Array(e));
      if (kind === syncProtocol.messageYjsSyncStep2) {
        this.setStatus('live');
        this.resolveFirstSync();
      }
    } else if (type === MESSAGE_AWARENESS) {
      awarenessProtocol.applyAwarenessUpdate(this.awareness, decoding.readVarUint8Array(decoder), this);
    }
  }

  /** Disconnected: the others' presence is stale. */
  forgetOthers() {
    const others = [...this.awareness.getStates().keys()].filter((id) => id !== this.doc.clientID);
    if (others.length) awarenessProtocol.removeAwarenessStates(this.awareness, others, this);
  }

  /** The names of the other people here now. */
  others() {
    const names = [];
    this.awareness.getStates().forEach((state, id) => {
      if (id !== this.doc.clientID && state.user?.name) names.push(state.user.name);
    });
    return names;
  }

  destroy() {
    this.closedByUs = true;
    clearTimeout(this.retryTimer);
    window.removeEventListener('online', this.onOnline);
    // Say goodbye before closing, so the others see this person leave straight away.
    awarenessProtocol.removeAwarenessStates(this.awareness, [this.doc.clientID], 'local');
    this.awareness.off('update', this.onAwarenessUpdate);
    this.ws?.close(1000, 'closed');
    this.ws = null;
    this.binding?.destroy();
    this.undoManager?.destroy();
    this.awareness.destroy();
    this.doc.off('update', this.onDocUpdate);
    this.idb?.destroy(); // closes the database; the copy stays
    this.doc.destroy();
  }
}

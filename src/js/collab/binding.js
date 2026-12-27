// Keeps a Scripto project (the plain objects in state.project) and a shared Yjs document in
// step, so several people can edit one project at once. See docs/collaboration-design.md §3.
//
// Pure: no DOM, no store imports, so it runs under `node --test`.
//
// The document's shape:
//   doc.getMap('meta')         app, version, schema
//   doc.getMap('series')       title, logline, background, notes (text); timeline (a list)
//   doc.getMap('characters')   a list of characters
//   doc.getMap('locations')    a list of locations, each with a list of assets
//   doc.getMap('episodes')     a list of episodes → scenes → lines
//   doc.getMap('unreal')       the Unreal mapping block
//
// A "list" is a Y.Map from each item's id to a Y.Map of its fields, plus `pos`: a fractional
// index string. Order is by pos, then id. Moving an item only changes its pos, so a move never
// loses a collaborator's concurrent edits to the item, as a delete-and-reinsert in a Y.Array would.
//
// Text is shared a whole field at a time, never character by character: what someone types stays
// on their screen until they commit it (Enter, or leaving the field), and the latest commit wins.
// Each text field is a small "register": a Y.Map from each copy's client id to its latest commit,
// { v: text, at: time }. The value is the commit with the latest time. That keeps "last Enter
// wins" true even for edits made offline: Yjs on its own settles two conflicting edits made at the
// same time by client id, not by when they happened. A commit is always timed after every commit
// it has seen for that field, so a copy whose clock is behind still wins when it commits after
// seeing someone else's text. Committing deletes the entries it beats, so a register usually holds
// one entry. Every other field is a plain value, and the last write wins.

import * as Y from '../../vendor/yjs.mjs';

export { Y };

/** Bump when the document's shape changes in a way older code can't read. */
export const SCHEMA_VERSION = 1;

const TEXT = 'text';
const VALUE = 'value';
const LIST = 'list';
const MAP = 'map';
const OBJECT = 'object';

const text = { t: TEXT };
const value = { t: VALUE };
const list = (of) => ({ t: LIST, of });
const map = { t: MAP };
const object = (of) => ({ t: OBJECT, of });

// Fields that aren't plain values. A field not listed here is stored as a plain value, so a
// new simple field works without changing this table.
const SCHEMAS = {
  root: { series: object('series'), characters: list('character'), locations: list('location'), episodes: list('episode'), unreal: object('unreal') },
  series: { title: text, logline: text, background: text, notes: text, timeline: list('event') },
  event: { when: text, title: text, text: text },
  character: { name: text, actor: text, description: text },
  location: { name: text, description: text, assets: list('asset') },
  asset: { name: text, note: text },
  episode: { title: text, synopsis: text, scenes: list('scene') },
  scene: { heading: text, lines: list('line') },
  line: { text: text },
  unreal: { characters: map, locations: map, animations: list('row'), actors: list('row') },
  row: {},
};

const ROOT_KEYS = Object.keys(SCHEMAS.root);
const POS = 'pos';

const kindOf = (schema, key) => SCHEMAS[schema][key] || value;

// Who is writing, and the commit time, for the transaction in progress. Set by seedDoc and
// pushLocal.
let writer = { key: '0', at: 0 };
const clone = (v) => (v === undefined ? undefined : structuredClone(v));

function sameJson(a, b) {
  if (a === b) return true;
  if (typeof a !== 'object' || typeof b !== 'object' || a === null || b === null) return false;
  return JSON.stringify(a) === JSON.stringify(b);
}

// ---------------------------------------------------------------- writing --

function newY(kind, v) {
  switch (kind.t) {
    case TEXT: {
      const m = new Y.Map();
      m.set(writer.key, { v: String(v ?? ''), at: writer.at });
      return m;
    }
    case LIST: {
      const m = new Y.Map();
      const items = Array.isArray(v) ? v : [];
      const positions = Y.generateNKeysBetween(null, null, items.length);
      items.forEach((item, i) => m.set(item.id, newItem(item, positions[i], kind.of)));
      return m;
    }
    case MAP: {
      const m = new Y.Map();
      for (const [k, x] of Object.entries(v || {})) if (x !== undefined) m.set(k, clone(x));
      return m;
    }
    case OBJECT: {
      const m = new Y.Map();
      writeFields(m, v || {}, kind.of);
      return m;
    }
    default:
      return clone(v);
  }
}

function writeFields(ymap, obj, schema) {
  for (const [k, v] of Object.entries(obj)) {
    if (k === 'id' || k === POS || v === undefined) continue;
    ymap.set(k, newY(kindOf(schema, k), v));
  }
}

function newItem(item, pos, schema) {
  const m = new Y.Map();
  m.set(POS, pos);
  writeFields(m, item, schema);
  return m;
}

const isCommit = (e) => e && typeof e === 'object' && typeof e.v === 'string' && Number.isFinite(e.at);

/** The winning commit in a text register: the latest, then the larger client id on a tie. */
function latestCommit(reg) {
  let best = null;
  let bestKey = '';
  reg.forEach((e, k) => {
    if (!isCommit(e)) return;
    if (!best || e.at > best.at || (e.at === best.at && k > bestKey)) {
      best = e;
      bestKey = k;
    }
  });
  return best;
}

const readRegister = (reg) => latestCommit(reg)?.v ?? '';

/** Commit `text` to a register: timed after everything it holds, then prune what it beats. */
function commitText(reg, text) {
  const latest = latestCommit(reg);
  const at = Math.max(writer.at, latest ? latest.at + 1 : 0);
  reg.set(writer.key, { v: text, at });
  for (const [k, e] of [...reg.entries()]) if (k !== writer.key && (!isCommit(e) || e.at <= at)) reg.delete(k);
}

/** Update the fields of `ymap` from `prev` (what the document last held) to `next`. */
function diffFields(ymap, prev, next, schema) {
  const keys = new Set([...Object.keys(prev || {}), ...Object.keys(next)]);
  for (const k of keys) {
    if (k === 'id' || k === POS) continue;
    const nv = next[k];
    if (nv === undefined) {
      if (ymap.has(k)) ymap.delete(k);
      continue;
    }
    const kind = kindOf(schema, k);
    const pv = prev?.[k];
    const y = ymap.get(k);
    switch (kind.t) {
      case TEXT:
        if (!(y instanceof Y.Map)) ymap.set(k, newY(kind, nv));
        else if (pv !== nv && readRegister(y) !== String(nv)) commitText(y, String(nv));
        break;
      case LIST:
        if (!(y instanceof Y.Map)) ymap.set(k, newY(kind, nv));
        else diffList(y, Array.isArray(pv) ? pv : [], nv, kind.of);
        break;
      case MAP:
        if (!(y instanceof Y.Map)) ymap.set(k, newY(kind, nv));
        else diffMap(y, pv || {}, nv);
        break;
      case OBJECT:
        if (!(y instanceof Y.Map)) ymap.set(k, newY(kind, nv));
        else diffFields(y, pv, nv, kind.of);
        break;
      default:
        if (!sameJson(pv, nv) || !ymap.has(k)) ymap.set(k, clone(nv));
    }
  }
}

function diffMap(ymap, prev, next) {
  for (const k of Object.keys(prev)) if (!(k in next) && ymap.has(k)) ymap.delete(k);
  for (const [k, v] of Object.entries(next)) {
    if (v === undefined) continue;
    if (!sameJson(prev[k], v) || !ymap.has(k)) ymap.set(k, clone(v));
  }
}

function diffList(ymap, prev, next, schema) {
  const prevById = new Map(prev.map((item) => [item.id, item]));
  const nextIds = new Set(next.map((item) => item.id));

  // Deletions: only what this copy knew about and removed. An item a collaborator added that
  // this copy hasn't seen yet is never deleted by accident.
  for (const id of prevById.keys()) if (!nextIds.has(id) && ymap.has(id)) ymap.delete(id);

  // Field edits on items that are already there.
  const existing = next.map((item) => {
    const y = ymap.get(item.id);
    return y instanceof Y.Map ? y : null;
  });
  next.forEach((item, i) => {
    if (existing[i]) diffFields(existing[i], prevById.get(item.id), item, schema);
  });

  // Positions. Keep the longest run of existing items already in strictly increasing order, and
  // give everything else (new items, moved items, ties left by concurrent inserts) a position
  // between its kept neighbours. A single move changes one item's pos and nothing else.
  const current = existing.map((y) => (y ? y.get(POS) : undefined));
  const keep = longestIncreasing(current);
  let i = 0;
  while (i < next.length) {
    if (keep.has(i)) {
      i++;
      continue;
    }
    let j = i;
    while (j < next.length && !keep.has(j)) j++;
    const lo = i > 0 ? posAt(ymap, next[i - 1].id) : null;
    const hi = j < next.length ? current[j] : null;
    const positions = Y.generateNKeysBetween(lo, hi, j - i);
    for (let k = i; k < j; k++) {
      const pos = positions[k - i];
      if (existing[k]) {
        if (existing[k].get(POS) !== pos) existing[k].set(POS, pos);
      } else {
        ymap.set(next[k].id, newItem(next[k], pos, schema));
      }
    }
    i = j;
  }
}

function posAt(ymap, id) {
  const y = ymap.get(id);
  return y instanceof Y.Map ? y.get(POS) : null;
}

/** Indexes of a longest strictly increasing subsequence of the strings in `values`. */
function longestIncreasing(values) {
  const tails = []; // tails[k]: index of the smallest tail of an increasing run of length k + 1
  const prevIndex = new Array(values.length).fill(-1);
  values.forEach((v, i) => {
    if (typeof v !== 'string') return;
    let lo = 0;
    let hi = tails.length;
    while (lo < hi) {
      const mid = (lo + hi) >> 1;
      if (values[tails[mid]] < v) lo = mid + 1;
      else hi = mid;
    }
    if (lo > 0) prevIndex[i] = tails[lo - 1];
    tails[lo] = i;
  });
  const keep = new Set();
  for (let i = tails.length ? tails[tails.length - 1] : -1; i !== -1; i = prevIndex[i]) keep.add(i);
  return keep;
}

// ---------------------------------------------------------------- reading --

function readY(kind, y) {
  switch (kind.t) {
    case TEXT:
      return y instanceof Y.Map ? readRegister(y) : typeof y === 'string' ? y : '';
    case LIST:
      return y instanceof Y.Map ? readList(y, kind.of) : [];
    case MAP: {
      const out = {};
      if (y instanceof Y.Map) y.forEach((v, k) => (out[k] = clone(v)));
      return out;
    }
    case OBJECT:
      return y instanceof Y.Map ? readFields(y, kind.of) : {};
    default:
      return y instanceof Y.AbstractType ? y.toJSON() : clone(y);
  }
}

function readFields(ymap, schema) {
  const out = {};
  ymap.forEach((v, k) => {
    if (k !== POS) out[k] = readY(kindOf(schema, k), v);
  });
  return out;
}

function readList(ymap, schema) {
  const items = [];
  ymap.forEach((y, id) => {
    if (y instanceof Y.Map) items.push({ id, pos: y.get(POS), y });
  });
  items.sort((a, b) => (a.pos < b.pos ? -1 : a.pos > b.pos ? 1 : a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
  return items.map(({ id, y }) => ({ id, ...readFields(y, schema) }));
}

// ------------------------------------------------------ patching in place --

// Remote changes are applied to the existing objects in state.project rather than replacing
// them, because views keep references to them (the episode on screen, its scenes and lines).

function reconcileFields(target, src, schema) {
  for (const k of Object.keys(target)) if (k !== 'id' && !(k in src)) delete target[k];
  for (const [k, v] of Object.entries(src)) {
    if (k === 'id') continue;
    const kind = kindOf(schema, k);
    if (kind.t === LIST) target[k] = reconcileList(target[k], v, kind.of);
    else if (kind.t === OBJECT) {
      if (!target[k] || typeof target[k] !== 'object') target[k] = {};
      reconcileFields(target[k], v, kind.of);
    } else if (!sameJson(target[k], v)) target[k] = clone(v);
  }
}

function reconcileList(arr, src, schema) {
  const out = Array.isArray(arr) ? arr : [];
  const byId = new Map(out.map((item) => [item?.id, item]));
  const items = src.map((s) => {
    const t = byId.get(s.id);
    if (t && typeof t === 'object') {
      reconcileFields(t, s, schema);
      return t;
    }
    return clone(s);
  });
  out.splice(0, out.length, ...items);
  return out;
}

// --------------------------------------------------------------- binding --

const META_SKIP = new Set(ROOT_KEYS);

function rootType(doc, key) {
  return doc.getMap(key);
}

/** The whole document as a plain Scripto project. */
export function readProject(doc) {
  const project = {};
  doc.getMap('meta').forEach((v, k) => {
    if (k !== 'schema') project[k] = clone(v);
  });
  for (const key of ROOT_KEYS) {
    const kind = SCHEMAS.root[key];
    const y = rootType(doc, key);
    project[key] = kind.t === LIST ? readList(y, kind.of) : readFields(y, kind.of);
  }
  return project;
}

/** Whether nothing has been written to this document yet. */
export function isEmpty(doc) {
  return doc.getMap('meta').size === 0 && ROOT_KEYS.every((k) => rootType(doc, k).size === 0);
}

/**
 * Fill an empty document from a project. Do this once, on the device that shares the project:
 * two copies each seeding the same document would create every field twice, and one copy's
 * fields would win.
 */
export function seedDoc(doc, project, { origin = null, now = Date.now } = {}) {
  if (!isEmpty(doc)) throw new Error('This document already holds a project.');
  writer = { key: String(doc.clientID), at: now() };
  doc.transact(() => {
    const meta = doc.getMap('meta');
    meta.set('schema', SCHEMA_VERSION);
    for (const [k, v] of Object.entries(project)) if (!META_SKIP.has(k) && v !== undefined) meta.set(k, clone(v));
    for (const key of ROOT_KEYS) {
      const kind = SCHEMAS.root[key];
      const y = rootType(doc, key);
      if (kind.t === LIST) diffList(y, [], project[key] || [], kind.of);
      else writeFields(y, project[key] || {}, kind.of);
    }
  }, origin);
}

/**
 * Binds one live project object to a document.
 *
 *   const binding = new ProjectBinding(doc, project, { onRemote })
 *   …change `project` in place…; binding.pushLocal()     on every commit
 *   onRemote(project) is called after a change from elsewhere has been patched into `project`
 *
 * Uncommitted typing belongs in the text field on screen, not in `project`. A remote change
 * patches `project` to match the document, so a change written into `project` but not yet pushed
 * would be overwritten.
 */
export class ProjectBinding {
  /**
   * `now` gives commit times. Step 2 adds the server's clock offset to it, so copies with a
   * wrong clock still order their commits sensibly.
   */
  constructor(doc, project, { onRemote = () => {}, now = Date.now } = {}) {
    this.doc = doc;
    this.project = project;
    this.onRemote = onRemote;
    this.now = now;
    /** Tags this binding's own transactions, so they aren't treated as remote. */
    this.origin = { binding: this };
    this.shadow = readProject(doc); // what the document held when last in step
    reconcileFields(this.project, this.shadow, 'root');
    this.handler = (tr) => {
      if (tr.origin === this.origin || !tr.changed.size) return;
      this.shadow = readProject(doc);
      reconcileFields(this.project, this.shadow, 'root');
      this.onRemote(this.project, tr);
    };
    doc.on('afterTransaction', this.handler);
  }

  /**
   * Commit local changes to `project` into the document, as one transaction. Call it when the
   * user commits (Enter, leaving a field, a structural change), not on every keystroke: each
   * changed text field becomes a commit, and the latest commit wins.
   */
  pushLocal() {
    const { doc, project, shadow } = this;
    writer = { key: String(doc.clientID), at: this.now() };
    doc.transact(() => {
      const meta = doc.getMap('meta');
      for (const [k, v] of Object.entries(project)) {
        if (META_SKIP.has(k)) continue;
        if (!sameJson(shadow[k], v) || !meta.has(k)) meta.set(k, clone(v));
      }
      for (const key of ROOT_KEYS) {
        const kind = SCHEMAS.root[key];
        const y = rootType(doc, key);
        if (kind.t === LIST) diffList(y, shadow[key] || [], project[key] || [], kind.of);
        else diffFields(y, shadow[key], project[key] || {}, kind.of);
      }
    }, this.origin);
    this.shadow = structuredClone(project);
  }

  /** Undo and redo for this copy's own edits only. */
  createUndoManager(options = {}) {
    const scope = ['meta', ...ROOT_KEYS].map((k) => rootType(this.doc, k));
    return new Y.UndoManager(scope, { trackedOrigins: new Set([this.origin]), captureTimeout: 500, ...options });
  }

  destroy() {
    this.doc.off('afterTransaction', this.handler);
  }
}

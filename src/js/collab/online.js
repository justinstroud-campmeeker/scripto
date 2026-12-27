// Shared scripts in the app: opening one, sharing a project (admin), drafts and commits, undo,
// and what happens when someone else commits the line you're typing in.
// See docs/collaboration-design.md §3 (Drafts and commits) and §5.
//
// While a shared script is open, store.js hands commit(), edit(), undo and saving to the
// handler installed here with setShared():
// - commit() writes the change to the shared document straight away.
// - edit() (typing) only changes the field on screen and state.project. The draft is committed
//   on Enter (the views turn that into a commit()), on leaving the field, and when the tab is
//   hidden or closed (flush()).
// - Undo and redo use Yjs's UndoManager, which reverses only this person's own commits.

import { h, isTextField, showModal, toast, dismissToast } from '../dom.js';
import { state, setShared, render, refreshStatus, serialize, flushSync } from '../store.js';
import * as Y from '../../vendor/yjs.mjs';
import { seedDoc } from './binding.js';
import {
  Session, ApiError, serverAvailable, createScript, signIn, adminSignIn, hasSession, serverNow, forgetLocalCopy, api,
} from './session.js';
import { startPresence, stopPresence, schedule as schedulePresence, updateLocal, whoWasIn } from './presence.js';

// Kept in localStorage. platform-web.js reads ONLINE_KEY for the Open Project list.
const ONLINE_KEY = 'scripto.online';
const LAST_KEY = 'scripto.lastFile';
const NAME_KEY = 'scripto.name';
const ADMIN_KEY = 'scripto.adminKey';
const ID_PATTERN = /^[A-Za-z0-9_-]{22}$/;

let available = false;
let app = { showProject() {}, keepLocalCopy() {}, announce() {} };
let session = null;

// Typing not yet committed, by field (data-fkey): the edit() function that writes it.
const pending = new Map();
// What each field held when this person started typing in it.
const bases = new Map();
// Fields where someone else committed while this person was typing: field → their text.
const conflicts = new Map();
let renderingRemote = false;

// --------------------------------------------------------------- setup --

/** Find out whether this page is served by the Scripto server. Call once at startup. */
export async function initOnline(hooks) {
  app = { ...app, ...hooks };
  // Offline, the server can't answer, but a browser that has opened shared scripts before
  // must still open them from its own copy.
  const usedBefore = Object.keys(readIndex()).length > 0 || isAdmin();
  available = window.scripto.platform === 'web' && ((await serverAvailable()) || (usedBefore && /^https?:$/.test(location.protocol)));
  if (!available) return false;
  document.addEventListener('focusin', onFocusIn);
  document.addEventListener('focusout', onFocusOut);
  document.addEventListener('keydown', onKeyDown, true);
  return true;
}

export const onlineAvailable = () => available;
export const isAdmin = () => Boolean(localStorage.getItem(ADMIN_KEY));
export const isValidId = (id) => ID_PATTERN.test(id || '');
export const othersHere = () => (session ? session.others() : []);

// Who was here at the last check, to announce people joining and leaving. On connecting, the
// server sends the people already here before the first sync completes, so only changes
// while live are real arrivals and departures.
let lastNames = new Set();
let liveSince = 0;

function noteArrivals() {
  const names = new Set(othersHere());
  if (liveSince) {
    for (const n of names) if (!lastNames.has(n)) app.announce(`${n} joined`);
    for (const n of lastNames) if (!names.has(n)) app.announce(`${n} left`);
  }
  lastNames = names;
}

/** After every render: redraw who's where, and say where this person is now. */
export function afterRender() {
  if (!session) return;
  updateLocal();
  schedulePresence();
}

function readIndex() {
  try {
    return JSON.parse(localStorage.getItem(ONLINE_KEY)) || {};
  } catch {
    return {};
  }
}

function remember(id, fields) {
  const index = readIndex();
  index[id] = { ...index[id], ...fields, opened: Date.now() };
  localStorage.setItem(ONLINE_KEY, JSON.stringify(index));
}

function forget(id) {
  const index = readIndex();
  delete index[id];
  localStorage.setItem(ONLINE_KEY, JSON.stringify(index));
  if (localStorage.getItem(LAST_KEY) === `online:${id}`) localStorage.removeItem(LAST_KEY);
}

// ------------------------------------------------------------ opening --

/**
 * Open a shared script. Asks for the password if this browser isn't signed in to it.
 * Resolves to true once it's open, false if it couldn't be or the person cancelled.
 */
export async function openOnline(id) {
  if (!available || !isValidId(id)) return false;
  const s = new Session(id, {
    name: localStorage.getItem(NAME_KEY) || '',
    onStatus: (status) => {
      if (session !== s) return;
      state.status = status;
      liveSince = status === 'live' ? Date.now() : 0;
      refreshStatus();
    },
    onRemote: (project, tr) => session === s && onRemote(tr),
    onSignIn: () => session === s && signInAgain(),
    onStopped: () => session === s && stoppedSharing(),
  });
  s.awareness.on('change', () => {
    if (session !== s) return;
    noteArrivals();
    refreshStatus();
  });

  let haveCopy = false;
  try {
    haveCopy = await s.load();
  } catch (err) {
    console.warn('No offline copy:', err);
  }

  if (!haveCopy) {
    // The first time on this device: the server's copy is needed before anything can show.
    let signedIn;
    try {
      signedIn = await hasSession(id);
    } catch (err) {
      s.destroy();
      alert(err instanceof ApiError ? err.message : 'Connect to the internet to open this script the first time.');
      return false;
    }
    if (!signedIn && !(await adminInto(id)) && !(await askPassword(id))) {
      s.destroy();
      return false;
    }
    s.awareness.setLocalStateField('user', { name: localStorage.getItem(NAME_KEY) || '' });
    s.connect();
    const synced = await Promise.race([s.firstSync.then(() => true), new Promise((r) => setTimeout(() => r(false), 15_000))]);
    if (!synced) {
      s.destroy();
      alert('The script didn’t arrive from the server. Check the connection and try again.');
      return false;
    }
  }

  const project = {};
  s.bind(project);
  if (project.app !== 'scripto' || !Array.isArray(project.episodes)) {
    s.destroy();
    alert('This shared script couldn’t be read.');
    return false;
  }

  leaveOnline();
  session = s;
  // The first connection may already be live: the status callback ignored it until now.
  liveSince = s.status === 'live' ? Date.now() : 0;
  lastNames = new Set(s.others());
  startPresence(s.awareness);
  state.online = { id, title: project.series?.title || '' };
  state.status = s.status;
  setShared(handler);
  remember(id, { title: state.online.title });
  localStorage.setItem(LAST_KEY, `online:${id}`);
  app.showProject(project);
  if (haveCopy) s.reconnectNow(); // checks the session first, then connects
  return true;
}

/** Close the shared script that's open, if any. Drafts are committed first. */
export function leaveOnline() {
  if (!session) return;
  flush();
  setShared(null);
  stopPresence();
  session.destroy();
  session = null;
  state.online = null;
  pending.clear();
  bases.clear();
  conflicts.clear();
  lastNames = new Set();
  liveSince = 0;
}

// -------------------------------------------------- drafts and commits --

const handler = {
  /** store.commit(): the change is already in state.project. */
  commit() {
    pending.clear();
    clearConflicts();
    push();
  },
  /** store.edit(): typing. Stays a draft until it's committed. */
  draft(fn) {
    const el = document.activeElement;
    const key = el?.dataset?.fkey;
    // Only typing waits to be committed. Anything else (a colour picker) commits at once.
    if (key && isTextField(el)) pending.set(key, fn);
    else push();
  },
  flush,
  undo() {
    flush();
    return Boolean(session?.undoManager?.undo());
  },
  redo() {
    flush();
    return Boolean(session?.undoManager?.redo());
  },
};

function push() {
  if (!session?.binding) return;
  session.binding.pushLocal();
  const title = state.project.series?.title || '';
  if (state.online && title !== state.online.title) {
    state.online.title = title;
    remember(state.online.id, { title });
  }
}

/** Commit every draft now. */
function flush() {
  if (!pending.size) return;
  pending.clear();
  clearConflicts();
  push();
  const el = document.activeElement;
  if (isTextField(el) && el.dataset?.fkey) bases.set(el.dataset.fkey, el.value);
}

function onFocusIn(e) {
  const key = e.target?.dataset?.fkey;
  if (session && key && isTextField(e.target) && !pending.has(key)) bases.set(key, e.target.value);
}

function onFocusOut(e) {
  if (!session || renderingRemote || !e.target?.isConnected) return;
  const key = e.target?.dataset?.fkey;
  if (key && pending.has(key)) flush();
}

function onKeyDown(e) {
  if (e.key !== 'Escape' || e.isComposing) return;
  const key = e.target?.dataset?.fkey;
  if (!key || !conflicts.has(key)) return;
  e.preventDefault();
  e.stopPropagation();
  takeTheirs(key);
}

function clearConflicts() {
  if (!conflicts.size) return;
  for (const key of conflicts.keys()) fieldFor(key)?.classList.remove('conflicted');
  conflicts.clear();
  dismissToast();
}

const fieldFor = (key) => document.querySelector(`[data-fkey="${CSS.escape(key)}"]`);

/**
 * A change from someone else (or this person's own undo) is now in state.project. Re-render,
 * but leave the field being typed in alone: put the person's own element, with their draft,
 * caret and selection, back in place of the fresh one.
 */
function onRemote(tr) {
  const el = document.activeElement;
  const key = isTextField(el) ? el.dataset?.fkey : null;
  const drafting = key && pending.has(key) && !(tr?.origin instanceof Y.UndoManager);
  if (!drafting) {
    render();
    return;
  }
  const selection = [el.selectionStart, el.selectionEnd, el.selectionDirection];
  renderingRemote = true;
  try {
    render();
    const fresh = fieldFor(key);
    if (!fresh) {
      pending.delete(key);
      toast('Someone else deleted what you were typing in.');
      return;
    }
    const theirs = fresh.value;
    fresh.replaceWith(el);
    el.focus({ preventScroll: true });
    try {
      el.setSelectionRange(...selection);
    } catch {
      // Not every field has a selection.
    }
    // The re-render put the committed text into state.project; put the draft back.
    pending.get(key)(state.project);
    if (theirs !== bases.get(key)) {
      const first = !conflicts.has(key);
      conflicts.set(key, theirs);
      bases.set(key, theirs);
      if (first) {
        const who = whoWasIn(key);
        toast(`${who || 'Someone else'} changed this line. Enter keeps yours.`, {
          label: 'Use theirs (Esc)',
          run: () => takeTheirs(key),
        });
      }
    }
    if (conflicts.has(key)) el.classList.add('conflicted');
  } finally {
    renderingRemote = false;
  }
}

/** Drop this person's draft in a field and show the text someone else committed. */
function takeTheirs(key) {
  const el = fieldFor(key);
  const theirs = conflicts.get(key);
  conflicts.delete(key);
  dismissToast();
  if (!el || theirs === undefined) return;
  el.value = theirs;
  el.classList.remove('conflicted');
  pending.get(key)?.(state.project); // state.project now holds their text again
  pending.delete(key);
  bases.set(key, theirs);
  el.focus();
}

// ----------------------------------------------------------- sign-in --

/** The password screen. Resolves to true once signed in. */
function askPassword(id, { again = false } = {}) {
  return new Promise((resolve) => {
    let done = false;
    const name = h('input', {
      class: 'text-input',
      type: 'text',
      autocomplete: 'nickname',
      placeholder: 'So others can see who’s here',
      value: localStorage.getItem(NAME_KEY) || '',
    });
    const password = h('input', { class: 'text-input', type: 'password', autocomplete: 'current-password' });
    const error = h('div', { class: 'form-error', role: 'alert' });
    const button = h('button', { class: 'btn primary', type: 'submit' }, 'Open');
    const form = h(
      'form',
      {
        class: 'online-form',
        onsubmit: async (e) => {
          e.preventDefault();
          const who = name.value.trim();
          if (!who) {
            error.textContent = 'Add your name first.';
            return name.focus();
          }
          button.disabled = true;
          error.textContent = '';
          try {
            await signIn(id, password.value);
            localStorage.setItem(NAME_KEY, who);
            done = true;
            close();
            resolve(true);
          } catch (err) {
            if (err instanceof ApiError && err.status === 429) {
              const minutes = Math.max(1, Math.ceil(err.retryAfter / 60));
              error.textContent = `Too many wrong passwords. Try again in ${minutes} minute${minutes === 1 ? '' : 's'}.`;
            } else {
              error.textContent = err instanceof ApiError ? err.message : 'The server can’t be reached right now.';
            }
            password.select();
          } finally {
            button.disabled = false;
          }
        },
      },
      h('p', { class: 'muted' }, again ? 'The password for this script changed. Enter the new one to keep working together.' : 'Enter the password you were sent with the link.'),
      h('label', { class: 'form-label' }, 'Your name', name),
      h('label', { class: 'form-label' }, 'Password', password),
      error,
      h('div', { class: 'form-actions' }, button),
    );
    const close = showModal(again ? 'Sign in again' : 'Open shared script', form, {
      onClose: () => !done && resolve(false),
    });
    (name.value ? password : name).focus();
  });
}

/** On a device with the admin key, sign in without the password. */
async function adminInto(id) {
  const key = localStorage.getItem(ADMIN_KEY);
  if (!key) return false;
  try {
    await adminSignIn(id, key);
    return true;
  } catch {
    return false;
  }
}

async function signInAgain() {
  if (!state.online) return;
  const id = state.online.id;
  if ((await adminInto(id)) || (await askPassword(id, { again: true }))) {
    session?.awareness.setLocalStateField('user', { name: localStorage.getItem(NAME_KEY) || '' });
    session?.reconnectNow();
  }
}

/** The status bar's "Sign in to sync". */
export const showSignIn = () => signInAgain();

/** The admin stopped sharing: keep what this browser has as an ordinary local project. */
async function stoppedSharing() {
  if (!state.online || stopping) return;
  stopping = true;
  const { id, title } = state.online;
  const data = serialize();
  leaveOnline();
  forget(id);
  await forgetLocalCopy(id).catch(() => {});
  await app.keepLocalCopy(title, data);
  stopping = false;
  toast('This script is no longer shared. Your copy is kept in this browser.');
}
let stopping = false;

// ------------------------------------------------------------ sharing --

/** One-time admin set-up on a device: /?admin asks for the admin key. */
export function askAdminKey() {
  return new Promise((resolve) => {
    let done = false;
    const key = h('input', { class: 'text-input', type: 'password', autocomplete: 'off' });
    const form = h(
      'form',
      {
        class: 'online-form',
        onsubmit: (e) => {
          e.preventDefault();
          if (key.value.trim().length < 16) return;
          localStorage.setItem(ADMIN_KEY, key.value.trim());
          done = true;
          close();
          toast('Admin key saved on this device. Share a project from the menu: Share Online…');
          resolve(true);
        },
      },
      h('p', { class: 'muted' }, 'The admin key lets this device share scripts. It’s kept in this browser only. Don’t give it to collaborators: they only need a link and a password.'),
      h('label', { class: 'form-label' }, 'Admin key', key),
      h('div', { class: 'form-actions' }, h('button', { class: 'btn primary', type: 'submit' }, 'Save')),
    );
    const close = showModal('Admin key', form, { onClose: () => !done && resolve(false) });
    key.focus();
  });
}

export function forgetAdminKey() {
  localStorage.removeItem(ADMIN_KEY);
  toast('Admin key removed from this device.');
}

/** A password that's easy to read out: 4 groups of 4, 80 random bits. */
function generatePassword() {
  const alphabet = 'abcdefghjkmnpqrstuvwxyz23456789'; // no look-alikes (i l o 0 1)
  const bytes = crypto.getRandomValues(new Uint8Array(16));
  const chars = [...bytes].map((b) => alphabet[b % alphabet.length]);
  return [0, 4, 8, 12].map((i) => chars.slice(i, i + 4).join('')).join('-');
}

/** Admin: upload the open project as a new shared script, then open the shared copy. */
export function shareOnline() {
  const adminKey = localStorage.getItem(ADMIN_KEY);
  if (!adminKey || !state.project) return;
  if (state.online) {
    toast('This is already a shared script.');
    return;
  }
  const name = h('input', { class: 'text-input', type: 'text', value: localStorage.getItem(NAME_KEY) || '' });
  const password = h('input', { class: 'text-input mono', type: 'text', value: generatePassword(), spellcheck: 'false' });
  const error = h('div', { class: 'form-error', role: 'alert' });
  const button = h('button', { class: 'btn primary', type: 'submit' }, 'Share');
  const form = h(
    'form',
    {
      class: 'online-form',
      onsubmit: async (e) => {
        e.preventDefault();
        const who = name.value.trim();
        if (!who) {
          error.textContent = 'Add your name first.';
          return name.focus();
        }
        button.disabled = true;
        error.textContent = '';
        try {
          flushSync();
          const doc = new Y.Doc();
          seedDoc(doc, structuredClone(state.project), { now: serverNow });
          const { id, url } = await createScript(doc, password.value, adminKey);
          doc.destroy();
          await signIn(id, password.value);
          localStorage.setItem(NAME_KEY, who);
          close();
          if (!(await openOnline(id))) return;
          showLink(url, password.value);
        } catch (err) {
          if (err instanceof ApiError && err.status === 401) {
            error.textContent = 'The server refused this device’s admin key. Open /?admin to enter it again.';
          } else {
            error.textContent = err instanceof ApiError ? err.message : 'The server can’t be reached right now.';
          }
        } finally {
          button.disabled = false;
        }
      },
    },
    h('p', { class: 'muted' }, 'Uploads this project as a shared script. Your local copy stays as it is. Anyone with the link and the password can edit the shared one.'),
    h('label', { class: 'form-label' }, 'Your name', name),
    h('label', { class: 'form-label' }, 'Password (at least 10 characters)', password),
    error,
    h('div', { class: 'form-actions' }, button),
  );
  const close = showModal('Share online', form);
  password.select();
}

function copyButton(label, text) {
  const btn = h(
    'button',
    {
      class: 'btn',
      type: 'button',
      onclick: async () => {
        try {
          await navigator.clipboard.writeText(text);
          btn.textContent = 'Copied';
          setTimeout(() => (btn.textContent = label), 1500);
        } catch {
          prompt('Copy this:', text);
        }
      },
    },
    label,
  );
  return btn;
}

/** After sharing: the link and password, to send to collaborators. */
function showLink(url, password, { changed = false } = {}) {
  showModal(
    changed ? 'Password changed' : 'Shared',
    h(
      'div',
      { class: 'online-form' },
      h('p', { class: 'muted' }, changed
        ? 'Everyone has been signed out. Send them the new password; the link is the same.'
        : 'Send the link and the password separately, for example the link by email and the password by text.'),
      h('div', { class: 'form-label' }, 'Link', h('div', { class: 'share-row' }, h('code', { class: 'share-value' }, url), copyButton('Copy', url),
        typeof navigator.share === 'function'
          ? h('button', { class: 'btn', type: 'button', onclick: () => navigator.share({ url, title: state.project.series.title }).catch(() => {}) }, 'Share…')
          : null)),
      h('div', { class: 'form-label' }, 'Password', h('div', { class: 'share-row' }, h('code', { class: 'share-value' }, password), copyButton('Copy', password))),
      h('p', { class: 'muted small' }, 'Keep a copy of the password: Scripto stores only a scrambled form of it and can’t show it again.'),
    ),
  );
}

// -------------------------------------------------------- admin tools --

const formatWhen = (ms) =>
  ms ? new Date(ms).toLocaleString([], { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' }) : '';

const adminApi = (path, opts = {}) => api(path, { ...opts, adminKey: localStorage.getItem(ADMIN_KEY) });

const shareUrl = (id) => `${location.origin}/s/${id}`;

function section(title, ...children) {
  return h('div', { class: 'settings-section' }, h('h3', null, title), ...children);
}

/** Admin, on an open shared script: link, password, snapshots, stop sharing. */
/** The activity log as short lines, newest first. */
function activityList(activity) {
  if (activity == null) return h('p', { class: 'muted' }, 'Not available on this server yet.');
  if (!activity.length) return h('p', { class: 'muted' }, 'Nothing yet.');
  const describe = (e) => {
    const d = e.detail || {};
    switch (e.kind) {
      case 'shared': return 'Shared the script';
      case 'joined': return `${e.who} joined`;
      case 'left': {
        const minutes = Math.max(1, Math.round((e.at - (d.since ?? e.at)) / 60000));
        const stay = minutes < 60 ? `${minutes} min` : `${Math.floor(minutes / 60)} h ${minutes % 60} min`;
        const changes = d.changes ? `, ${d.changes} change${d.changes === 1 ? '' : 's'}` : ', no changes';
        return `${e.who} left (${stay}${changes})`;
      }
      case 'wrong-password': return 'Someone entered a wrong password';
      case 'locked': return `Sign-in paused after 10 wrong passwords (${d.minutes ?? 15} min)`;
      case 'password': return 'Password changed';
      case 'downloads': return d.on ? 'Downloads turned on' : 'Downloads turned off';
      case 'restored': return `Restored the version from ${formatWhen(d.from)}`;
      default: return e.kind;
    }
  };
  return h(
    'div',
    { class: 'activity-list' },
    activity.map((e) =>
      h('div', { class: `activity-row ${e.kind}` }, h('span', { class: 'activity-when muted' }, formatWhen(e.at)), h('span', null, describe(e))),
    ),
  );
}

export async function showSharingSettings() {
  if (!state.online || !isAdmin()) return;
  const { id } = state.online;
  const url = shareUrl(id);
  const body = h('div', { class: 'online-form' }, h('p', { class: 'muted' }, 'Loading…'));
  const close = showModal('Sharing settings', body);

  let status = null;
  let snapshots = [];
  let activity = [];
  try {
    [status, { snapshots }, { activity }] = await Promise.all([
      adminApi(`/api/s/${id}/status`),
      adminApi(`/api/s/${id}/snapshots`),
      // A server deployed before the activity log has no such route: show the rest anyway.
      adminApi(`/api/s/${id}/activity?limit=100`).catch(() => ({ activity: null })),
    ]);
  } catch (err) {
    body.replaceChildren(h('div', { class: 'form-error' }, err instanceof ApiError ? err.message : 'The server can’t be reached right now.'));
    return;
  }

  // Password
  const password = h('input', { class: 'text-input mono', type: 'text', spellcheck: 'false', placeholder: 'At least 10 characters' });
  const pwMessage = h('div', { class: 'form-error', role: 'alert' });
  const pwButton = h('button', { class: 'btn', type: 'submit' }, 'Change password');
  const pwForm = h(
    'form',
    {
      class: 'settings-row',
      onsubmit: async (e) => {
        e.preventDefault();
        if (!confirm('Change the password?\n\nEveryone is signed out straight away and needs the new password to keep working together. Their edits so far are kept.')) return;
        pwButton.disabled = true;
        pwMessage.textContent = '';
        try {
          await adminApi(`/api/s/${id}/password`, { method: 'POST', body: { password: password.value } });
          close();
          showLink(url, password.value, { changed: true });
        } catch (err) {
          pwMessage.textContent = err instanceof ApiError ? err.message : 'The server can’t be reached right now.';
        } finally {
          pwButton.disabled = false;
        }
      },
    },
    password,
    h('button', { class: 'btn ghost', type: 'button', onclick: () => (password.value = generatePassword()) }, 'Generate'),
    pwButton,
  );

  // Snapshots
  const snapshotList = snapshots.length
    ? h(
        'div',
        { class: 'snapshot-list' },
        snapshots.map((snap, i) =>
          h(
            'div',
            { class: 'snapshot-row' },
            h('span', null, formatWhen(snap.at), i === snapshots.length - 1 ? h('span', { class: 'muted' }, ' · when it was shared') : null),
            h(
              'button',
              {
                class: 'btn ghost',
                type: 'button',
                onclick: async (e) => {
                  if (!confirm(`Bring back the script as it was on ${formatWhen(snap.at)}?\n\nIt changes for everyone at once. The current version is kept as a snapshot first, so this can be undone by restoring that.`)) return;
                  e.target.disabled = true;
                  try {
                    await adminApi(`/api/s/${id}/restore`, { method: 'POST', body: { snapshot: snap.id } });
                    close();
                    toast(`Restored the version from ${formatWhen(snap.at)}.`);
                  } catch (err) {
                    e.target.disabled = false;
                    alert(err instanceof ApiError ? err.message : 'The server can’t be reached right now.');
                  }
                },
              },
              'Restore',
            ),
          ),
        ),
      )
    : h('p', { class: 'muted' }, 'No snapshots yet.');

  const people = status.people?.length ? status.people.join(', ') : 'Nobody';
  body.replaceChildren(
    section('Link', h('div', { class: 'share-row' }, h('code', { class: 'share-value' }, url), copyButton('Copy', url))),
    h('p', { class: 'muted small' }, `Connected now: ${people}. Shared ${formatWhen(status.created)}, last changed ${formatWhen(status.updated)}.`),
    section('Password', h('p', { class: 'muted small' }, 'The current password can’t be shown: Scripto only keeps a scrambled form of it. Set a new one to send again.'), pwForm, pwMessage),
    section('Activity', h('p', { class: 'muted small' }, 'Who visited and what changed, kept for 30 days. Only you can see this.'), activityList(activity)),
    section('Daily snapshots', h('p', { class: 'muted small' }, 'One a day while the script changes, kept for 30 days.'), snapshotList),
    section(
      'Stop sharing',
      h('p', { class: 'muted small' }, 'Deletes the script from the server and disconnects everyone. Each browser keeps what it has as an ordinary local project.'),
      h(
        'div',
        { class: 'form-actions' },
        h(
          'button',
          {
            class: 'btn danger',
            type: 'button',
            onclick: async (e) => {
              if (!confirm('Stop sharing this script?\n\nThe shared copy is deleted from the server and the link stops working. Everyone keeps what their browser has, as a local project. This can’t be undone.')) return;
              e.target.disabled = true;
              try {
                await adminApi(`/api/s/${id}`, { method: 'DELETE' });
                close();
                await stoppedSharing(); // the server's disconnect may arrive first; this is safe either way
              } catch (err) {
                e.target.disabled = false;
                alert(err instanceof ApiError ? err.message : 'The server can’t be reached right now.');
              }
            },
          },
          'Stop sharing',
        ),
      ),
    ),
  );
}

/** Admin: every shared script on the server, with who's connected. */
export async function showSharedScripts() {
  if (!isAdmin()) return;
  const body = h('div', { class: 'online-form' }, h('p', { class: 'muted' }, 'Loading…'));
  const close = showModal('Shared scripts', body);
  let scripts;
  try {
    ({ scripts } = await adminApi('/api/scripts'));
  } catch (err) {
    body.replaceChildren(h('div', { class: 'form-error' }, err instanceof ApiError ? err.message : 'The server can’t be reached right now.'));
    return;
  }
  if (!scripts.length) {
    body.replaceChildren(h('p', { class: 'muted' }, 'Nothing is shared yet. Open a project and choose Share Online… in the menu.'));
    return;
  }
  body.replaceChildren(
    h(
      'div',
      { class: 'project-list' },
      scripts.map((sc) =>
        h(
          'div',
          { class: `project-row${sc.id === state.online?.id ? ' current' : ''}` },
          h(
            'button',
            {
              class: 'project-open',
              type: 'button',
              onclick: async () => {
                close();
                if (sc.id !== state.online?.id) await openOnline(sc.id);
              },
            },
            h('span', { class: 'project-name' }, sc.title || 'Untitled Series'),
            h(
              'span',
              { class: 'project-when' },
              sc.id === state.online?.id ? 'open now · ' : '',
              sc.people?.length ? `${sc.people.join(', ')} here · ` : '',
              `changed ${formatWhen(sc.updated)}`,
            ),
          ),
          copyButton('Copy link', sc.url),
        ),
      ),
    ),
  );
}

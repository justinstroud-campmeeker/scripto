// Browser stand-in for the Electron bridge in preload.js, so the same app runs as a
// web app (iPad, any browser). In Electron, preload.js has already defined
// window.scripto and this file does nothing.
//
// Projects live in this browser's localStorage, one entry per project name. Files
// come in through Open › Import and go out through Download / Share.

import { h, icon, iconButton, showModal, toast } from './dom.js';
import { state } from './store.js';

const FILE_PREFIX = 'scripto.file:';
const INDEX_KEY = 'scripto.files';
const LAST_KEY = 'scripto.lastFile';
const DEFAULT_FILE = 'My Series.scripto';
// Shared scripts this browser has opened: { id: { title, opened } }. Written by collab/online.js;
// each one's content is in IndexedDB, in the database `scripto-online-<id>`.
const ONLINE_KEY = 'scripto.online';
const ONLINE_LAST = 'online:';

const isTouch = matchMedia('(hover: none) and (pointer: coarse)').matches;

// ------------------------------------------------------------- storage --

function readIndex() {
  try {
    return JSON.parse(localStorage.getItem(INDEX_KEY)) || {};
  } catch {
    return {};
  }
}

function writeIndex(index) {
  localStorage.setItem(INDEX_KEY, JSON.stringify(index));
}

const readFile = (file) => localStorage.getItem(FILE_PREFIX + file);

function writeFile(file, data) {
  localStorage.setItem(FILE_PREFIX + file, data); // Throws when storage is full.
  const index = readIndex();
  index[file] = { modified: Date.now() };
  writeIndex(index);
}

function deleteFile(file) {
  localStorage.removeItem(FILE_PREFIX + file);
  const index = readIndex();
  delete index[file];
  writeIndex(index);
}

const exists = (file) => readFile(file) != null;

function readOnline() {
  try {
    return JSON.parse(localStorage.getItem(ONLINE_KEY)) || {};
  } catch {
    return {};
  }
}

/** Forget a shared script in this browser only. It stays on the server. */
function forgetOnline(id) {
  const index = readOnline();
  delete index[id];
  localStorage.setItem(ONLINE_KEY, JSON.stringify(index));
  indexedDB.deleteDatabase(`scripto-online-${id}`);
}

/** A file name not used yet in this browser: "Name.scripto", else "Name 2.scripto", … */
function freeName(name) {
  const file = toFile(name);
  if (!exists(file)) return file;
  const base = file.replace(/\.scripto$/, '');
  let n = 2;
  while (exists(`${base} ${n}.scripto`)) n += 1;
  return `${base} ${n}.scripto`;
}

/** Strip characters that would confuse the status bar or a download name. */
function safeName(name, fallback) {
  const cleaned = String(name || '').replace(/[\\/:*?"<>|]+/g, '').trim();
  return cleaned || fallback;
}

const toFile = (name) => `${safeName(name, 'My Series').replace(/\.scripto$/i, '')}.scripto`;

// ------------------------------------------------------------- outbound --

// Types to offer the share sheet, best first. Safari takes JSON; Chrome only shares
// a short list of types, which includes text/plain. The file name is kept either way.
const PROJECT_TYPES = ['application/json', 'text/plain'];

/** A shareable File for this content, or null if this browser can't share files. */
function shareableFile(fileName, content, types) {
  if (typeof navigator.share !== 'function' || typeof navigator.canShare !== 'function') return null;
  for (const type of types) {
    const file = new File([content], fileName, { type });
    try {
      if (navigator.canShare({ files: [file] })) return file;
    } catch {
      // Treat a throwing canShare like "no".
    }
  }
  return null;
}

/** Whether "Share" can open a share sheet with a file here. */
const canShareFiles = () => shareableFile('Test.scripto', '{}', PROJECT_TYPES) != null;

/**
 * Open the share sheet (Mail, Messages, AirDrop, Save to Files…) with one file.
 * Resolves to the file name, or null if the user closed the sheet. Rejects if
 * the browser can't share files. Call it straight from a tap: browsers only
 * open the share sheet in response to one.
 */
async function shareFile(fileName, content, types) {
  const file = shareableFile(fileName, content, types);
  if (!file) throw new Error('This browser cannot share files.');
  try {
    await navigator.share({ files: [file], title: fileName });
    return fileName;
  } catch (err) {
    if (err.name === 'AbortError') return null;
    throw err;
  }
}

function download(fileName, content, type) {
  const url = URL.createObjectURL(new Blob([content], { type }));
  const a = h('a', { href: url, download: fileName, style: { display: 'none' } });
  document.body.append(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 60_000);
  return fileName;
}

/**
 * Hand a file to the user: the share sheet on a touch device (where it is also
 * how you save to Files), a normal download elsewhere or if sharing fails.
 * Returns the file name, or null if the user cancelled.
 */
async function deliver(fileName, content, types) {
  if (isTouch && shareableFile(fileName, content, types)) {
    try {
      return await shareFile(fileName, content, types);
    } catch (err) {
      console.warn('Share failed, downloading instead:', err);
    }
  }
  return download(fileName, content, types[0]);
}

/** Print one episode on its own (Safari's print sheet can save it as a PDF). */
function printHtml(name, html) {
  const doc = new DOMParser().parseFromString(html, 'text/html');
  const css = [...doc.querySelectorAll('style')]
    .map((s) => s.textContent)
    .join('\n')
    .replace(/(^|\})\s*body\s*\{/g, '$1 #print-root {');

  const style = h('style', null, `@page { size: letter; margin: 1in 1in 1in 1.5in; }\n${css}`);
  const root = h('div', { id: 'print-root' });
  root.append(...[...doc.body.childNodes].map((n) => document.importNode(n, true)));
  document.head.append(style);
  document.body.append(root);
  document.body.classList.add('printing');

  // Safari names the PDF after the page title.
  const title = document.title;
  document.title = name;
  const cleanup = () => {
    document.title = title;
    document.body.classList.remove('printing');
    root.remove();
    style.remove();
    window.removeEventListener('afterprint', cleanup);
  };
  window.addEventListener('afterprint', cleanup);
  window.print();
  // Some browsers never send afterprint; the print sheet has captured the page by now.
  setTimeout(cleanup, 1000);
}

// -------------------------------------------------------------- inbound --

function pickFile() {
  return new Promise((resolve) => {
    // No `accept` filter: iPadOS greys out .scripto files it doesn't recognise.
    const input = h('input', { type: 'file', style: { display: 'none' } });
    input.addEventListener('change', async () => {
      const file = input.files?.[0];
      input.remove();
      if (!file) return resolve(null);
      resolve({ name: file.name, text: await file.text() });
    });
    input.addEventListener('cancel', () => {
      input.remove();
      resolve(null);
    });
    document.body.append(input);
    input.click();
  });
}

/** Store an imported file under its own name, asking before replacing one. */
function storeImport(name, text) {
  let file = toFile(name);
  if (exists(file) && !confirm(`Replace “${file}” in this browser with the file you picked?\n\nCancel keeps both.`)) {
    const base = file.replace(/\.scripto$/, '');
    let n = 2;
    while (exists(`${base} ${n}.scripto`)) n += 1;
    file = `${base} ${n}.scripto`;
  }
  writeFile(file, text);
  return file;
}

function formatWhen(ms) {
  if (!ms) return '';
  const d = new Date(ms);
  const today = new Date().toDateString() === d.toDateString();
  return today
    ? d.toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' })
    : d.toLocaleDateString([], { month: 'short', day: 'numeric', year: 'numeric' });
}

function openDialog() {
  return new Promise((resolve) => {
    let done = false;
    const finish = (value) => {
      if (done) return;
      done = true;
      close();
      resolve(value);
    };

    const list = h('div', { class: 'project-list' });
    const fill = () => {
      const online = readOnline();
      const shared = Object.keys(online).sort((a, b) => (online[b].opened || 0) - (online[a].opened || 0));
      const current = state.online?.id;
      const sharedRows = shared.map((id) =>
        h(
          'div',
          { class: `project-row${id === current ? ' current' : ''}` },
          h(
            'button',
            { class: 'project-open', type: 'button', onclick: () => finish({ online: id }) },
            icon('cloud', 16),
            h('span', { class: 'project-name' }, online[id].title || 'Shared script'),
            h('span', { class: 'project-when' }, id === current ? 'open now' : `shared · ${formatWhen(online[id].opened)}`),
          ),
          id === current
            ? null
            : iconButton('trash', `Remove ${online[id].title || 'this shared script'} from this browser`, () => {
                if (!confirm(`Remove “${online[id].title || 'this shared script'}” from this browser?\n\nIt stays shared, and you can open the link again later.`)) return;
                forgetOnline(id);
                fill();
              }, 'danger'),
        ),
      );
      const index = readIndex();
      const files = Object.keys(index)
        .filter(exists)
        .sort((a, b) => (index[b].modified || 0) - (index[a].modified || 0));
      list.replaceChildren(
        ...sharedRows,
        ...(files.length || sharedRows.length
          ? files.map((file) =>
              h(
                'div',
                { class: `project-row${file === state.path ? ' current' : ''}` },
                h(
                  'button',
                  {
                    class: 'project-open',
                    type: 'button',
                    onclick: () => finish({ path: file, data: readFile(file) }),
                  },
                  icon('notes', 16),
                  h('span', { class: 'project-name' }, file.replace(/\.scripto$/, '')),
                  h('span', { class: 'project-when' }, file === state.path ? 'open now' : formatWhen(index[file].modified)),
                ),
                file === state.path
                  ? null
                  : iconButton('trash', `Delete ${file} from this browser`, () => {
                      if (!confirm(`Delete “${file}” from this browser?\n\nThis can't be undone. Download a copy first if you might want it.`)) return;
                      deleteFile(file);
                      fill();
                    }, 'danger'),
              ),
            )
          : [h('div', { class: 'muted' }, 'No projects in this browser yet.')]),
      );
    };
    fill();

    const body = h(
      'div',
      null,
      list,
      h(
        'div',
        { class: 'project-foot' },
        h(
          'button',
          {
            class: 'btn',
            type: 'button',
            onclick: async () => {
              const picked = await pickFile();
              if (!picked) return;
              try {
                JSON.parse(picked.text);
              } catch {
                alert(`“${picked.name}” isn't a Scripto project file.`);
                return;
              }
              const file = storeImport(picked.name, picked.text);
              finish({ path: file, data: picked.text });
            },
          },
          'Import a .scripto file…',
        ),
        h('span', { class: 'muted small' }, 'Projects are kept in this browser on this device.'),
      ),
    );
    const close = showModal('Open Project', body, { onClose: () => finish(null) });
  });
}

// ---------------------------------------------------------------- menu --

let menuCallback = () => {};

const SHORTCUTS = {
  n: 'new',
  o: 'open',
  p: 'exportPdf',
  b: 'toggleSidebar',
  1: 'section:series',
  2: 'section:characters',
  3: 'section:locations',
  4: 'section:episodes',
};

function onShortcut(e) {
  if (e.key === 'F1') {
    e.preventDefault();
    menuCallback('shortcuts');
    return;
  }
  if (!(e.ctrlKey || e.metaKey) || e.altKey) return;
  const k = e.key.toLowerCase();
  const action = k === 's' && e.shiftKey ? 'saveAs' : e.shiftKey ? null : SHORTCUTS[k];
  if (!action) return;
  e.preventDefault();
  menuCallback(action);
}

// -------------------------------------------------------------- iPad bits --

/** Keep the app above the on-screen keyboard instead of letting Safari scroll it away. */
function fitToKeyboard() {
  const vv = window.visualViewport;
  if (!vv || !isTouch) return;
  const fit = () => {
    document.documentElement.style.height = `${Math.round(vv.height)}px`;
    window.scrollTo(0, 0);
  };
  vv.addEventListener('resize', fit);
  fit();
}

function registerServiceWorker() {
  if (!('serviceWorker' in navigator) || !/^https?:$/.test(location.protocol)) return;
  navigator.serviceWorker.register('sw.js').catch((err) => console.warn('Offline support unavailable:', err));
}

// -------------------------------------------------------------- install --

if (!window.scripto) {
  window.scripto = {
    platform: 'web',

    /**
     * The project to start with. If the last one was a shared script, `online` is its id, and
     * path and data are the local project to fall back on if it can't be opened.
     */
    async loadInitial() {
      const last = localStorage.getItem(LAST_KEY);
      const online = last?.startsWith(ONLINE_LAST) ? last.slice(ONLINE_LAST.length) : null;
      for (const file of [online ? null : last, DEFAULT_FILE]) {
        if (file && exists(file)) {
          if (!online) localStorage.setItem(LAST_KEY, file);
          return { path: file, data: readFile(file), online };
        }
      }
      if (!online) localStorage.setItem(LAST_KEY, DEFAULT_FILE);
      return { path: DEFAULT_FILE, data: null, online };
    },

    /** Store a project under a new name that isn't taken. Returns the file name. */
    async saveCopy(name, data) {
      const file = freeName(name);
      writeFile(file, data);
      localStorage.setItem(LAST_KEY, file);
      return file;
    },

    async save(file, data) {
      writeFile(file, data);
      return true;
    },

    saveSync(file, data) {
      try {
        writeFile(file, data);
        return true;
      } catch (err) {
        console.error('Save failed:', err);
        return false;
      }
    },

    open: openDialog,

    async adopt(file) {
      localStorage.setItem(LAST_KEY, file);
      return true;
    },

    async saveAs(data, opts = {}) {
      const answer = prompt(`${opts.title || 'Save Project As'}\n\nName:`, safeName(opts.name, 'My Series'));
      if (answer == null) return null;
      const file = toFile(answer);
      if (exists(file) && file !== state.path && !confirm(`“${file}” already exists in this browser. Replace it?`)) return null;
      writeFile(file, data);
      localStorage.setItem(LAST_KEY, file);
      return file;
    },

    exportText({ name, content, extension }) {
      return deliver(`${safeName(name, 'Episode')}.${extension}`, content, ['text/plain']);
    },

    async exportPdf({ name, html }) {
      printHtml(safeName(name, 'Episode'), html);
      return null; // The print sheet does the saving; nothing to announce.
    },

    // Web only, for sending the project to a collaborator or another device.

    /** True when Share can open a share sheet; false means downloads only. */
    canShare: canShareFiles(),
    /** On a touch device Share is also how you save to Files, so there's no separate Download. */
    isTouch,

    /** The project as a .scripto file in the share sheet. Rejects if sharing isn't possible. */
    share(fileName, content) {
      return shareFile(fileName, content, PROJECT_TYPES);
    },

    /** The project as a .scripto file in the downloads folder. */
    download(fileName, content) {
      return deliver(fileName, content, PROJECT_TYPES);
    },

    onMenu(callback) {
      menuCallback = callback;
      document.addEventListener('keydown', onShortcut);
    },
  };

  // Ask Safari not to clear this site's storage when space runs low.
  navigator.storage?.persist?.().catch(() => {});
  fitToKeyboard();
  registerServiceWorker();
  window.addEventListener('storage', (e) => {
    if (e.key === FILE_PREFIX + state.path) toast('This project changed in another tab. Reload to see it.');
  });
}

import { h, icon, isTextField, showModal, showMenu, toast, closeMenu, keys, IS_MAC } from './dom.js';
import {
  state, setHooks, fixUi, normalize, newProject, sampleProject, serialize,
  resetHistory, saveNow, flushSync, undo, redo, currentEpisode, episodeStats,
} from './store.js';
import { renderSidebar } from './sidebar.js';
import { renderSeries } from './views/series.js';
import { renderCharacters } from './views/characters.js';
import { renderLocations } from './views/locations.js';
import { renderScript, focusComposer } from './views/script.js';
import { exportFountain, exportPdf, exportSubtitles, exportUnreal } from './export.js';
import {
  initOnline, onlineAvailable, openOnline, leaveOnline, shareOnline, isAdmin, isValidId,
  askAdminKey, forgetAdminKey, othersHere, showSignIn, afterRender, showSharingSettings, showSharedScripts,
} from './collab/online.js';

const els = {
  app: document.getElementById('app'),
  activity: document.getElementById('activity'),
  sidebar: document.getElementById('sidebar'),
  editor: document.getElementById('editor'),
  status: document.getElementById('status'),
};

// In a browser (the iPad web app) there is no menu bar, so the app draws its own menu.
const IS_WEB = window.scripto.platform === 'web';

const SECTIONS = [
  { id: 'series', label: 'Series', icon: 'series' },
  { id: 'characters', label: 'Characters', icon: 'characters' },
  { id: 'locations', label: 'Locations', icon: 'location' },
  { id: 'episodes', label: 'Episodes', icon: 'episodes' },
];

// ---------------------------------------------------------------- render --

let lastViewKey = null;

function viewKey() {
  const { ui } = state;
  const sub = {
    series: ui.seriesPage,
    characters: ui.characterId,
    locations: ui.locationId,
  }[ui.section] ?? ui.episodeId;
  return `${ui.section}:${sub}`;
}

function applyFocus(key, caret) {
  const el = document.querySelector(`[data-fkey="${CSS.escape(key)}"]`);
  if (!el) return;
  el.focus({ preventScroll: true });
  if (typeof el.value !== 'string' || typeof el.setSelectionRange !== 'function') return;
  try {
    const len = el.value.length;
    if (Array.isArray(caret)) el.setSelectionRange(Math.min(caret[0], len), Math.min(caret[1], len));
    else if (caret === 'start') el.setSelectionRange(0, 0);
    else el.setSelectionRange(len, len);
  } catch {
    // Some input types don't support selection.
  }
}

/**
 * Top of the activity bar, only while a shared script is open: a hollow green ring when live
 * and alone, a solid green dot with a count when others are here, amber when offline, red
 * when it needs attention.
 */
function renderLiveIndicator() {
  let el = els.activity.querySelector('.live-indicator');
  if (!state.online || !state.project) {
    el?.remove();
    return;
  }
  if (!el) {
    el = h('div', { class: 'live-indicator', role: 'status' });
    els.activity.prepend(el);
  }
  const others = state.status === 'live' ? othersHere() : [];
  const kind =
    state.status === 'live' ? (others.length ? 'together' : 'alone')
      : state.status === 'connecting' || state.status === 'offline' ? 'offline'
        : 'problem';
  const title = {
    together: `Live: saving to the shared script. Here now: ${others.join(', ')}`,
    alone: 'Live: saving to the shared script. Nobody else is here right now.',
    offline: state.status === 'connecting' ? 'Connecting to the shared script…' : 'Offline: your changes are kept and will sync when you reconnect.',
    problem: state.status === 'signin' ? 'Not syncing: sign in again (click the status bar).' : 'This script is no longer shared.',
  }[kind];
  el.className = `live-indicator ${kind}${el.classList.contains('pulse') ? ' pulse' : ''}`;
  el.title = title;
  el.setAttribute('aria-label', title);
  const dot = h('span', { class: 'live-dot' });
  if (others.length) el.replaceChildren(dot, h('span', { class: 'live-count' }, String(others.length)));
  else el.replaceChildren(dot);
}

/** "Gus joined": a small note beside the indicator for a few seconds, and a pulse. */
function announce(text) {
  renderLiveIndicator();
  const el = els.activity.querySelector('.live-indicator');
  if (!el) return;
  el.classList.remove('pulse');
  void el.offsetWidth; // restart the animation
  el.classList.add('pulse');
  document.querySelector('.live-note')?.remove();
  const r = el.getBoundingClientRect();
  const note = h('div', { class: 'live-note', role: 'status', style: { top: `${Math.round(r.top + r.height / 2)}px`, left: `${Math.round(r.right + 6)}px` } }, text);
  document.body.append(note);
  setTimeout(() => note.remove(), 4000);
}

function renderActivity() {
  els.activity.replaceChildren(
    ...SECTIONS.map((s, i) =>
      h(
        'button',
        {
          class: `act${state.ui.section === s.id ? ' active' : ''}`,
          type: 'button',
          title: `${s.label} (${keys(`Ctrl+${i + 1}`)})`,
          'aria-label': s.label,
          'aria-pressed': String(state.ui.section === s.id),
          onclick: () => selectSection(s.id),
        },
        icon(s.icon, 24),
      ),
    ),
    h('div', { class: 'spacer' }),
    h(
      'button',
      { class: 'act', type: 'button', title: 'Keyboard shortcuts (F1)', 'aria-label': 'Keyboard shortcuts', onclick: showShortcuts },
      icon('keyboard', 22),
    ),
    IS_WEB
      ? h(
          'button',
          { class: 'act', type: 'button', title: 'Menu', 'aria-label': 'Menu', onclick: (e) => showWebMenu(e.currentTarget) },
          icon('menu', 22),
        )
      : null,
  );
}

/** The browser version's stand-in for the File and Edit menus. */
function showWebMenu(anchor) {
  const { canShare, isTouch } = window.scripto;
  // Sharing online needs the Scripto server and, on this device, the admin key (see README).
  const online = onlineAvailable() && isAdmin()
    ? [
        '-',
        state.online
          ? { label: 'Sharing Settings…', action: () => handleMenu('sharingSettings') }
          : { label: 'Share Online…', action: () => handleMenu('shareOnline') },
        { label: 'Shared Scripts…', action: () => handleMenu('sharedScripts') },
        { label: 'Remove Admin Key from This Device', action: () => handleMenu('forgetAdminKey') },
      ]
    : [];
  showMenu(anchor, [
    { label: 'New Project…', hint: keys('Ctrl+N'), action: () => handleMenu('new') },
    { label: 'Open Project…', hint: keys('Ctrl+O'), action: () => handleMenu('open') },
    { label: 'Save Project As…', hint: keys('Ctrl+Shift+S'), action: () => handleMenu('saveAs') },
    // On a touch screen the share sheet is also where Save to Files lives, so one item does both.
    canShare ? { label: 'Share Project File…', action: () => handleMenu('shareProject') } : null,
    !canShare || !isTouch ? { label: 'Download Project File', action: () => handleMenu('downloadProject') } : null,
    '-',
    { label: 'Export Episode as Fountain…', action: () => handleMenu('exportFountain') },
    { label: 'Print / Save Episode as PDF…', hint: keys('Ctrl+P'), action: () => handleMenu('exportPdf') },
    { label: 'Export Episode Subtitles…', action: () => handleMenu('exportSubtitles') },
    { label: 'Export Episode for Unreal…', action: () => handleMenu('exportUnreal') },
    '-',
    { label: 'Undo', hint: keys('Ctrl+Z'), action: () => handleMenu('undo') },
    { label: 'Redo', hint: keys(IS_MAC ? 'Ctrl+Shift+Z' : 'Ctrl+Y'), action: () => handleMenu('redo') },
    '-',
    { label: 'Keyboard Shortcuts', hint: 'F1', action: () => handleMenu('shortcuts') },
    ...online,
  ].filter(Boolean));
}

function renderEditor() {
  const { section } = state.ui;
  const view =
    section === 'series'
      ? renderSeries()
      : section === 'characters'
        ? renderCharacters()
        : section === 'locations'
          ? renderLocations()
          : renderScript();
  els.editor.replaceChildren(view);
}

function formatRuntime(seconds) {
  const m = Math.floor(seconds / 60);
  const s = String(seconds % 60).padStart(2, '0');
  return `${m}:${s}`;
}

function renderStatus() {
  if (!state.project) return;
  const name = state.online
    ? `Shared: ${state.online.title.trim() || 'Untitled Series'}`
    : state.path ? state.path.split(/[\\/]/).pop() : 'Unsaved project';
  const others = othersHere();
  const labels = {
    saved: 'Saved',
    pending: 'Saving…',
    saving: 'Saving…',
    error: 'Save failed',
    unsaved: `Not saved: use ${IS_WEB ? 'Menu' : 'File'} › Save Project As…`,
    // A shared script
    connecting: 'Connecting…',
    live: others.length ? `Live · ${others.join(', ')}` : 'Live',
    offline: 'Offline: changes will sync',
    signin: 'Sign in to sync',
    stopped: 'No longer shared',
  };
  const ep = currentEpisode();
  let info = null;
  if (ep) {
    const st = episodeStats(ep);
    info = `${st.scenes} scene${st.scenes === 1 ? '' : 's'} · ${st.lines} line${st.lines === 1 ? '' : 's'} · ${st.words} words · ≈ ${formatRuntime(st.seconds)} runtime`;
  }
  const parts = [
    h('span', { class: 'status-file', title: state.path || '' }, name),
    info ? h('span', { class: 'status-info' }, info) : null,
    h('span', { class: 'spacer' }),
    state.status === 'signin'
      ? h('button', { class: `status-save ${state.status}`, type: 'button', onclick: showSignIn }, h('span', { class: 'status-dot' }), labels.signin)
      : h('span', { class: `status-save ${state.status}` }, h('span', { class: 'status-dot' }), labels[state.status]),
  ];
  els.status.replaceChildren(...parts.filter(Boolean));
  renderLiveIndicator();
}

function renderAll() {
  if (!state.project) return;
  fixUi();
  closeMenu();

  const active = document.activeElement;
  const fkey = active?.dataset?.fkey;
  const caret = fkey && typeof active.selectionStart === 'number' ? [active.selectionStart, active.selectionEnd] : null;
  const scrollTop = els.editor.querySelector('.scroll')?.scrollTop ?? 0;
  const key = viewKey();

  els.app.classList.toggle('no-sidebar', !state.ui.sidebar);
  renderActivity();
  renderLiveIndicator();
  renderSidebar(els.sidebar);
  renderEditor();
  renderStatus();
  document.title = `${state.project.series.title.trim() || 'Untitled Series'} — Scripto`;

  const scroller = els.editor.querySelector('.scroll');
  if (scroller && key === lastViewKey) scroller.scrollTop = scrollTop;
  lastViewKey = key;

  const want = state.ui.focus;
  state.ui.focus = null;
  if (want) applyFocus(want.key, want.caret);
  else if (fkey) applyFocus(fkey, caret);

  if (state.ui.scrollTo) {
    els.editor.querySelector(state.ui.scrollTo)?.scrollIntoView({ block: 'nearest' });
    state.ui.scrollTo = null;
  }
  afterRender();
}

setHooks({
  render: renderAll,
  sidebar: () => {
    if (!state.project) return;
    renderSidebar(els.sidebar);
    afterRender();
  },
  status: renderStatus,
});

// ------------------------------------------------------------ navigation --

function selectSection(id) {
  if (state.ui.section === id && state.ui.sidebar) state.ui.sidebar = false;
  else {
    state.ui.section = id;
    state.ui.sidebar = true;
  }
  renderAll();
}

function showShortcuts() {
  const rows = [
    ['Script', null],
    ['Enter', 'Add the line'],
    ['Shift+Enter', 'New line inside the same line'],
    ['Tab / Shift+Tab', 'Next / previous speaker'],
    ['Alt+1 … Alt+9', 'Pick a character'],
    ['Alt+0', 'Stage direction'],
    ['Name: text', 'Type a name and colon to pick the speaker'],
    ['Enter (in a line)', 'Add the next line right after it'],
    ['Alt+↑ / Alt+↓', 'Move a line up or down'],
    ['↑ / ↓', 'Move between lines'],
    ['Backspace (empty line)', 'Delete the line'],
    ['Esc', 'Stop inserting mid-scene'],
    ['Ctrl+Enter', 'Jump to the line box'],
    ['Locations', null],
    ['Enter (in an asset)', 'Add the next asset'],
    ['Backspace (empty asset)', 'Delete the asset'],
    ['App', null],
    ['Ctrl+1 / 2 / 3 / 4', 'Series / Characters / Locations / Episodes'],
    ['Ctrl+B', 'Show or hide the sidebar'],
    [IS_MAC ? 'Ctrl+Z / Ctrl+Shift+Z' : 'Ctrl+Z / Ctrl+Y', 'Undo / Redo'],
    ['Ctrl+P', 'Export the episode as PDF'],
    ['Ctrl+N / Ctrl+O', 'New / Open project'],
  ];
  showModal(
    'Keyboard shortcuts',
    h(
      'table',
      { class: 'shortcuts' },
      rows.map(([k, v]) =>
        v == null
          ? h('tr', null, h('th', { colspan: '2' }, k))
          : h('tr', null, h('td', null, h('kbd', null, keys(k))), h('td', null, v)),
      ),
    ),
  );
}

// -------------------------------------------------------------- projects --

function loadProject(path, text) {
  let project;
  try {
    project = normalize(JSON.parse(text));
  } catch (err) {
    alert(`Couldn't open ${path}.\n\n${err.message}`);
    return false;
  }
  leaveOnline();
  state.path = path;
  state.status = 'saved';
  showProject(project);
  return true;
}

/** Show a project from the start. Shared scripts come here from collab/online.js, already live. */
function showProject(project) {
  state.project = project;
  if (state.online) state.path = null;
  state.ui.episodeId = null;
  state.ui.characterId = null;
  state.ui.locationId = null;
  state.ui.activeSceneId = null;
  state.ui.insertAfter = null;
  state.ui.draft = '';
  state.ui.expanded = new Set(project.episodes[0] ? [project.episodes[0].id] : []);
  resetHistory();
  lastViewKey = null;
  renderAll();
}

async function openProject() {
  flushSync();
  await saveNow();
  const result = await window.scripto.open();
  if (!result) return;
  if (result.online) {
    if (result.online !== state.online?.id) await openOnline(result.online);
    return;
  }
  if (loadProject(result.path, result.data)) await window.scripto.adopt(result.path);
}

async function newProjectFlow() {
  flushSync();
  await saveNow();
  const fresh = newProject();
  const path = await window.scripto.saveAs(JSON.stringify(fresh, null, 2), {
    title: 'Create New Project',
    name: 'New Series',
  });
  if (!path) return;
  loadProject(path, JSON.stringify(fresh));
  state.ui.section = 'series';
  state.ui.seriesPage = 'overview';
  state.ui.focus = { key: 'series-title', caret: 'all' };
  renderAll();
  document.querySelector('[data-fkey="series-title"]')?.select();
}

async function saveAs() {
  if (state.online) {
    // A shared script stays shared; this saves a copy in this browser.
    const copy = await window.scripto.saveAs(serialize(), { title: 'Save a Copy', name: state.project.series.title });
    if (copy) toast(`Saved a copy as ${copy}. The shared script is still open.`);
    return;
  }
  const path = await window.scripto.saveAs(serialize(), { name: state.project.series.title });
  if (!path) return;
  state.path = path;
  state.status = 'saved';
  renderStatus();
  toast(`Saved as ${path.split(/[\\/]/).pop()}`);
}

const projectFileName = () =>
  `${state.path ? state.path.replace(/\.scripto$/, '') : state.project.series.title.trim() || 'My Series'}.scripto`;

/**
 * Web only: send the .scripto file to a collaborator (Mail, Messages, AirDrop…).
 * Runs straight from the menu tap, with no waiting first, or the browser refuses
 * to open the share sheet.
 */
async function shareProject() {
  flushSync();
  const name = projectFileName();
  try {
    await window.scripto.share(name, serialize());
  } catch (err) {
    console.warn('Share failed, downloading instead:', err);
    try {
      const file = await window.scripto.download(name, serialize());
      if (file) toast(`Couldn't open the share sheet, so ${file} was downloaded. Attach it to a message to send it.`);
    } catch (err2) {
      console.error(err2);
      toast('Share failed.');
    }
  }
}

/** Web only: give the user the .scripto file, to back up or move to another device. */
async function downloadProject() {
  flushSync();
  const name = projectFileName();
  try {
    const file = await window.scripto.download(name, serialize());
    if (file) toast(`Downloaded ${file}`);
  } catch (err) {
    console.error(err);
    toast('Download failed.');
  }
}

function withEpisode(fn) {
  const ep = currentEpisode();
  if (ep) fn(ep);
  else toast('Open an episode first.');
}

// ------------------------------------------------------- commands & keys --

function handleUndoRedo(which) {
  const el = document.activeElement;
  if (isTextField(el)) document.execCommand(which);
  else if (!(which === 'undo' ? undo() : redo())) toast(which === 'undo' ? 'Nothing to undo' : 'Nothing to redo');
}

function handleMenu(action) {
  if (!state.project) return;
  if (action.startsWith('section:')) {
    state.ui.section = action.slice(8);
    state.ui.sidebar = true;
    renderAll();
    return;
  }
  switch (action) {
    case 'new': return newProjectFlow();
    case 'open': return openProject();
    case 'saveAs': return saveAs();
    case 'shareProject': return shareProject();
    case 'downloadProject': return downloadProject();
    case 'exportFountain': return withEpisode(exportFountain);
    case 'exportPdf': return withEpisode(exportPdf);
    case 'exportSubtitles': return withEpisode(exportSubtitles);
    case 'exportUnreal': return withEpisode(exportUnreal);
    case 'undo': return handleUndoRedo('undo');
    case 'redo': return handleUndoRedo('redo');
    case 'toggleSidebar':
      state.ui.sidebar = !state.ui.sidebar;
      return renderAll();
    case 'shortcuts': return showShortcuts();
    case 'shareOnline': return shareOnline();
    case 'sharingSettings': return showSharingSettings();
    case 'sharedScripts': return showSharedScripts();
    case 'forgetAdminKey': return forgetAdminKey();
    default: return undefined;
  }
}

document.addEventListener('keydown', (e) => {
  const mod = e.ctrlKey || e.metaKey;
  if (!mod || e.altKey) return;
  const k = e.key.toLowerCase();
  if (k === 'enter' && state.ui.section === 'episodes') {
    e.preventDefault();
    focusComposer();
    return;
  }
  if (isTextField(document.activeElement)) return; // Text fields keep their own undo.
  if (k === 'z' && !e.shiftKey) {
    e.preventDefault();
    handleUndoRedo('undo');
  } else if (k === 'y' || (k === 'z' && e.shiftKey)) {
    e.preventDefault();
    handleUndoRedo('redo');
  }
});

window.addEventListener('beforeunload', flushSync);
// iPadOS often suspends a web app without beforeunload, so also save when it's hidden.
window.addEventListener('pagehide', flushSync);
document.addEventListener('visibilitychange', () => document.visibilityState === 'hidden' && flushSync());
window.scripto.onMenu(handleMenu);

// ------------------------------------------------------------------ boot --

async function init() {
  const online = await initOnline({
    showProject,
    announce,
    // The admin stopped sharing: keep this browser's copy as a local project.
    async keepLocalCopy(title, data) {
      const file = await window.scripto.saveCopy(title || 'Shared script', data);
      loadProject(file, data);
    },
  });
  if (online) {
    // /s/<id> links arrive as /?s=<id>. /?admin sets up the admin key on this device.
    const params = new URLSearchParams(location.search);
    const linked = params.get('s');
    const wantsAdmin = params.has('admin');
    if (linked || wantsAdmin) history.replaceState(null, '', location.pathname);
    if (wantsAdmin) askAdminKey();
    if (isValidId(linked) && (await openOnline(linked))) return;
  }
  const initial = await window.scripto.loadInitial();
  if (online && initial.online && (await openOnline(initial.online))) return;
  if (initial.data != null) {
    if (!loadProject(initial.path, initial.data)) {
      // Leave the unreadable file alone; work on a fresh project until Save As.
      state.project = newProject();
      state.path = null;
      state.status = 'unsaved';
      renderAll();
    }
    return;
  }
  // First run: start with a small sample so there's something to play with.
  loadProject(initial.path, JSON.stringify(sampleProject()));
  await saveNow();
}

init().catch((err) => {
  console.error(err);
  document.body.textContent = `Scripto failed to start: ${err.message}`;
});

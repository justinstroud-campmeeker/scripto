// App state, the project model, undo history and autosave.

import { dismissToast } from './dom.js';
import { defaultUnreal, normalizeUnreal, stripCues } from './unreal.js';

export const DIRECTION = '__direction__';

export const PALETTE = [
  '#e5c07b', '#61afef', '#e06c75', '#98c379', '#c678dd',
  '#56b6c2', '#d19a66', '#f78fb3', '#9fa8ff', '#b5e48c',
];

export const state = {
  path: null,
  // A shared script that's open: { id, title }. Null for a project in this browser or on disk.
  online: null,
  project: null,
  // saved | pending | saving | error | unsaved; for a shared script:
  // connecting | live | offline | signin | stopped
  status: 'saved',
  ui: {
    section: 'episodes',
    sidebar: true,
    seriesPage: 'overview',
    characterId: null,
    locationId: null,
    episodeId: null,
    expanded: new Set(),
    activeSceneId: null,
    insertAfter: null,
    speaker: null,
    draft: '',
    autoAlternate: localStorage.getItem('scripto.autoAlternate') !== 'false',
    focus: null,
    scrollTo: null,
  },
};

// ------------------------------------------------------------------ hooks --

const hooks = { render() {}, sidebar() {}, status() {} };
export const setHooks = (h) => Object.assign(hooks, h);
export const render = () => hooks.render();
export const refreshSidebar = () => hooks.sidebar();
export const refreshStatus = () => hooks.status();

/** Ask the next render to focus the element with this data-fkey. */
export function setFocus(key, caret = 'end') {
  state.ui.focus = { key, caret };
}

// ------------------------------------------------------------------ model --

export function uid() {
  return Date.now().toString(36).slice(-5) + Math.random().toString(36).slice(2, 9);
}

export function newProject(title = 'Untitled Series') {
  return {
    app: 'scripto',
    version: 1,
    series: { title, logline: '', background: '', notes: '', timeline: [] },
    characters: [],
    locations: [],
    episodes: [],
    unreal: defaultUnreal(),
  };
}

export function newCharacter(project, name = '') {
  const used = new Set(project.characters.map((c) => c.color));
  const color = PALETTE.find((c) => !used.has(c)) || PALETTE[project.characters.length % PALETTE.length];
  return { id: uid(), name, actor: '', description: '', traits: [], color };
}

export const newLocation = (name = '') => ({ id: uid(), name, description: '', assets: [] });

export const newAsset = (name = '') => ({ id: uid(), name, note: '' });

export const newScene = (heading = '', locationId = null) => ({ id: uid(), heading, locationId, lines: [] });

export const newEpisode = (title = '') => ({ id: uid(), title, synopsis: '', scenes: [newScene()] });

export function newLine(speaker, text) {
  return speaker === DIRECTION
    ? { id: uid(), type: 'direction', text }
    : { id: uid(), type: 'dialogue', characterId: speaker, text };
}

export function newTimelineEvent() {
  return { id: uid(), when: '', title: '', text: '' };
}

export function sampleProject() {
  const p = newProject('The Break Room');
  p.series.logline = 'Two coworkers turn a ten-minute break into a daily crisis.';
  p.series.background =
    'Set almost entirely in the break room of Pell & Sons Office Supply, a company that sells staplers and somehow is still in business.';
  const dana = { ...newCharacter(p, 'Dana'), traits: ['ambitious', 'organized', 'easily rattled'] };
  dana.description = 'Assistant regional manager in her own head. Has a color-coded fridge schedule nobody follows.';
  p.characters.push(dana);
  const gus = { ...newCharacter(p, 'Gus'), traits: ['unbothered', 'philosophical', 'always eating'] };
  gus.description = 'Twelve years in Shipping. Treats every lunch like a spiritual practice.';
  p.characters.push(gus);
  const pell = { ...newCharacter(p, 'Mr. Pell'), traits: ['oblivious', 'loves memos'] };
  pell.description = 'The boss. Communicates mainly through laminated signs.';
  p.characters.push(pell);

  const breakRoom = newLocation('Break Room');
  breakRoom.description = 'Beige. One window that faces a wall. The heart of the show.';
  breakRoom.assets.push(
    { ...newAsset('Microwave'), note: 'Practical: the display has to read 47:00, and it must ding.' },
    { ...newAsset('Fridge'), note: "Dana's color-coded schedule taped to the door." },
    { ...newAsset('Laminated signs'), note: 'From Mr. Pell. At least three on every wall.' },
  );
  p.locations.push(breakRoom);

  p.series.timeline.push(
    { id: uid(), when: 'Before the show', title: 'Dana and Gus are hired the same day', text: 'Only one of them remembers.' },
    { id: uid(), when: 'Episode 1', title: 'The Microwave Incident', text: '' },
  );

  const ep = newEpisode('The Microwave');
  ep.synopsis = 'Gus starts a 47-minute burrito. Dana cannot let it go.';
  const scene = ep.scenes[0];
  scene.heading = 'INT. BREAK ROOM – DAY';
  scene.locationId = breakRoom.id;
  scene.lines.push(
    newLine(DIRECTION, 'DANA stares at the microwave. The display reads 47:00.'),
    newLine(dana.id, 'Who puts a burrito in for forty-seven minutes?'),
    newLine(gus.id, "(entering) It's not a burrito. It's a commitment."),
    newLine(dana.id, "It's a fire hazard."),
    newLine(gus.id, 'Everything worth doing is a fire hazard, Dana.'),
    newLine(DIRECTION, 'The microwave dings. Nobody moves.'),
  );
  p.episodes.push(ep);
  return p;
}

/** Validate and fill in a parsed project file. Throws if it is not a project. */
export function normalize(raw) {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) throw new Error('This is not a Scripto project.');
  const str = (v) => (typeof v === 'string' ? v : '');
  const id = (v) => (typeof v === 'string' && v ? v : uid());
  const objs = (v) => (Array.isArray(v) ? v.filter((x) => x && typeof x === 'object') : []);
  const s = raw.series && typeof raw.series === 'object' ? raw.series : {};
  const locations = objs(raw.locations).map((loc) => ({
    id: id(loc.id),
    name: str(loc.name),
    description: str(loc.description),
    assets: objs(loc.assets).map((a) => ({ id: id(a.id), name: str(a.name), note: str(a.note) })),
  }));
  const locationIds = new Set(locations.map((loc) => loc.id));
  const characters = objs(raw.characters).map((c, i) => ({
    id: id(c.id),
    name: str(c.name),
    actor: str(c.actor),
    description: str(c.description),
    traits: Array.isArray(c.traits) ? c.traits.filter((t) => typeof t === 'string' && t.trim()) : [],
    color: /^#[0-9a-f]{6}$/i.test(c.color) ? c.color : PALETTE[i % PALETTE.length],
  }));

  return {
    app: 'scripto',
    version: 1,
    series: {
      title: str(s.title) || 'Untitled Series',
      logline: str(s.logline),
      background: str(s.background),
      notes: str(s.notes),
      timeline: objs(s.timeline).map((t) => ({ id: id(t.id), when: str(t.when), title: str(t.title), text: str(t.text) })),
    },
    characters,
    locations,
    episodes: objs(raw.episodes).map((e) => ({
      id: id(e.id),
      title: str(e.title),
      synopsis: str(e.synopsis),
      scenes: objs(e.scenes).map((sc) => ({
        id: id(sc.id),
        heading: str(sc.heading),
        locationId: locationIds.has(sc.locationId) ? sc.locationId : null,
        lines: objs(sc.lines).map((l) =>
          l.type === 'direction'
            ? { id: id(l.id), type: 'direction', text: str(l.text) }
            : { id: id(l.id), type: 'dialogue', characterId: str(l.characterId), text: str(l.text) },
        ),
      })),
    })),
    // Every field has to be listed here: anything this function doesn't copy is lost on load.
    unreal: normalizeUnreal(raw.unreal, {
      characterIds: new Set(characters.map((c) => c.id)),
      locationIds,
      makeId: uid,
    }),
  };
}

// ---------------------------------------------------------------- lookups --

export const charById = (id) => state.project.characters.find((c) => c.id === id) || null;
export const episodeById = (id) => state.project.episodes.find((e) => e.id === id) || null;
export const locById = (id) => (id ? state.project.locations.find((l) => l.id === id) || null : null);
export const displayName = (c) => (c?.name.trim() ? c.name.trim() : 'Unnamed');

/** What to call a scene: its heading, else its location's name, else ''. */
export function sceneTitle(scene) {
  return scene.heading.trim() || locById(scene.locationId)?.name.trim().toUpperCase() || '';
}

/** Every scene set at a location, in script order. */
export function locationScenes(locationId) {
  const found = [];
  state.project.episodes.forEach((ep, ei) =>
    ep.scenes.forEach((scene, si) => {
      if (scene.locationId === locationId) found.push({ ep, ei, scene, si });
    }),
  );
  return found;
}

export function currentEpisode() {
  return state.ui.section === 'episodes' ? episodeById(state.ui.episodeId) : null;
}

export function episodeStats(ep) {
  let lines = 0;
  let words = 0;
  for (const scene of ep.scenes) {
    for (const line of scene.lines) {
      lines++;
      const text = stripCues(line.text); // [actor:…] cues aren't spoken
      words += text ? text.split(/\s+/).length : 0;
    }
  }
  // Rough comedy pace: ~150 spoken words a minute, plus a beat per direction.
  const seconds = Math.round((words / 150) * 60);
  return { scenes: ep.scenes.length, lines, words, seconds };
}

/** Keep UI selections pointing at things that exist. Called before each render. */
export function fixUi() {
  const { ui, project } = state;
  if (!charById(ui.characterId)) ui.characterId = project.characters[0]?.id ?? null;
  if (!locById(ui.locationId)) ui.locationId = project.locations[0]?.id ?? null;
  if (!episodeById(ui.episodeId)) ui.episodeId = project.episodes[0]?.id ?? null;
  const ep = episodeById(ui.episodeId);
  const scene = ep?.scenes.find((s) => s.id === ui.activeSceneId);
  if (!scene) ui.activeSceneId = ep?.scenes.at(-1)?.id ?? null;
  const active = ep?.scenes.find((s) => s.id === ui.activeSceneId);
  if (ui.insertAfter && !active?.lines.some((l) => l.id === ui.insertAfter)) ui.insertAfter = null;
  if (ui.speaker !== DIRECTION && !charById(ui.speaker)) ui.speaker = project.characters[0]?.id ?? DIRECTION;
}

// ----------------------------------------------------------- shared script --
// While a shared script is open, collab/online.js takes over committing, undo and saving:
// a commit goes to the shared document, typing waits in its field until it's committed, and
// undo reverses only this person's own commits.

let shared = null;
export const setShared = (handler) => (shared = handler);

// ---------------------------------------------------------------- history --

const UNDO_LIMIT = 100;
const undoStack = [];
const redoStack = [];

/** A structural change: recorded for undo, saved, and re-rendered. */
export function commit(fn, { rerender = true } = {}) {
  if (shared) {
    fn(state.project);
    shared.commit();
    if (rerender) render();
    return;
  }
  undoStack.push(JSON.stringify(state.project));
  if (undoStack.length > UNDO_LIMIT) undoStack.shift();
  redoStack.length = 0;
  fn(state.project);
  scheduleSave();
  if (rerender) render();
}

/** A text edit: saved, but left to the text field's own undo and not re-rendered. */
export function edit(fn) {
  fn(state.project);
  if (shared) shared.draft(fn);
  else scheduleSave();
}

export function undo() {
  // An "Undo" toast would now point at the wrong change.
  dismissToast();
  if (shared) return shared.undo();
  if (!undoStack.length) return false;
  redoStack.push(JSON.stringify(state.project));
  state.project = JSON.parse(undoStack.pop());
  scheduleSave();
  render();
  return true;
}

export function redo() {
  dismissToast();
  if (shared) return shared.redo();
  if (!redoStack.length) return false;
  undoStack.push(JSON.stringify(state.project));
  state.project = JSON.parse(redoStack.pop());
  scheduleSave();
  render();
  return true;
}

export function resetHistory() {
  undoStack.length = 0;
  redoStack.length = 0;
}

// ------------------------------------------------------------------- save --

const SAVE_DELAY = 400;
let saveTimer = null;
let saveChain = Promise.resolve();

export const serialize = () => JSON.stringify(state.project, null, 2);

export function scheduleSave() {
  if (!state.path) {
    state.status = 'unsaved';
    refreshStatus();
    return;
  }
  state.status = 'pending';
  refreshStatus();
  clearTimeout(saveTimer);
  saveTimer = setTimeout(saveNow, SAVE_DELAY);
}

export function saveNow() {
  if (shared) {
    shared.flush();
    return Promise.resolve();
  }
  clearTimeout(saveTimer);
  saveTimer = null;
  if (!state.path) return saveChain;
  const file = state.path;
  const data = serialize();
  state.status = 'saving';
  refreshStatus();
  saveChain = saveChain
    .then(() => window.scripto.save(file, data))
    .then(() => {
      if (!saveTimer && state.status === 'saving') state.status = 'saved';
    })
    .catch((err) => {
      console.error(err);
      state.status = 'error';
    })
    .finally(refreshStatus);
  return saveChain;
}

/** Write any pending change right now (used when the window closes). */
export function flushSync() {
  if (shared) return shared.flush();
  if (!saveTimer || !state.path) return;
  clearTimeout(saveTimer);
  saveTimer = null;
  if (window.scripto.saveSync(state.path, serialize())) state.status = 'saved';
}

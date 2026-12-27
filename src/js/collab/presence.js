// Who's here and where: a coloured outline and name tag on the field each other person is in,
// and a dot on their scene in the sidebar. See docs/collaboration-design.md §5 (Working).
//
// Each copy's awareness state (y-protocols) is { user: { name, color }, at: { fkey, sceneId } }.
// `at` says which field (data-fkey) the person is in, if any, and which scene they're on.

import { h } from '../dom.js';
import { state, PALETTE } from '../store.js';

let awareness = null;
let layer = null;
let marked = [];
let frame = 0;

// When each other person was last in each field: name → { fkey, at }. Says who most likely
// committed a line someone else was typing in.
const lastIn = new Map();

export function startPresence(aw) {
  awareness = aw;
  pickColour();
  aw.on('change', onChange);
  document.addEventListener('focusin', updateLocal);
  document.addEventListener('focusout', onFocusOut);
  window.addEventListener('resize', schedule);
  document.addEventListener('scroll', schedule, true);
  updateLocal();
}

export function stopPresence() {
  if (!awareness) return;
  awareness.off('change', onChange);
  document.removeEventListener('focusin', updateLocal);
  document.removeEventListener('focusout', onFocusOut);
  window.removeEventListener('resize', schedule);
  document.removeEventListener('scroll', schedule, true);
  awareness = null;
  lastIn.clear();
  clearMarks();
  layer?.remove();
  layer = null;
}

/** The other people here now: [{ id, name, color, at }]. */
export function others() {
  if (!awareness) return [];
  const list = [];
  awareness.getStates().forEach((s, id) => {
    if (id !== awareness.clientID && s?.user?.name) list.push({ id, name: s.user.name, color: s.user.color, at: s.at || {} });
  });
  return list;
}

/** The person who was most recently in this field, in the last two minutes, if anyone. */
export function whoWasIn(fkey) {
  let best = null;
  for (const [name, seen] of lastIn) {
    if (seen.fkey === fkey && Date.now() - seen.at < 120_000 && (!best || seen.at > best.at)) best = { name, at: seen.at };
  }
  return best?.name || null;
}

function onChange() {
  for (const p of others()) {
    if (p.at.fkey) lastIn.set(p.name, { fkey: p.at.fkey, at: Date.now() });
  }
  pickColour();
  schedule();
}

// Each person gets a colour from the character palette: by client id, moving on if another
// person already has it.
function pickColour() {
  const user = awareness.getLocalState()?.user;
  if (!user) return;
  const taken = new Set(others().map((p) => p.color));
  let color = user.color;
  if (!color || taken.has(color)) {
    const start = awareness.clientID % PALETTE.length;
    color = PALETTE.map((_, i) => PALETTE[(start + i) % PALETTE.length]).find((c) => !taken.has(c)) || PALETTE[start];
  }
  if (color !== user.color) awareness.setLocalStateField('user', { ...user, color });
}

/** This person's own position: called on focus changes and after each render. */
export function updateLocal() {
  if (!awareness) return;
  const el = document.activeElement;
  const fkey = el?.dataset?.fkey || null;
  const sceneId =
    el?.closest?.('[data-scene-id]')?.dataset.sceneId ||
    (state.ui.section === 'episodes' ? state.ui.activeSceneId : null) ||
    null;
  const at = { fkey, sceneId };
  const old = awareness.getLocalState()?.at || {};
  if (old.fkey !== at.fkey || old.sceneId !== at.sceneId) awareness.setLocalStateField('at', at);
}

function onFocusOut() {
  // Wait for the next focus: moving between fields would otherwise send two updates.
  setTimeout(updateLocal, 0);
}

/** Redraw the marks, on the next frame. Also call after each render. */
export function schedule() {
  if (!awareness || frame) return;
  frame = requestAnimationFrame(() => {
    frame = 0;
    draw();
  });
}

function clearMarks() {
  for (const el of marked) {
    el.classList.remove('peer-here');
    el.style.removeProperty('--peer');
  }
  marked = [];
  document.querySelectorAll('.peer-dots').forEach((d) => d.remove());
  layer?.replaceChildren();
}

function draw() {
  clearMarks();
  if (!awareness) return;
  if (!layer) {
    layer = h('div', { class: 'presence-layer', 'aria-hidden': 'true' });
    document.body.append(layer);
  }
  const people = others();
  const byField = new Map();
  const byScene = new Map();
  for (const p of people) {
    if (p.at.fkey) byField.set(p.at.fkey, [...(byField.get(p.at.fkey) || []), p]);
    if (p.at.sceneId) byScene.set(p.at.sceneId, [...(byScene.get(p.at.sceneId) || []), p]);
  }

  const editor = document.getElementById('editor');
  const view = editor?.getBoundingClientRect();
  for (const [fkey, here] of byField) {
    const el = document.querySelector(`[data-fkey="${CSS.escape(fkey)}"]`);
    if (!el) continue;
    el.classList.add('peer-here');
    el.style.setProperty('--peer', here[0].color);
    marked.push(el);
    const r = el.getBoundingClientRect();
    if (!view || r.bottom < view.top || r.top > view.bottom) continue; // scrolled out of sight
    layer.append(
      h(
        'div',
        { class: 'peer-tag', style: { left: `${Math.round(r.left)}px`, top: `${Math.round(r.top) - 17}px`, background: here[0].color } },
        here.map((p) => p.name).join(', '),
      ),
    );
  }

  for (const [sceneId, here] of byScene) {
    const row = document.querySelector(`[data-scene-row="${CSS.escape(sceneId)}"]`);
    if (!row) continue;
    const dots = h('span', { class: 'peer-dots', title: `${here.map((p) => p.name).join(', ')} ${here.length === 1 ? 'is' : 'are'} here` });
    for (const p of here) dots.append(h('span', { class: 'peer-dot', style: { background: p.color } }));
    row.querySelector('.tree-label')?.after(dots);
  }
}

import { h, icon, iconButton, showMenu, toast, keys } from '../dom.js';
import {
  state, commit, edit, render, refreshSidebar, refreshStatus, setFocus, undo,
  DIRECTION, charById, displayName, currentEpisode, newScene, newLine, newCharacter,
  locById, newLocation, sceneTitle,
} from '../store.js';
import { addEpisode } from '../sidebar.js';
import { exportFountain, exportPdf, exportSubtitles } from '../export.js';

// Live references into the most recent render, so small UI changes (switching
// speaker, moving the insert point) don't need a full re-render.
let chrome = null;

// --------------------------------------------------------------- helpers --

const speakerIds = () => [...state.project.characters.map((c) => c.id), DIRECTION];
const speakerName = (id) => (id === DIRECTION ? 'Direction' : displayName(charById(id)));
const speakerColor = (id) => (id === DIRECTION ? null : charById(id)?.color);
const activeScene = (ep) => ep.scenes.find((s) => s.id === state.ui.activeSceneId) || null;

function matchSpeaker(raw) {
  const name = raw.trim().toLowerCase();
  if (!name) return null;
  const chars = state.project.characters;
  const exact = chars.find((c) => c.name.trim().toLowerCase() === name);
  if (exact) return exact.id;
  const byFirst = chars.filter((c) => c.name.trim().split(/\s+/)[0].toLowerCase() === name);
  if (byFirst.length === 1) return byFirst[0].id;
  if (['direction', 'action', 'stage'].includes(name)) return DIRECTION;
  return null;
}

/** After a line is added, guess who talks next: usually the other person. */
function nextSpeaker(scene, line) {
  const used = line.type === 'direction' ? DIRECTION : line.characterId;
  if (!state.ui.autoAlternate) return used;
  const before = scene.lines
    .slice(0, scene.lines.indexOf(line))
    .filter((l) => l.type === 'dialogue' && charById(l.characterId))
    .reverse();
  if (line.type === 'direction') {
    const last = before[0];
    if (!last) return DIRECTION;
    const other = before.find((l) => l.characterId !== last.characterId);
    return other ? other.characterId : last.characterId;
  }
  const other = before.find((l) => l.characterId !== line.characterId);
  return other ? other.characterId : line.characterId;
}

// ------------------------------------------------------ in-place updates --

function setActiveScene(id) {
  if (state.ui.activeSceneId === id) return;
  state.ui.activeSceneId = id;
  state.ui.insertAfter = null;
  syncTarget();
  refreshSidebar();
}

function syncTarget() {
  if (!chrome) return;
  const { ep, root } = chrome;
  const scene = activeScene(ep);
  for (const [id, el] of chrome.sceneEls) el.classList.toggle('active', id === state.ui.activeSceneId);
  root.querySelectorAll('.line.insert-point').forEach((el) => el.classList.remove('insert-point'));

  const parts = [];
  if (scene) {
    const n = ep.scenes.indexOf(scene) + 1;
    const title = sceneTitle(scene);
    parts.push(`Scene ${n}${title ? ` · ${title.toUpperCase()}` : ''}`);
  } else {
    parts.push('New scene');
  }
  const after = state.ui.insertAfter;
  if (after && scene) {
    root.querySelector(`[data-line-id="${after}"]`)?.classList.add('insert-point');
    parts.push(`after line ${scene.lines.findIndex((l) => l.id === after) + 1}`);
  }
  chrome.target.textContent = parts.join(' · ');
  chrome.clearInsert.hidden = !after;
}

function syncComposer() {
  if (!chrome) return;
  const sp = state.ui.speaker;
  for (const [id, el] of chrome.chips) el.classList.toggle('selected', id === sp);
  chrome.speakerLabel.textContent = speakerName(sp);
  const color = speakerColor(sp);
  if (color) chrome.speakerLabel.style.setProperty('--c', color);
  else chrome.speakerLabel.style.removeProperty('--c');
  chrome.composer.classList.toggle('is-direction', sp === DIRECTION);
  chrome.ta.placeholder =
    sp === DIRECTION ? 'Describe what happens…' : `What does ${speakerName(sp)} say?`;
  syncTarget();
}

function pickSpeaker(id) {
  if (id == null) return;
  state.ui.speaker = id;
  syncComposer();
  chrome?.ta.focus();
}

function cycleSpeaker(dir) {
  const ids = speakerIds();
  const i = ids.indexOf(state.ui.speaker);
  pickSpeaker(ids[(i + dir + ids.length) % ids.length]);
}

// --------------------------------------------------------------- actions --

function submit(ep, ta) {
  let text = ta.value.trim();
  if (!text) return;
  let speaker = state.ui.speaker;

  // "Name: line" picks the speaker on the fly.
  const m = text.match(/^([^:\n]{1,40}):\s*([\s\S]*)$/);
  if (m) {
    const who = matchSpeaker(m[1]);
    if (who) {
      speaker = who;
      text = m[2].trim();
    }
  }
  if (!text) {
    ta.value = state.ui.draft = '';
    pickSpeaker(speaker);
    return;
  }

  const line = newLine(speaker, text);
  commit(() => {
    let scene = activeScene(ep);
    if (!scene) {
      scene = newScene();
      ep.scenes.push(scene);
    }
    const at = state.ui.insertAfter ? scene.lines.findIndex((l) => l.id === state.ui.insertAfter) : -1;
    if (at >= 0 && at < scene.lines.length - 1) {
      scene.lines.splice(at + 1, 0, line);
      state.ui.insertAfter = line.id;
    } else {
      scene.lines.push(line);
      state.ui.insertAfter = null;
    }
    state.ui.activeSceneId = scene.id;
    state.ui.speaker = nextSpeaker(scene, line);
    state.ui.draft = '';
    state.ui.scrollTo = `[data-line-id="${line.id}"]`;
    setFocus('composer');
  });
}

function moveLine(ep, scene, line, dir, caret) {
  const si = ep.scenes.indexOf(scene);
  const i = scene.lines.indexOf(line);
  const target =
    dir < 0 && i === 0 ? ep.scenes[si - 1] : dir > 0 && i === scene.lines.length - 1 ? ep.scenes[si + 1] : scene;
  if (!target) return;
  if (caret) setFocus(`line:${line.id}`, caret);
  commit(() => {
    scene.lines.splice(i, 1);
    if (target === scene) scene.lines.splice(i + dir, 0, line);
    else if (dir < 0) target.lines.push(line);
    else target.lines.unshift(line);
    state.ui.activeSceneId = target.id;
    state.ui.scrollTo = `[data-line-id="${line.id}"]`;
  });
}

function deleteLine(scene, line, { fromKeyboard = false } = {}) {
  const i = scene.lines.indexOf(line);
  const prev = scene.lines[i - 1];
  if (fromKeyboard) setFocus(prev ? `line:${prev.id}` : 'composer', 'end');
  commit(() => {
    scene.lines.splice(i, 1);
    if (state.ui.insertAfter === line.id) state.ui.insertAfter = prev?.id ?? null;
  });
  if (!fromKeyboard) toast('Line deleted', { label: 'Undo', run: undo });
}

function insertBelow(scene, line) {
  state.ui.activeSceneId = scene.id;
  state.ui.insertAfter = line.id;
  setFocus('composer');
  render();
}

function changeLineSpeaker(anchor, line) {
  const items = state.project.characters.map((c, i) => ({
    label: displayName(c),
    color: c.color,
    hint: i < 9 ? keys(`Alt+${i + 1}`) : null,
    active: line.type === 'dialogue' && line.characterId === c.id,
    action: () =>
      commit(() => {
        line.type = 'dialogue';
        line.characterId = c.id;
      }),
  }));
  if (items.length) items.push('-');
  items.push({
    label: 'Stage direction',
    hint: keys('Alt+0'),
    active: line.type === 'direction',
    action: () =>
      commit(() => {
        line.type = 'direction';
        delete line.characterId;
      }),
  });
  showMenu(anchor, items, { returnFocus: document.querySelector(`[data-fkey="line:${line.id}"]`) });
}

function deleteEpisode(ep) {
  const n = state.project.episodes.indexOf(ep) + 1;
  if (!confirm(`Delete Episode ${n}${ep.title.trim() ? `, “${ep.title.trim()}”` : ''}?\n\nYou can undo this with ${keys('Ctrl+Z')}.`)) return;
  commit((p) => {
    const i = p.episodes.indexOf(ep);
    p.episodes.splice(i, 1);
    state.ui.episodeId = p.episodes[Math.min(i, p.episodes.length - 1)]?.id ?? null;
    state.ui.activeSceneId = null;
    state.ui.insertAfter = null;
  });
}

function moveEpisode(ep, dir) {
  commit((p) => {
    const i = p.episodes.indexOf(ep);
    p.episodes.splice(i, 1);
    p.episodes.splice(i + dir, 0, ep);
  });
}

function addScene(ep) {
  const scene = newScene();
  commit(() => {
    ep.scenes.push(scene);
    state.ui.activeSceneId = scene.id;
    state.ui.insertAfter = null;
    state.ui.scrollTo = `[data-scene-id="${scene.id}"]`;
    setFocus(`scene:${scene.id}`);
  });
}

function moveScene(ep, scene, dir) {
  commit(() => {
    const i = ep.scenes.indexOf(scene);
    ep.scenes.splice(i, 1);
    ep.scenes.splice(i + dir, 0, scene);
    state.ui.scrollTo = `[data-scene-id="${scene.id}"]`;
  });
}

function deleteScene(ep, scene) {
  commit(() => {
    ep.scenes.splice(ep.scenes.indexOf(scene), 1);
  });
  toast('Scene deleted', { label: 'Undo', run: undo });
}

// ------------------------------------------------------------- keyboard --

const caretAtStart = (ta) => ta.selectionStart === 0 && ta.selectionEnd === 0;
const caretAtEnd = (ta) => ta.selectionStart === ta.value.length && ta.selectionEnd === ta.value.length;

function focusSibling(from, dir) {
  const all = [...document.querySelectorAll('.line-text, [data-fkey="composer"]')];
  const next = all[all.indexOf(from) + dir];
  if (!next) return false;
  next.focus();
  const pos = dir < 0 ? next.value.length : 0;
  next.setSelectionRange(pos, pos);
  return true;
}

function lineKeydown(e, ep, scene, line) {
  const ta = e.target;
  if (e.isComposing) return;
  if (e.key === 'Enter' && !e.shiftKey) {
    e.preventDefault();
    insertBelow(scene, line);
  } else if (e.altKey && (e.key === 'ArrowUp' || e.key === 'ArrowDown')) {
    e.preventDefault();
    moveLine(ep, scene, line, e.key === 'ArrowUp' ? -1 : 1, [ta.selectionStart, ta.selectionEnd]);
  } else if (e.key === 'Backspace' && ta.value === '') {
    e.preventDefault();
    deleteLine(scene, line, { fromKeyboard: true });
  } else if (e.key === 'ArrowUp' && caretAtStart(ta)) {
    if (focusSibling(ta, -1)) e.preventDefault();
  } else if (e.key === 'ArrowDown' && caretAtEnd(ta)) {
    if (focusSibling(ta, 1)) e.preventDefault();
  } else if (e.key === 'Escape') {
    ta.blur();
  }
}

function composerKeydown(e, ep) {
  const ta = e.target;
  if (e.isComposing) return;
  if (e.key === 'Enter' && !e.shiftKey) {
    e.preventDefault();
    submit(ep, ta);
  } else if (e.key === 'Tab') {
    e.preventDefault();
    cycleSpeaker(e.shiftKey ? -1 : 1);
  } else if (e.altKey && /^Digit\d$/.test(e.code)) {
    e.preventDefault();
    const d = Number(e.code.slice(5));
    pickSpeaker(d === 0 ? DIRECTION : state.project.characters[d - 1]?.id);
  } else if (e.key === 'Escape') {
    e.preventDefault();
    if (state.ui.insertAfter) {
      state.ui.insertAfter = null;
      syncTarget();
    } else ta.blur();
  } else if (e.key === 'ArrowUp' && !ta.value) {
    const scene = activeScene(ep);
    const target = state.ui.insertAfter || scene?.lines.at(-1)?.id;
    const el = target && document.querySelector(`[data-fkey="line:${target}"]`);
    if (el) {
      e.preventDefault();
      el.focus();
      el.setSelectionRange(el.value.length, el.value.length);
    }
  } else if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'z' && !e.shiftKey && !ta.value) {
    // Nothing typed yet: Ctrl+Z takes back the last added line.
    e.preventDefault();
    undo();
  }
}

// ------------------------------------------------------------------ view --

function lineRow(ep, scene, line) {
  const isDir = line.type === 'direction';
  const ch = isDir ? null : charById(line.characterId);
  const speaker = h(
    'button',
    {
      class: `speaker${isDir ? ' dir' : ''}${!isDir && !ch ? ' missing' : ''}`,
      type: 'button',
      tabindex: '-1',
      title: 'Change speaker',
      style: { '--c': ch?.color },
      onclick: (e) => changeLineSpeaker(e.currentTarget, line),
    },
    isDir ? 'action' : ch ? displayName(ch) : 'Unknown',
  );
  const text = h('textarea', {
    class: 'line-text',
    rows: '1',
    value: line.text,
    placeholder: isDir ? 'Stage direction' : 'Dialogue',
    dataset: { fkey: `line:${line.id}` },
    oninput: (e) => edit(() => {
      line.text = e.target.value;
      refreshStatus();
    }),
    onkeydown: (e) => lineKeydown(e, ep, scene, line),
  });
  const actions = h(
    'div',
    { class: 'row-actions' },
    iconButton('insert', 'Add a line after this one (Enter)', () => insertBelow(scene, line)),
    iconButton('up', keys('Move up (Alt+↑)'), () => moveLine(ep, scene, line, -1)),
    iconButton('down', keys('Move down (Alt+↓)'), () => moveLine(ep, scene, line, 1)),
    iconButton('trash', 'Delete line', () => deleteLine(scene, line), 'danger'),
  );
  return h(
    'div',
    {
      class: `line ${isDir ? 'direction' : 'dialogue'}${state.ui.insertAfter === line.id ? ' insert-point' : ''}`,
      dataset: { lineId: line.id },
    },
    speaker,
    text,
    actions,
  );
}

function setSceneLocation(scene, locationId) {
  commit(() => {
    scene.locationId = locationId;
  });
}

function locationPicker(scene) {
  const loc = locById(scene.locationId);
  const name = loc ? loc.name.trim() || 'Unnamed' : null;

  const input = h('input', {
    class: 'chip-input scene-loc-input',
    placeholder: 'Location name, then Enter',
    onkeydown: (e) => {
      if (e.key === 'Enter') {
        e.preventDefault();
        const typed = input.value.trim();
        if (!typed) return;
        const existing = state.project.locations.find((l) => l.name.trim().toLowerCase() === typed.toLowerCase());
        const fresh = existing ? null : newLocation(typed);
        commit((p) => {
          if (fresh) p.locations.push(fresh);
          scene.locationId = (existing || fresh).id;
          setFocus(`scene:${scene.id}`);
        });
      } else if (e.key === 'Escape') {
        e.preventDefault();
        restore();
      }
    },
    onblur: () => restore(),
  });
  const restore = () => input.isConnected && input.replaceWith(button);

  const startNew = () => {
    input.value = '';
    button.replaceWith(input);
    input.focus();
  };

  const openMenu = (anchor) => {
    const items = state.project.locations.map((l) => ({
      label: l.name.trim() || 'Unnamed',
      active: l.id === scene.locationId,
      action: () => setSceneLocation(scene, l.id),
    }));
    if (items.length) items.push('-');
    items.push({ label: 'New location…', action: startNew });
    if (loc) {
      items.push(
        { label: `Open ${name}`, action: () => {
          state.ui.section = 'locations';
          state.ui.locationId = loc.id;
          render();
        } },
        { label: 'No location', action: () => setSceneLocation(scene, null) },
      );
    }
    showMenu(anchor, items, { returnFocus: anchor });
  };

  const tip = loc
    ? [
        `Location: ${name}`,
        loc.description.trim(),
        loc.assets.filter((a) => a.name.trim()).map((a) => `• ${a.name.trim()}`).join('\n'),
      ]
        .filter(Boolean)
        .join('\n\n')
    : 'Set the location';
  const button = h(
    'button',
    {
      class: `scene-loc${loc ? '' : ' unset'}`,
      type: 'button',
      title: tip,
      onclick: (e) => openMenu(e.currentTarget),
    },
    icon('location', 13),
    h('span', { class: 'scene-loc-name' }, name || 'Location'),
  );
  return button;
}

function sceneSection(ep, scene, si) {
  const last = ep.scenes.length - 1;
  const loc = locById(scene.locationId);
  const el = h(
    'section',
    {
      class: `scene${scene.id === state.ui.activeSceneId ? ' active' : ''}`,
      dataset: { sceneId: scene.id },
      onfocusin: () => setActiveScene(scene.id),
      onpointerdown: () => setActiveScene(scene.id),
    },
    h(
      'div',
      { class: 'scene-head' },
      h('span', { class: 'scene-num' }, String(si + 1)),
      h('input', {
        class: 'scene-heading',
        value: scene.heading,
        placeholder: loc?.name.trim() ? `INT. ${loc.name.trim().toUpperCase()} – DAY` : 'INT. LOCATION – DAY',
        spellcheck: 'false',
        dataset: { fkey: `scene:${scene.id}` },
        oninput: (e) => edit(() => {
          scene.heading = e.target.value;
          refreshSidebar();
          syncTarget();
        }),
        onkeydown: (e) => {
          if (e.key === 'Enter') {
            e.preventDefault();
            state.ui.insertAfter = null;
            syncTarget();
            chrome?.ta.focus();
          }
        },
      }),
      locationPicker(scene),
      h(
        'div',
        { class: 'row-actions' },
        si > 0 ? iconButton('up', 'Move scene up', () => moveScene(ep, scene, -1)) : null,
        si < last ? iconButton('down', 'Move scene down', () => moveScene(ep, scene, 1)) : null,
        iconButton('trash', 'Delete scene', () => deleteScene(ep, scene), 'danger'),
      ),
    ),
    h(
      'div',
      { class: 'lines' },
      scene.lines.length
        ? scene.lines.map((line) => lineRow(ep, scene, line))
        : h('div', { class: 'lines-empty' }, 'Empty scene. Type in the box below to add the first line.'),
    ),
  );
  chrome.sceneEls.set(scene.id, el);
  return el;
}

function episodeHeader(ep) {
  const eps = state.project.episodes;
  const i = eps.indexOf(ep);
  return h(
    'header',
    { class: 'ep-head' },
    h(
      'div',
      { class: 'ep-head-top' },
      h('span', { class: 'eyebrow' }, `Episode ${i + 1}`),
      h(
        'div',
        { class: 'row-actions always' },
        i > 0 ? iconButton('up', 'Move episode earlier', () => moveEpisode(ep, -1)) : null,
        i < eps.length - 1 ? iconButton('down', 'Move episode later', () => moveEpisode(ep, 1)) : null,
        iconButton('download', 'Export episode', (e) =>
          showMenu(e.currentTarget, [
            { label: 'Export as PDF…', hint: keys('Ctrl+P'), action: () => exportPdf(ep) },
            { label: 'Export as Fountain…', action: () => exportFountain(ep) },
            { label: 'Export subtitles (.srt)…', action: () => exportSubtitles(ep) },
          ]),
        ),
        iconButton('trash', 'Delete episode', () => deleteEpisode(ep), 'danger'),
      ),
    ),
    h('input', {
      class: 'title-input',
      value: ep.title,
      placeholder: 'Episode title',
      dataset: { fkey: 'ep-title' },
      oninput: (e) => edit(() => {
        ep.title = e.target.value;
        refreshSidebar();
      }),
      onkeydown: (e) => {
        if (e.key === 'Enter') {
          e.preventDefault();
          chrome?.ta.focus();
        }
      },
    }),
    h('textarea', {
      class: 'prose synopsis',
      rows: '1',
      value: ep.synopsis,
      placeholder: 'Synopsis: what goes wrong this time?',
      dataset: { fkey: 'ep-synopsis' },
      oninput: (e) => edit(() => (ep.synopsis = e.target.value)),
    }),
  );
}

function newCharacterChip() {
  const button = h(
    'button',
    { class: 'chip add', type: 'button', title: 'Add a character', onmousedown: (e) => e.preventDefault() },
    '+ Character',
  );
  const restore = () => input.isConnected && input.replaceWith(button);
  const input = h('input', {
    class: 'chip-input',
    placeholder: 'Name, then Enter',
    onkeydown: (e) => {
      if (e.key === 'Enter') {
        e.preventDefault();
        const name = input.value.trim();
        if (!name) return;
        const c = newCharacter(state.project, name);
        commit((p) => {
          p.characters.push(c);
          state.ui.speaker = c.id;
          setFocus('composer');
        });
      } else if (e.key === 'Escape') {
        e.preventDefault();
        restore();
        chrome?.ta.focus();
      }
    },
    onblur: restore,
  });
  button.addEventListener('click', () => {
    input.value = '';
    button.replaceWith(input);
    input.focus();
  });
  return button;
}

function composer(ep) {
  const chips = h(
    'div',
    { class: 'chips' },
    state.project.characters.map((c, i) => {
      const el = h(
        'button',
        {
          class: 'chip',
          type: 'button',
          style: { '--c': c.color },
          title: i < 9 ? `${displayName(c)} (${keys(`Alt+${i + 1}`)})` : displayName(c),
          onmousedown: (e) => e.preventDefault(),
          onclick: () => pickSpeaker(c.id),
        },
        h('span', { class: 'dot' }),
        displayName(c),
        i < 9 ? h('kbd', null, String(i + 1)) : null,
      );
      chrome.chips.set(c.id, el);
      return el;
    }),
    (() => {
      const el = h(
        'button',
        {
          class: 'chip dir',
          type: 'button',
          title: keys('Stage direction (Alt+0)'),
          onmousedown: (e) => e.preventDefault(),
          onclick: () => pickSpeaker(DIRECTION),
        },
        'Direction',
        h('kbd', null, '0'),
      );
      chrome.chips.set(DIRECTION, el);
      return el;
    })(),
    newCharacterChip(),
  );

  chrome.target = h('span', { class: 'target-label' });
  chrome.clearInsert = h(
    'button',
    {
      class: 'link small',
      type: 'button',
      title: 'Add to the end of the scene instead (Esc)',
      onmousedown: (e) => e.preventDefault(),
      onclick: () => {
        state.ui.insertAfter = null;
        syncTarget();
      },
    },
    'add at end instead',
  );
  chrome.speakerLabel = h('span', { class: 'composer-speaker', title: keys('Tab / Shift+Tab to change') });
  chrome.ta = h('textarea', {
    class: 'composer-input',
    rows: '1',
    value: state.ui.draft,
    dataset: { fkey: 'composer' },
    oninput: (e) => (state.ui.draft = e.target.value),
    onkeydown: (e) => composerKeydown(e, ep),
  });

  chrome.composer = h(
    'div',
    { class: 'composer' },
    h(
      'div',
      { class: 'composer-meta' },
      icon('scene', 13),
      chrome.target,
      chrome.clearInsert,
      h('span', { class: 'spacer' }),
      h(
        'label',
        { class: 'toggle', title: 'After each line, pick the other person in the conversation' },
        h('input', {
          type: 'checkbox',
          checked: state.ui.autoAlternate,
          onchange: (e) => {
            state.ui.autoAlternate = e.target.checked;
            localStorage.setItem('scripto.autoAlternate', String(e.target.checked));
            chrome?.ta.focus();
          },
        }),
        'Auto-alternate speakers',
      ),
    ),
    chips,
    h(
      'div',
      { class: 'composer-row' },
      chrome.speakerLabel,
      chrome.ta,
      h(
        'button',
        { class: 'btn primary', type: 'button', onmousedown: (e) => e.preventDefault(), onclick: () => submit(ep, chrome.ta) },
        'Add',
      ),
    ),
    h(
      'div',
      { class: 'composer-hint' },
      h('span', null, h('kbd', null, 'Enter'), ' add'),
      h('span', null, h('kbd', null, keys('Shift+Enter')), ' new line'),
      h('span', null, h('kbd', null, 'Tab'), ' next speaker'),
      h('span', null, h('kbd', null, keys('Alt+1–9')), ' pick speaker'),
      h('span', null, h('kbd', null, keys('Alt+0')), ' direction'),
      h('span', null, 'Or type ', h('kbd', null, 'Name: line')),
    ),
  );
  return chrome.composer;
}

export function renderScript() {
  const ep = currentEpisode();
  if (!ep) {
    chrome = null;
    return h(
      'div',
      { class: 'view' },
      h(
        'div',
        { class: 'scroll' },
        h(
          'div',
          { class: 'empty' },
          h('h2', null, 'No episodes yet'),
          h('p', { class: 'muted' }, 'Start with a pilot. Somebody is about to make a terrible decision.'),
          h('button', { class: 'btn primary', type: 'button', onclick: addEpisode }, 'New episode'),
        ),
      ),
    );
  }

  chrome = { ep, chips: new Map(), sceneEls: new Map() };
  const scroll = h(
    'div',
    { class: 'scroll' },
    h(
      'div',
      { class: 'script' },
      episodeHeader(ep),
      h('div', { class: 'scenes' }, ep.scenes.map((scene, si) => sceneSection(ep, scene, si))),
      h('button', { class: 'btn ghost add-scene', type: 'button', onclick: () => addScene(ep) }, '+ Add scene'),
    ),
  );
  const comp = composer(ep);
  chrome.root = h('div', { class: 'view script-view' }, scroll, comp);
  syncComposer();
  return chrome.root;
}

export function focusComposer() {
  chrome?.ta.focus();
}

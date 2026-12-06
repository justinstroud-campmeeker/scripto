import { h, iconButton, toast, keys } from '../dom.js';
import {
  state, commit, edit, undo, render, refreshSidebar, setFocus,
  locById, newAsset, locationScenes, sceneTitle,
} from '../store.js';
import { addLocation } from '../sidebar.js';

const locName = (loc) => loc.name.trim() || 'this location';

function deleteLocation(loc) {
  const n = locationScenes(loc.id).length;
  const warning = n ? `\n\n${n} scene${n === 1 ? ' is' : 's are'} set here. They will keep their lines and headings.` : '';
  if (!confirm(`Delete ${locName(loc)}?${warning}\n\nYou can undo this with ${keys('Ctrl+Z')}.`)) return;
  commit((p) => {
    p.locations = p.locations.filter((x) => x.id !== loc.id);
    for (const ep of p.episodes) for (const scene of ep.scenes) if (scene.locationId === loc.id) scene.locationId = null;
    state.ui.locationId = null;
  });
}

function assetsField(loc) {
  const { assets } = loc;

  const add = (after = assets.length - 1) =>
    commit(() => {
      const a = newAsset();
      assets.splice(after + 1, 0, a);
      setFocus(`asset-name:${a.id}`);
    });

  const remove = (i, { fromKeyboard = false } = {}) => {
    const prev = assets[i - 1];
    if (fromKeyboard) setFocus(prev ? `asset-name:${prev.id}` : 'loc-desc', 'end');
    commit(() => assets.splice(i, 1));
    if (!fromKeyboard) toast('Asset deleted', { label: 'Undo', run: undo });
  };

  const move = (i, d) =>
    commit(() => {
      const [a] = assets.splice(i, 1);
      assets.splice(i + d, 0, a);
    });

  const keydown = (e, i, field) => {
    const a = assets[i];
    if (e.isComposing) return;
    if (e.key === 'Enter') {
      e.preventDefault();
      add(i);
    } else if (e.key === 'Backspace' && field === 'name' && !a.name && !a.note) {
      e.preventDefault();
      remove(i, { fromKeyboard: true });
    } else if (e.altKey && (e.key === 'ArrowUp' || e.key === 'ArrowDown')) {
      const d = e.key === 'ArrowUp' ? -1 : 1;
      if (i + d < 0 || i + d >= assets.length) return;
      e.preventDefault();
      setFocus(`asset-${field}:${a.id}`, [e.target.selectionStart, e.target.selectionEnd]);
      move(i, d);
    }
  };

  return h(
    'div',
    { class: 'field' },
    h('span', { class: 'field-label' }, 'Assets'),
    assets.length
      ? h(
          'ul',
          { class: 'assets' },
          assets.map((a, i) =>
            h(
              'li',
              { class: 'asset' },
              h('span', { class: 'asset-bullet' }),
              h('input', {
                class: 'asset-name',
                value: a.name,
                placeholder: 'Prop, set piece or wardrobe',
                dataset: { fkey: `asset-name:${a.id}` },
                oninput: (e) => edit(() => {
                  a.name = e.target.value;
                  refreshSidebar();
                }),
                onkeydown: (e) => keydown(e, i, 'name'),
              }),
              h('input', {
                class: 'asset-note',
                value: a.note,
                placeholder: 'Notes',
                dataset: { fkey: `asset-note:${a.id}` },
                oninput: (e) => edit(() => (a.note = e.target.value)),
                onkeydown: (e) => keydown(e, i, 'note'),
              }),
              h(
                'div',
                { class: 'row-actions' },
                i > 0 ? iconButton('up', keys('Move up (Alt+↑)'), () => move(i, -1)) : null,
                i < assets.length - 1 ? iconButton('down', keys('Move down (Alt+↓)'), () => move(i, 1)) : null,
                iconButton('trash', 'Delete asset', () => remove(i), 'danger'),
              ),
            ),
          ),
        )
      : h('p', { class: 'muted assets-empty' }, 'Props, set pieces and anything else this place needs on the day.'),
    h('button', { class: 'btn ghost', type: 'button', onclick: () => add() }, '+ Add asset'),
  );
}

function usedIn(loc) {
  const scenes = locationScenes(loc.id);
  return h(
    'div',
    { class: 'field' },
    h('span', { class: 'field-label' }, 'Scenes here'),
    scenes.length
      ? h(
          'div',
          { class: 'appearances' },
          scenes.map(({ ep, ei, scene, si }) =>
            h(
              'button',
              {
                class: 'chip-link',
                type: 'button',
                onclick: () => {
                  state.ui.section = 'episodes';
                  state.ui.episodeId = ep.id;
                  state.ui.activeSceneId = scene.id;
                  state.ui.insertAfter = null;
                  state.ui.expanded.add(ep.id);
                  state.ui.scrollTo = `[data-scene-id="${scene.id}"]`;
                  render();
                },
              },
              h('span', { class: 'ep-index' }, String(ei + 1)),
              ep.title.trim() || 'Untitled',
              h('span', { class: 'muted' }, ` · Scene ${si + 1}${scene.heading.trim() ? `: ${sceneTitle(scene)}` : ''}`),
            ),
          ),
        )
      : h('span', { class: 'muted' }, 'No scenes yet. Pick this location from a scene’s header in an episode.'),
  );
}

function locationEditor(loc) {
  return h(
    'div',
    { class: 'doc' },
    h('div', { class: 'eyebrow' }, 'Location'),
    h(
      'div',
      { class: 'char-head' },
      h('input', {
        class: 'title-input',
        value: loc.name,
        placeholder: 'Location name',
        spellcheck: 'false',
        dataset: { fkey: 'loc-name' },
        oninput: (e) => edit(() => {
          loc.name = e.target.value;
          refreshSidebar();
        }),
        onkeydown: (e) => {
          if (e.key === 'Enter') {
            e.preventDefault();
            document.querySelector('[data-fkey="loc-desc"]')?.focus();
          }
        },
      }),
      iconButton('trash', 'Delete location', () => deleteLocation(loc), 'danger'),
    ),
    h(
      'label',
      { class: 'field' },
      h('span', { class: 'field-label' }, 'Description'),
      h('textarea', {
        class: 'prose',
        value: loc.description,
        placeholder: 'What does it look like? What is always broken here?',
        dataset: { fkey: 'loc-desc' },
        oninput: (e) => edit(() => (loc.description = e.target.value)),
      }),
    ),
    assetsField(loc),
    usedIn(loc),
  );
}

export function renderLocations() {
  const loc = locById(state.ui.locationId);
  const body = loc
    ? locationEditor(loc)
    : h(
        'div',
        { class: 'empty' },
        h('h2', null, 'No locations yet'),
        h('p', { class: 'muted' }, 'A sitcom needs a couch, a counter, or a break room nobody wants to be in.'),
        h('button', { class: 'btn primary', type: 'button', onclick: addLocation }, 'Add a location'),
      );
  return h('div', { class: 'view' }, h('div', { class: 'scroll' }, body));
}

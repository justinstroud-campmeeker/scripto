import { h, icon, iconButton } from './dom.js';
import {
  state, commit, render, refreshSidebar, setFocus,
  newCharacter, newEpisode, newLocation, displayName, episodeStats, sceneTitle, locationScenes,
} from './store.js';

export function addCharacter() {
  const c = newCharacter(state.project);
  commit((p) => {
    p.characters.push(c);
    state.ui.section = 'characters';
    state.ui.characterId = c.id;
    setFocus('char-name');
  });
}

export function addLocation() {
  const loc = newLocation();
  commit((p) => {
    p.locations.push(loc);
    state.ui.section = 'locations';
    state.ui.locationId = loc.id;
    setFocus('loc-name');
  });
}

export function addEpisode() {
  const ep = newEpisode();
  commit((p) => {
    p.episodes.push(ep);
    state.ui.section = 'episodes';
    state.ui.episodeId = ep.id;
    state.ui.activeSceneId = ep.scenes[0].id;
    state.ui.insertAfter = null;
    state.ui.expanded.add(ep.id);
    setFocus('ep-title');
  });
}

function header(title, actions = []) {
  return h('div', { class: 'side-head' }, h('span', { class: 'side-title' }, title), h('div', { class: 'side-actions' }, actions));
}

function row({ label, sub, active, onclick, lead, badge, indent = 0, dataset, extraClass = '' }) {
  return h(
    'div',
    {
      class: `tree-row${active ? ' active' : ''} ${extraClass}`.trim(),
      style: { '--indent': indent },
      role: 'button',
      tabindex: '0',
      dataset,
      onclick,
      onkeydown: (e) => {
        if (e.key === 'Enter' || e.key === ' ') {
          e.preventDefault();
          onclick(e);
        }
      },
    },
    lead,
    h('span', { class: 'tree-label' }, label, sub ? h('span', { class: 'tree-sub' }, sub) : null),
    badge != null ? h('span', { class: 'badge' }, badge) : null,
  );
}

function seriesSidebar() {
  const pages = [
    ['overview', 'Overview', 'info'],
    ['timeline', 'Timeline', 'clock'],
    ['notes', 'Notes', 'notes'],
    ['unreal', 'Unreal Engine', 'cube'],
  ];
  return [
    header('Series'),
    h(
      'div',
      { class: 'tree' },
      h('div', { class: 'tree-caption' }, state.project.series.title || 'Untitled Series'),
      pages.map(([id, label, ic]) =>
        row({
          label,
          lead: icon(ic, 15),
          active: state.ui.seriesPage === id,
          badge: id === 'timeline' ? state.project.series.timeline.length || null : null,
          onclick: () => {
            state.ui.seriesPage = id;
            render();
          },
        }),
      ),
    ),
  ];
}

function charactersSidebar() {
  const { characters } = state.project;
  return [
    header('Characters', [iconButton('plus', 'New character', addCharacter)]),
    h(
      'div',
      { class: 'tree' },
      characters.length
        ? characters.map((c) =>
            row({
              label: displayName(c),
              sub: c.actor.trim() ? c.actor.trim() : null,
              lead: h('span', { class: 'dot', style: { '--c': c.color } }),
              active: state.ui.characterId === c.id,
              onclick: () => {
                state.ui.characterId = c.id;
                render();
              },
            }),
          )
        : h('div', { class: 'side-empty' }, 'No characters yet.', h('button', { class: 'link', type: 'button', onclick: addCharacter }, 'Add one')),
    ),
  ];
}

function locationsSidebar() {
  const { locations } = state.project;
  return [
    header('Locations', [iconButton('plus', 'New location', addLocation)]),
    h(
      'div',
      { class: 'tree' },
      locations.length
        ? locations.map((loc) => {
            const n = loc.assets.filter((a) => a.name.trim()).length;
            return row({
              label: loc.name.trim() || 'Unnamed',
              sub: n ? `${n} asset${n === 1 ? '' : 's'}` : null,
              lead: icon('location', 15),
              badge: locationScenes(loc.id).length || null,
              active: state.ui.locationId === loc.id,
              onclick: () => {
                state.ui.locationId = loc.id;
                render();
              },
            });
          })
        : h('div', { class: 'side-empty' }, 'No locations yet.', h('button', { class: 'link', type: 'button', onclick: addLocation }, 'Add one')),
    ),
  ];
}

function episodesSidebar() {
  const { episodes } = state.project;
  const { ui } = state;
  const rows = [];
  episodes.forEach((ep, i) => {
    const open = ui.expanded.has(ep.id);
    const active = ui.episodeId === ep.id;
    rows.push(
      row({
        label: ep.title.trim() || 'Untitled',
        active: active && !open,
        badge: episodeStats(ep).lines || null,
        lead: [
          h(
            'button',
            {
              class: 'twisty',
              type: 'button',
              title: open ? 'Collapse' : 'Expand',
              tabindex: '-1',
              onclick: (e) => {
                e.stopPropagation();
                if (open) ui.expanded.delete(ep.id);
                else ui.expanded.add(ep.id);
                refreshSidebar();
              },
            },
            icon(open ? 'chevronDown' : 'chevronRight', 14),
          ),
          h('span', { class: 'ep-index' }, String(i + 1)),
        ],
        onclick: () => {
          if (ui.episodeId !== ep.id) {
            ui.episodeId = ep.id;
            ui.activeSceneId = null;
            ui.insertAfter = null;
          }
          ui.expanded.add(ep.id);
          render();
        },
      }),
    );
    if (open) {
      ep.scenes.forEach((scene, si) => {
        rows.push(
          row({
            label: sceneTitle(scene) || `Scene ${si + 1}`,
            indent: 1,
            extraClass: sceneTitle(scene) ? 'scene-row' : '',
            dataset: { sceneRow: scene.id },
            lead: h('span', { class: 'scene-index' }, String(si + 1)),
            active: active && ui.activeSceneId === scene.id,
            badge: scene.lines.length || null,
            onclick: () => {
              if (ui.episodeId !== ep.id) ui.insertAfter = null;
              ui.episodeId = ep.id;
              ui.activeSceneId = scene.id;
              ui.scrollTo = `[data-scene-id="${scene.id}"]`;
              render();
            },
          }),
        );
      });
    }
  });

  return [
    header('Episodes', [iconButton('plus', 'New episode', addEpisode)]),
    h(
      'div',
      { class: 'tree' },
      rows.length
        ? rows
        : h('div', { class: 'side-empty' }, 'No episodes yet.', h('button', { class: 'link', type: 'button', onclick: addEpisode }, 'Write the pilot')),
    ),
  ];
}

export function renderSidebar(root) {
  const { section } = state.ui;
  const content =
    section === 'series'
      ? seriesSidebar()
      : section === 'characters'
        ? charactersSidebar()
        : section === 'locations'
          ? locationsSidebar()
          : episodesSidebar();
  root.replaceChildren(...content);
}

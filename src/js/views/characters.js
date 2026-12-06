import { h, iconButton, keys } from '../dom.js';
import { state, commit, edit, render, refreshSidebar, setFocus, charById, displayName } from '../store.js';
import { addCharacter } from '../sidebar.js';

function usage(characterId) {
  const episodes = [];
  let total = 0;
  state.project.episodes.forEach((ep, i) => {
    let n = 0;
    for (const scene of ep.scenes) for (const line of scene.lines) if (line.characterId === characterId) n++;
    if (n) episodes.push({ ep, index: i, n });
    total += n;
  });
  return { episodes, total };
}

function deleteCharacter(c) {
  const { total } = usage(c.id);
  const warning = total
    ? `\n\n${displayName(c)} has ${total} line${total === 1 ? '' : 's'}. Those lines will stay, marked UNKNOWN.`
    : '';
  if (!confirm(`Delete ${displayName(c)}?${warning}\n\nYou can undo this with ${keys('Ctrl+Z')}.`)) return;
  commit((p) => {
    p.characters = p.characters.filter((x) => x.id !== c.id);
    state.ui.characterId = null;
  });
}

function traitsField(c) {
  const add = (input) => {
    const parts = input.value.split(',').map((t) => t.trim()).filter(Boolean);
    if (!parts.length) return;
    commit(() => {
      for (const t of parts) if (!c.traits.some((x) => x.toLowerCase() === t.toLowerCase())) c.traits.push(t);
      setFocus('trait-input');
    });
  };
  const remove = (i) =>
    commit(() => {
      c.traits.splice(i, 1);
      setFocus('trait-input');
    });

  return h(
    'div',
    { class: 'field' },
    h('span', { class: 'field-label' }, 'Traits'),
    h(
      'div',
      { class: 'tags', onclick: (e) => e.currentTarget.querySelector('input')?.focus() },
      c.traits.map((t, i) =>
        h('span', { class: 'tag', style: { '--c': c.color } }, t, h('button', { class: 'tag-x', type: 'button', title: `Remove “${t}”`, onclick: () => remove(i) }, '×')),
      ),
      h('input', {
        class: 'tag-input',
        placeholder: c.traits.length ? 'Add trait…' : 'e.g. vain, loyal, terrible at lying',
        dataset: { fkey: 'trait-input' },
        onkeydown: (e) => {
          if (e.key === 'Enter' || e.key === ',') {
            e.preventDefault();
            add(e.target);
          } else if (e.key === 'Backspace' && !e.target.value && c.traits.length) {
            remove(c.traits.length - 1);
          }
        },
      }),
    ),
  );
}

function characterEditor(c) {
  const { episodes, total } = usage(c.id);
  return h(
    'div',
    { class: 'doc' },
    h('div', { class: 'eyebrow' }, 'Character'),
    h(
      'div',
      { class: 'char-head' },
      h(
        'label',
        { class: 'swatch', title: 'Color', style: { '--c': c.color } },
        h('input', {
          type: 'color',
          value: c.color,
          oninput: (e) =>
            edit(() => {
              c.color = e.target.value;
              e.target.parentElement.style.setProperty('--c', c.color);
              refreshSidebar();
            }),
          onchange: () => render(),
        }),
      ),
      h('input', {
        class: 'title-input',
        value: c.name,
        placeholder: 'Character name',
        spellcheck: 'false',
        dataset: { fkey: 'char-name' },
        oninput: (e) => edit(() => {
          c.name = e.target.value;
          refreshSidebar();
        }),
      }),
      iconButton('trash', 'Delete character', () => deleteCharacter(c), 'danger'),
    ),
    h(
      'label',
      { class: 'field' },
      h('span', { class: 'field-label' }, 'Played by'),
      h('input', {
        class: 'text-input',
        value: c.actor,
        placeholder: 'Actor name',
        dataset: { fkey: 'char-actor' },
        oninput: (e) => edit(() => {
          c.actor = e.target.value;
          refreshSidebar();
        }),
      }),
    ),
    h(
      'label',
      { class: 'field' },
      h('span', { class: 'field-label' }, 'Description'),
      h('textarea', {
        class: 'prose',
        value: c.description,
        placeholder: 'Who are they? What do they want? What always goes wrong?',
        dataset: { fkey: 'char-desc' },
        oninput: (e) => edit(() => (c.description = e.target.value)),
      }),
    ),
    traitsField(c),
    h(
      'div',
      { class: 'field' },
      h('span', { class: 'field-label' }, 'Appearances'),
      total
        ? h(
            'div',
            { class: 'appearances' },
            episodes.map(({ ep, index, n }) =>
              h(
                'button',
                {
                  class: 'chip-link',
                  type: 'button',
                  onclick: () => {
                    state.ui.section = 'episodes';
                    state.ui.episodeId = ep.id;
                    state.ui.activeSceneId = null;
                    state.ui.insertAfter = null;
                    render();
                  },
                },
                h('span', { class: 'ep-index' }, String(index + 1)),
                ep.title.trim() || 'Untitled',
                h('span', { class: 'muted' }, ` · ${n} line${n === 1 ? '' : 's'}`),
              ),
            ),
          )
        : h('span', { class: 'muted' }, 'No lines yet.'),
    ),
  );
}

export function renderCharacters() {
  const c = charById(state.ui.characterId);
  const body = c
    ? characterEditor(c)
    : h(
        'div',
        { class: 'empty' },
        h('h2', null, 'No characters yet'),
        h('p', { class: 'muted' }, 'Every sitcom needs at least two people who should not share a room.'),
        h('button', { class: 'btn primary', type: 'button', onclick: addCharacter }, 'Add a character'),
      );
  return h('div', { class: 'view' }, h('div', { class: 'scroll' }, body));
}

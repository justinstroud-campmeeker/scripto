// Series › Unreal Engine: link Scripto characters, locations, animations and other
// actors to assets in an Unreal project, for File › Export Episode for Unreal.

import { h, iconButton, toast } from '../dom.js';
import { state, commit, edit, undo, uid, render, setFocus, displayName } from '../store.js';
import { cueUsage, nameKey, CAMERA } from '../unreal.js';

const cueName = (name) => nameKey(name) || 'name';

function pathInput({ value, placeholder, fkey, onInput, wide, list }) {
  return h('input', {
    list,
    class: `text-input map-input${wide ? ' wide' : ''}`,
    value,
    placeholder,
    spellcheck: 'false',
    autocapitalize: 'off',
    dataset: { fkey },
    oninput: (e) => edit(() => onInput(e.target.value)),
  });
}

function section(title, hint, ...body) {
  return h(
    'section',
    { class: 'map-section' },
    h('h2', { class: 'map-title' }, title),
    hint ? h('p', { class: 'muted map-hint' }, hint) : null,
    body,
  );
}

function settings(u) {
  return h(
    'div',
    { class: 'map-settings' },
    h(
      'label',
      { class: 'field' },
      h('span', { class: 'field-label' }, 'Frame rate'),
      h('input', {
        class: 'text-input map-fps',
        type: 'number',
        min: '1',
        max: '240',
        value: String(u.fps),
        dataset: { fkey: 'ue-fps' },
        oninput: (e) => edit(() => {
          const n = Math.round(Number(e.target.value));
          if (n >= 1 && n <= 240) u.fps = n;
        }),
      }),
    ),
    h(
      'label',
      { class: 'field grow' },
      h('span', { class: 'field-label' }, 'Folder for generated sequences and audio'),
      pathInput({ value: u.contentPath, placeholder: '/Game/Scripto', fkey: 'ue-content', onInput: (v) => (u.contentPath = v), wide: true }),
    ),
  );
}

function charactersSection(p, u) {
  const rows = p.characters.map((c) => {
    const m = u.characters[c.id] || (u.characters[c.id] = { asset: '', mark: '', idleSitting: '', idleStanding: '' });
    return h(
      'div',
      { class: 'map-char' },
      h(
        'div',
        { class: 'map-row' },
        h('span', { class: 'map-name' }, h('span', { class: 'dot', style: { '--c': c.color } }), displayName(c), h('code', { class: 'map-cue' }, `[actor:${cueName(c.name)}]`)),
        pathInput({ value: m.asset, placeholder: '/Game/Characters/…/BP_Name or a Skeletal Mesh', fkey: `ue-char:${c.id}`, onInput: (v) => (m.asset = v), wide: true }),
        pathInput({ value: m.mark, placeholder: `MARK_${(c.name.trim() || 'Name').replace(/\W+/g, '')}`, fkey: `ue-mark:${c.id}`, onInput: (v) => (m.mark = v) }),
      ),
      h(
        'div',
        { class: 'map-row' },
        h('span', { class: 'map-sub muted' }, 'Idles'),
        pathInput({ value: m.idleSitting ?? '', placeholder: 'Idle when sitting: animation name or path', fkey: `ue-idle-sit:${c.id}`, onInput: (v) => (m.idleSitting = v), list: 'ue-anim-names' }),
        pathInput({ value: m.idleStanding ?? '', placeholder: 'Idle when standing', fkey: `ue-idle-stand:${c.id}`, onInput: (v) => (m.idleStanding = v), list: 'ue-anim-names' }),
      ),
    );
  });
  return section(
    'Characters',
    'The Blueprint or Skeletal Mesh to spawn for each character, and the label of the actor in the level where they start (a Target Point works well). Leave the mark blank to use the name shown. ' +
      'Idles loop whenever no [anim:…] is playing: the sitting one after an animation whose name says sitting, otherwise the standing one.',
    h('div', { class: 'map-head' }, h('span', null, 'Character'), h('span', null, 'Unreal asset'), h('span', null, 'Start mark')),
    rows.length ? rows : h('p', { class: 'muted' }, 'No characters yet.'),
  );
}

function locationsSection(p, u) {
  const rows = p.locations.map((loc) => {
    const m = u.locations[loc.id] || (u.locations[loc.id] = { map: '' });
    return h(
      'div',
      { class: 'map-row two' },
      h('span', { class: 'map-name' }, loc.name.trim() || 'Unnamed'),
      pathInput({ value: m.map, placeholder: '/Game/Maps/L_Name', fkey: `ue-loc:${loc.id}`, onInput: (v) => (m.map = v), wide: true }),
    );
  });
  return section(
    'Locations',
    'The level each location is built in. Scenes at a location are built with its level open.',
    h('div', { class: 'map-head two' }, h('span', null, 'Location'), h('span', null, 'Level')),
    rows.length ? rows : h('p', { class: 'muted' }, 'No locations yet.'),
  );
}

/** Animations and other actors: editable lists of name → Unreal thing. */
function listSection({ title, hint, list, field, placeholder, cue, unmapped, addLabel, headLabel }) {
  const add = (name = '') =>
    commit(() => {
      const row = { id: uid(), name, [field]: '' };
      list.push(row);
      setFocus(name ? `ue-${field}:${row.id}` : `ue-name:${row.id}`);
    });
  const remove = (i) => {
    commit(() => list.splice(i, 1));
    toast('Mapping deleted', { label: 'Undo', run: undo });
  };
  return section(
    title,
    hint,
    h('div', { class: 'map-head list' }, h('span', null, 'Name in the script'), h('span', null, headLabel), h('span')),
    list.map((row, i) =>
      h(
        'div',
        { class: 'map-row list' },
        h('input', {
          class: 'text-input map-input',
          value: row.name,
          placeholder: 'name',
          spellcheck: 'false',
          autocapitalize: 'off',
          dataset: { fkey: `ue-name:${row.id}` },
          oninput: (e) => edit(() => (row.name = e.target.value)),
          onchange: () => render(), // refresh the "not mapped" list
        }),
        pathInput({ value: row[field], placeholder, fkey: `ue-${field}:${row.id}`, onInput: (v) => (row[field] = v), wide: true }),
        iconButton('trash', 'Delete mapping', () => remove(i), 'danger'),
      ),
    ),
    unmapped.length
      ? h(
          'div',
          { class: 'map-unmapped' },
          h('span', { class: 'muted' }, 'Used in the script but not mapped: '),
          unmapped.map((name) =>
            h('button', { class: 'chip-link', type: 'button', title: `Add a mapping for ${name}`, onclick: () => add(name) }, `+ ${cue(name)}`),
          ),
        )
      : null,
    h('button', { class: 'btn ghost', type: 'button', onclick: () => add() }, addLabel),
  );
}

function cueHelp() {
  const ex = [
    ['direction: [actor:michael] is [anim:sitting_at_bar]', 'Michael plays the sitting_at_bar animation once, then loops his idle.'],
    ['direction: [actor:michael] [anim:sit_down,sitting_at_bar]', 'Michael plays sit_down, then sitting_at_bar, crossfaded.'],
    ['direction: [actor:camera][lookat][actor:michael]', 'Cut to a camera on Michael. It holds until the next camera cue.'],
    ['direction: [actor:joe][lookat][actor:michael]', 'Joe turns to face Michael.'],
    ['michael: Hey joe, what’s up?', 'Placeholder audio, timed at 150 words a minute.'],
    ['michael: [audio:VO_Michael_001] Hey joe, what’s up?', 'Uses that Sound asset (a name or a path) and its real length instead.'],
  ];
  return section(
    'Cues in the script',
    'Write cues in a stage direction. Words between cues are ignored. A scene with no camera cues cuts to whoever is talking.',
    h('table', { class: 'map-help' }, ex.map(([code, what]) => h('tr', null, h('td', null, h('code', null, code)), h('td', { class: 'muted' }, what)))),
  );
}

export function renderUnrealPage() {
  const p = state.project;
  const u = p.unreal;
  const usage = cueUsage(p);
  const mappedAnims = new Set(u.animations.map((a) => nameKey(a.name)));
  const charKeys = new Set();
  for (const c of p.characters) {
    charKeys.add(nameKey(c.name));
    charKeys.add(nameKey(c.name.trim().split(/\s+/)[0]));
  }
  const mappedActors = new Set(u.actors.map((a) => nameKey(a.name)));
  const unmappedAnims = [...usage.anims].filter(([k]) => !mappedAnims.has(k)).map(([, v]) => v.name);
  const unmappedActors = [...usage.actors]
    .filter(([k]) => k !== CAMERA && !charKeys.has(k) && !mappedActors.has(k))
    .map(([, v]) => v.name);

  return h(
    'div',
    { class: 'doc wide' },
    h('div', { class: 'eyebrow' }, 'Series'),
    h('h1', null, 'Unreal Engine'),
    h(
      'p',
      { class: 'muted' },
      'Link the show to assets in your Unreal project, then use ',
      h('b', null, 'Export Episode for Unreal…'),
      ' and run the importer in the Unreal Editor to get a rough Level Sequence. ',
      'Paste asset paths as they are, including Unreal’s Copy Reference format.',
    ),
    h('datalist', { id: 'ue-anim-names' }, u.animations.filter((a) => a.name.trim()).map((a) => h('option', { value: a.name.trim() }))),
    settings(u),
    charactersSection(p, u),
    locationsSection(p, u),
    listSection({
      title: 'Animations',
      hint: 'What each [anim:name] plays: an Animation Sequence for the character’s skeleton.',
      list: u.animations,
      field: 'asset',
      placeholder: '/Game/Animations/AS_Name',
      cue: (n) => `[anim:${n}]`,
      unmapped: unmappedAnims,
      addLabel: '+ Add animation',
      headLabel: 'Animation Sequence',
    }),
    listSection({
      title: 'Other actors',
      hint: 'Things that aren’t characters but can be looked at, like [actor:camera][lookat][actor:bar]. Give the actor’s label in the level.',
      list: u.actors,
      field: 'label',
      placeholder: 'Actor label in the level, e.g. SM_Bar',
      cue: (n) => `[actor:${n}]`,
      unmapped: unmappedActors,
      addLabel: '+ Add actor',
      headLabel: 'Level actor label',
    }),
    cueHelp(),
  );
}

import { h, iconButton, toast } from '../dom.js';
import { state, commit, edit, undo, refreshSidebar, setFocus, newTimelineEvent, episodeStats } from '../store.js';
import { renderUnrealPage } from './unreal.js';

function overview() {
  const { series, characters, episodes } = state.project;
  const lines = episodes.reduce((n, ep) => n + episodeStats(ep).lines, 0);
  return h(
    'div',
    { class: 'doc' },
    h('div', { class: 'eyebrow' }, 'Series'),
    h('input', {
      class: 'title-input',
      value: series.title,
      placeholder: 'Series title',
      spellcheck: 'false',
      dataset: { fkey: 'series-title' },
      oninput: (e) =>
        edit(() => {
          series.title = e.target.value;
          document.title = `${series.title || 'Untitled Series'} — Scripto`;
          refreshSidebar();
        }),
    }),
    h('input', {
      class: 'logline-input',
      value: series.logline,
      placeholder: 'Logline: the whole show in one sentence',
      dataset: { fkey: 'series-logline' },
      oninput: (e) => edit(() => (series.logline = e.target.value)),
    }),
    h(
      'div',
      { class: 'stat-row' },
      h('span', null, h('b', null, String(characters.length)), characters.length === 1 ? ' character' : ' characters'),
      h('span', null, h('b', null, String(episodes.length)), episodes.length === 1 ? ' episode' : ' episodes'),
      h('span', null, h('b', null, String(lines)), lines === 1 ? ' line' : ' lines'),
    ),
    h(
      'label',
      { class: 'field' },
      h('span', { class: 'field-label' }, 'Background'),
      h('textarea', {
        class: 'prose tall',
        value: series.background,
        placeholder: 'The world, the premise, the running jokes…',
        dataset: { fkey: 'series-background' },
        oninput: (e) => edit(() => (series.background = e.target.value)),
      }),
    ),
  );
}

function timeline() {
  const { series } = state.project;
  const list = series.timeline;

  const add = () =>
    commit(() => {
      const ev = newTimelineEvent();
      list.push(ev);
      setFocus(`tl-when:${ev.id}`);
    });

  const move = (i, d) =>
    commit(() => {
      const [ev] = list.splice(i, 1);
      list.splice(i + d, 0, ev);
    });

  const remove = (i) => {
    commit(() => list.splice(i, 1));
    toast('Event deleted', { label: 'Undo', run: undo });
  };

  return h(
    'div',
    { class: 'doc' },
    h('div', { class: 'eyebrow' }, 'Series'),
    h('h1', null, 'Timeline'),
    h('p', { class: 'muted' }, 'Key events in the life of the show and its world, in order.'),
    h(
      'ol',
      { class: 'timeline' },
      list.map((ev, i) =>
        h(
          'li',
          { class: 'tl-item' },
          h('span', { class: 'tl-dot' }),
          h(
            'div',
            { class: 'tl-body' },
            h(
              'div',
              { class: 'tl-row' },
              h('input', {
                class: 'tl-when',
                value: ev.when,
                placeholder: 'When',
                dataset: { fkey: `tl-when:${ev.id}` },
                oninput: (e) => edit(() => (ev.when = e.target.value)),
              }),
              h('input', {
                class: 'tl-title',
                value: ev.title,
                placeholder: 'What happens',
                dataset: { fkey: `tl-title:${ev.id}` },
                oninput: (e) => edit(() => (ev.title = e.target.value)),
              }),
              h(
                'div',
                { class: 'row-actions' },
                i > 0 ? iconButton('up', 'Move up', () => move(i, -1)) : null,
                i < list.length - 1 ? iconButton('down', 'Move down', () => move(i, 1)) : null,
                iconButton('trash', 'Delete event', () => remove(i), 'danger'),
              ),
            ),
            h('textarea', {
              class: 'prose small',
              value: ev.text,
              placeholder: 'Details (optional)',
              dataset: { fkey: `tl-text:${ev.id}` },
              oninput: (e) => edit(() => (ev.text = e.target.value)),
            }),
          ),
        ),
      ),
    ),
    h('button', { class: 'btn ghost', type: 'button', onclick: add }, '+ Add event'),
  );
}

function notes() {
  const { series } = state.project;
  return h(
    'div',
    { class: 'doc' },
    h('div', { class: 'eyebrow' }, 'Series'),
    h('h1', null, 'Notes'),
    h('textarea', {
      class: 'prose notes',
      value: series.notes,
      placeholder: 'Bits, callbacks, half-ideas, things to never do again…',
      dataset: { fkey: 'series-notes' },
      oninput: (e) => edit(() => (series.notes = e.target.value)),
    }),
  );
}

export function renderSeries() {
  const page = state.ui.seriesPage;
  const body =
    page === 'timeline' ? timeline() : page === 'notes' ? notes() : page === 'unreal' ? renderUnrealPage() : overview();
  return h('div', { class: 'view' }, h('div', { class: 'scroll' }, body));
}

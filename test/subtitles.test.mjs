// node --test test/
import test from 'node:test';
import assert from 'node:assert/strict';
import {
  buildSubtitles, toSrt, srtTime, subtitleText, splitSubtitle, wrapRows, MAX_ROW_CHARS,
} from '../src/js/subtitles.js';
import { buildPlan, dialogueSeconds, LINE_GAP_SECONDS, PROSE_DIRECTION_SECONDS } from '../src/js/unreal.js';

function project(scenes) {
  return {
    app: 'scripto',
    version: 1,
    series: { title: 'Bar Talk', logline: '', background: '', notes: '', timeline: [] },
    characters: [
      { id: 'm', name: 'Michael', actor: '', description: '', traits: [], color: '#e5c07b' },
      { id: 'j', name: 'Joe', actor: '', description: '', traits: [], color: '#61afef' },
    ],
    locations: [],
    episodes: [{ id: 'ep', title: 'Pilot', synopsis: '', scenes }],
  };
}
const say = (id, characterId, text) => ({ id, type: 'dialogue', characterId, text });
const act = (id, text) => ({ id, type: 'direction', text });

test('srtTime formats hours, minutes, seconds and milliseconds', () => {
  assert.equal(srtTime(0), '00:00:00,000');
  assert.equal(srtTime(83.5), '00:01:23,500');
  assert.equal(srtTime(3723.0456), '01:02:03,046');
});

test('subtitleText drops parentheticals and line breaks', () => {
  assert.equal(subtitleText('(beat) Fine.\nWhatever.'), 'Fine. Whatever.');
  assert.equal(subtitleText('I am (whispering) not here .'), 'I am not here.');
  assert.equal(subtitleText('(sighs)'), '');
});

test('timing matches the Unreal plan: words, gaps and prose directions', () => {
  const p = project([{
    id: 's1', heading: '', locationId: null,
    lines: [
      act('l1', '[actor:michael] is [anim:sitting]'), // cue only: takes no time
      say('l2', 'm', "Hey joe, what's up?"),
      act('l3', 'Joe stares into his drink.'), // prose: a beat
      say('l4', 'j', '[audio:VO_Joe_1] (beat) Not much mike'),
    ],
  }]);
  const subs = buildSubtitles(p, p.episodes[0]);
  assert.equal(subs.length, 2);
  const first = dialogueSeconds("Hey joe, what's up?");
  assert.deepEqual(subs[0], { start: 0, end: first, text: "Hey joe, what's up?" });
  const second = first + LINE_GAP_SECONDS + PROSE_DIRECTION_SECONDS;
  assert.equal(subs[1].start, second);
  assert.equal(subs[1].text, 'Not much mike');
});

test('scenes follow one another, each rounded to whole frames', () => {
  const p = project([
    { id: 's1', heading: '', locationId: null, lines: [say('a', 'm', 'One two three')] },
    { id: 's2', heading: '', locationId: null, lines: [say('b', 'j', 'Four')] },
  ]);
  const plan = buildPlan(p, p.episodes[0]);
  const frames = Math.round(plan.scenes[0].duration * plan.fps);
  const subs = buildSubtitles(p, p.episodes[0]);
  assert.equal(subs[1].start, frames / plan.fps);
  assert.ok(subs[1].start >= subs[0].end);
});

test('long lines become several subtitles of at most two rows, sharing the line\'s time', () => {
  const long =
    'I have told you a hundred times that the jukebox is not haunted. ' +
    'It only plays Journey because somebody keeps paying it to play Journey, and that somebody is you, Joe.';
  const p = project([{ id: 's1', heading: '', locationId: null, lines: [say('a', 'm', long)] }]);
  const subs = buildSubtitles(p, p.episodes[0]);
  assert.ok(subs.length >= 2);
  for (const s of subs) {
    const rows = s.text.split('\n');
    assert.ok(rows.length <= 2, s.text);
    for (const r of rows) assert.ok(r.length <= MAX_ROW_CHARS, r);
  }
  // Back to back, covering exactly the line's estimated time.
  for (let i = 1; i < subs.length; i++) assert.ok(Math.abs(subs[i].start - subs[i - 1].end) < 1e-9);
  assert.ok(Math.abs(subs.at(-1).end - dialogueSeconds(long)) < 1e-9);
  // The first break falls between the two sentences.
  assert.ok(subs[0].text.replace('\n', ' ').endsWith('not haunted.'));
});

test('splitSubtitle and wrapRows', () => {
  assert.deepEqual(splitSubtitle('Short. Also short.'), ['Short. Also short.']);
  assert.equal(wrapRows('short'), 'short');
  const wrapped = wrapRows('This sentence is a little bit too long for one row');
  assert.equal(wrapped.split('\n').length, 2);
});

test('dialogue without a speaker, or with nothing spoken, is left out', () => {
  const p = project([{
    id: 's1', heading: '', locationId: null,
    lines: [say('a', 'nobody', 'Who said that?'), say('b', 'm', '(shrugs)'), say('c', 'j', 'Me.')],
  }]);
  const subs = buildSubtitles(p, p.episodes[0]);
  assert.deepEqual(subs.map((s) => s.text), ['Me.']);
});

test('toSrt numbers the subtitles', () => {
  const srt = toSrt([
    { start: 0, end: 1.2, text: 'Hey.' },
    { start: 1.45, end: 2.45, text: 'Two\nrows' },
  ]);
  assert.equal(srt, '1\n00:00:00,000 --> 00:00:01,200\nHey.\n\n2\n00:00:01,450 --> 00:00:02,450\nTwo\nrows\n');
});

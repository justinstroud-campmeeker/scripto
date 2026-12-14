// node --test test/
import test from 'node:test';
import assert from 'node:assert/strict';
import {
  parseCues, humanizeCues, stripCues, buildPlan, normalizeUnreal, defaultUnreal, cleanAssetPath,
  dialogueSeconds, cueUsage, postureOf, LINE_GAP_SECONDS,
} from '../src/js/unreal.js';

let n = 0;
const id = () => `id${++n}`;

/** The example script from the request, as a Scripto project. */
function barProject() {
  const michael = { id: 'm', name: 'Michael', actor: '', description: '', traits: [], color: '#e5c07b' };
  const joe = { id: 'j', name: 'Joe', actor: '', description: '', traits: [], color: '#61afef' };
  const bar = { id: 'bar', name: 'Bar', description: '', assets: [] };
  const lines = [
    { id: 'l1', type: 'direction', text: '[actor:michael] is [anim:sitting_at_bar_talking_to_left]' },
    { id: 'l2', type: 'direction', text: '[actor:joe] is [anim:sitting_at_bar_facing_right]' },
    { id: 'l3', type: 'direction', text: '[actor:camera][lookat][actor:michael]' },
    { id: 'l4', type: 'dialogue', characterId: 'm', text: "Hey joe, what's up?" },
    { id: 'l5', type: 'direction', text: '[actor:camera][lookat][actor:joe]' },
    { id: 'l6', type: 'dialogue', characterId: 'j', text: 'Not much mike' },
  ];
  const unreal = defaultUnreal();
  unreal.characters.m = { asset: '/Game/Characters/BP_Michael', mark: '' };
  unreal.characters.j = { asset: "/Script/Engine.Blueprint'/Game/Characters/BP_Joe.BP_Joe'", mark: 'SEAT_2' };
  unreal.locations.bar = { map: '/Game/Maps/L_Bar' };
  unreal.animations.push(
    { id: 'a1', name: 'sitting_at_bar_talking_to_left', asset: '/Game/Anim/AS_SitTalkL' },
    { id: 'a2', name: 'sitting_at_bar_facing_right', asset: '/Game/Anim/AS_SitR' },
  );
  return {
    app: 'scripto',
    version: 1,
    series: { title: 'Bar Talk', logline: '', background: '', notes: '', timeline: [] },
    characters: [michael, joe],
    locations: [bar],
    episodes: [{ id: 'ep', title: 'Pilot', synopsis: '', scenes: [{ id: 's1', heading: '', locationId: 'bar', lines }] }],
    unreal,
  };
}

test('parses actor/anim and camera lookat cues', () => {
  assert.deepEqual(parseCues('[actor:michael] is [anim:sitting_at_bar_talking_to_left]').commands, [
    { cmd: 'anim', actor: 'michael', anims: ['sitting_at_bar_talking_to_left'] },
  ]);
  assert.deepEqual(parseCues('[actor:joe] [anim:sit_down, wave ,]').commands, [{ cmd: 'anim', actor: 'joe', anims: ['sit_down', 'wave'] }]);
  assert.deepEqual(parseCues('[actor:joe] [anim: , ]').warnings, ['[anim: , ] has no animation name']);
  assert.deepEqual(parseCues('[actor:camera][lookat][actor:joe]').commands, [{ cmd: 'lookat', actor: 'camera', target: 'joe' }]);
  assert.deepEqual(parseCues('[Actor:Joe] [LookAt] [actor:Michael]').commands, [{ cmd: 'lookat', actor: 'Joe', target: 'Michael' }]);
});

test('reports malformed cues instead of failing', () => {
  assert.equal(parseCues('[anim:wave]').warnings.length, 1);
  assert.equal(parseCues('[actor:camera][lookat]').warnings.length, 1);
  assert.equal(parseCues('[actor:camera] [anim:wave]').warnings.length, 1);
  assert.match(parseCues('[zoom:2]').warnings[0], /Unknown cue/);
  // Brackets around ordinary words are prose, not cues; a one-word [tag] is an unknown cue.
  assert.deepEqual(parseCues('Just prose [with brackets].'), { commands: [], warnings: [] });
  assert.deepEqual(parseCues('[beat]').warnings, ['Unknown cue [beat]']);
});

test('humanizes and strips cues for print', () => {
  assert.equal(humanizeCues('[actor:michael] is [anim:sitting_at_bar]'), 'MICHAEL is sitting at bar');
  assert.equal(humanizeCues('[actor:camera][lookat][actor:joe]'), 'CAMERA looks at JOE');
  assert.equal(humanizeCues('[actor:joe] [anim:sit_down,wave]'), 'JOE sit down, then wave');
  assert.equal(stripCues('[actor:joe] waves'), 'waves');
});

test('cleans pasted asset paths', () => {
  assert.equal(cleanAssetPath("/Script/Engine.AnimSequence'/Game/A/AS_X.AS_X'"), '/Game/A/AS_X.AS_X');
  assert.equal(cleanAssetPath('  "/Game/A/B"  '), '/Game/A/B');
});

test('dialogue timing follows 150 words a minute with a minimum', () => {
  assert.equal(dialogueSeconds('one two three four five'), 2);
  assert.equal(dialogueSeconds('Hi.'), 1);
  assert.equal(dialogueSeconds('(beat) one two three four five [actor:joe]'), 2);
});

test('builds the plan for the example scene', () => {
  const p = barProject();
  const plan = buildPlan(p, p.episodes[0], { episodeNumber: 1, exportedAt: 'T' });
  assert.equal(plan.format, 'scripto-ueplan');
  assert.deepEqual(plan.warnings, []);
  assert.deepEqual(plan.characters.map((c) => [c.name, c.asset, c.mark]), [
    ['Michael', '/Game/Characters/BP_Michael', 'MARK_Michael'],
    ['Joe', '/Game/Characters/BP_Joe.BP_Joe', 'SEAT_2'],
  ]);
  const [scene] = plan.scenes;
  assert.equal(scene.location.map, '/Game/Maps/L_Bar');
  const ev = scene.events.map((e) => [e.t, e.kind, e.actor ?? e.target?.id ?? e.target?.type]);
  const d1 = 4 / 2.5; // "Hey joe, what's up?" is 4 words
  assert.deepEqual(ev, [
    [0, 'anim', 'm'],
    [0, 'anim', 'j'],
    [0, 'camera', 'm'],
    [0, 'dialogue', 'm'],
    [d1 + LINE_GAP_SECONDS, 'camera', 'j'],
    [d1 + LINE_GAP_SECONDS, 'dialogue', 'j'],
  ]);
  assert.equal(scene.duration, Math.round((d1 + 1.2 + 2 * LINE_GAP_SECONDS) * 1000) / 1000);
  assert.deepEqual(plan.animations, {
    sitting_at_bar_talking_to_left: '/Game/Anim/AS_SitTalkL',
    sitting_at_bar_facing_right: '/Game/Anim/AS_SitR',
  });
});

test('[anim:a,b] is one event playing its animations in order', () => {
  const p = barProject();
  p.unreal.animations.push({ id: 'a3', name: 'wave', asset: '/Game/Anim/AS_Wave' });
  p.episodes[0].scenes[0].lines[1].text = '[actor:joe] [anim:wave, sitting_at_bar_facing_right, shrug]';
  const plan = buildPlan(p, p.episodes[0]);
  assert.equal(plan.version, 2);
  const joe = plan.scenes[0].events.find((e) => e.kind === 'anim' && e.actor === 'j');
  assert.deepEqual(joe.anims, [
    { name: 'wave', asset: '/Game/Anim/AS_Wave', posture: null },
    { name: 'sitting_at_bar_facing_right', asset: '/Game/Anim/AS_SitR', posture: 'sitting' },
  ]);
  assert.deepEqual(plan.warnings.map((w) => w.message), ['Scene 1, line 2: animation "shrug" has no Unreal asset mapped']);
  assert.equal(cueUsage(p).anims.get('shrug').count, 1);
});

test('without camera cues, cuts follow the speaker after an opening wide', () => {
  const p = barProject();
  const lines = p.episodes[0].scenes[0].lines.filter((l) => !l.text.includes('[actor:camera]'));
  lines.unshift({ id: 'l0', type: 'direction', text: 'The bar is quiet.' });
  p.episodes[0].scenes[0].lines = lines;
  const cams = buildPlan(p, p.episodes[0]).scenes[0].events.filter((e) => e.kind === 'camera');
  assert.deepEqual(cams.map((e) => [e.t, e.target.type === 'wide' ? 'wide' : e.target.id]), [
    [0, 'wide'],
    [2, 'm'],
    [2 + 1.6 + LINE_GAP_SECONDS, 'j'],
  ]);
});

test('unmapped names become warnings, not errors', () => {
  const p = barProject();
  p.unreal.animations = [];
  p.episodes[0].scenes[0].lines.push({ id: 'l7', type: 'direction', text: '[actor:camera][lookat][actor:bartender]' });
  const plan = buildPlan(p, p.episodes[0]);
  const msgs = plan.warnings.map((w) => w.message).join('\n');
  assert.match(msgs, /animation "sitting_at_bar_talking_to_left" has no Unreal asset/);
  assert.match(msgs, /"bartender" is not a character or a mapped actor/);
  assert.ok(!plan.scenes[0].events.some((e) => e.kind === 'anim'));
});

test('other actors can be camera targets', () => {
  const p = barProject();
  p.unreal.actors.push({ id: 'x', name: 'bar', label: 'SM_BarCounter' });
  p.episodes[0].scenes[0].lines.push({ id: 'l7', type: 'direction', text: '[actor:camera][lookat][actor:bar]' });
  const cam = buildPlan(p, p.episodes[0]).scenes[0].events.filter((e) => e.kind === 'camera').at(-1);
  assert.deepEqual(cam.target, { type: 'level', label: 'SM_BarCounter' });
});

test('normalizeUnreal keeps valid mappings and drops ones for deleted things', () => {
  const raw = {
    fps: '30',
    characters: { m: { asset: '/Game/X', mark: 'M1' }, gone: { asset: '/Game/Y' } },
    locations: { bar: { map: '/Game/Maps/L' }, gone: { map: 'x' } },
    animations: [{ name: 'wave', asset: '/Game/A' }, 'junk'],
    actors: [{ id: 'k', name: 'bar', label: 'SM_Bar' }],
  };
  const u = normalizeUnreal(raw, { characterIds: new Set(['m']), locationIds: new Set(['bar']), makeId: id });
  assert.equal(u.fps, 30);
  assert.deepEqual(Object.keys(u.characters), ['m']);
  assert.deepEqual(Object.keys(u.locations), ['bar']);
  assert.equal(u.animations.length, 1);
  assert.ok(u.animations[0].id);
  assert.deepEqual(u.actors, [{ id: 'k', name: 'bar', label: 'SM_Bar' }]);
  assert.deepEqual(normalizeUnreal(undefined, { characterIds: new Set(), locationIds: new Set(), makeId: id }), defaultUnreal());
});

test('cueUsage counts names used in the script', () => {
  const { actors, anims } = cueUsage(barProject());
  assert.equal(actors.get('camera').count, 2);
  assert.equal(anims.size, 2);
});

test('[audio:…] on a dialogue line goes into the plan and out of the text', () => {
  const p = barProject();
  p.episodes[0].scenes[0].lines[3].text = "[audio:VO_Michael_001] Hey joe, what's up?";
  const plan = buildPlan(p, p.episodes[0]);
  const line = plan.scenes[0].events.find((e) => e.lineId === 'l4');
  assert.equal(line.audio, 'VO_Michael_001');
  assert.equal(line.text, "Hey joe, what's up?");
  assert.equal(line.dur, 1.6); // the estimate; Unreal swaps in the sound's real length
  assert.deepEqual(plan.warnings, []);
  assert.equal(humanizeCues("[audio:VO_1] Hey joe"), 'Hey joe');
});

test('[audio:…] in a stage direction is a warning', () => {
  const p = barProject();
  p.episodes[0].scenes[0].lines.push({ id: 'l7', type: 'direction', text: '[audio:Thunder]' });
  const plan = buildPlan(p, p.episodes[0]);
  assert.match(plan.warnings[0].message, /only works in a line of dialogue/);
});

test('posture comes from the animation name', () => {
  assert.equal(postureOf('sitting_at_bar_talking_to_left'), 'sitting');
  assert.equal(postureOf('Sit Down'), 'sitting');
  assert.equal(postureOf('seated_idle'), 'sitting');
  assert.equal(postureOf('stand_up'), 'standing');
  assert.equal(postureOf('standing_talk'), 'standing');
  assert.equal(postureOf('wave'), null);
  assert.equal(postureOf('visit'), null); // "sit" inside a word doesn't count
});

test('character idles resolve from the animation list or a path', () => {
  const p = barProject();
  p.unreal.animations.push({ id: 'a3', name: 'idle_sit', asset: '/Game/Anim/AS_IdleSit' });
  p.unreal.characters.m.idleSitting = 'idle_sit';
  p.unreal.characters.m.idleStanding = "/Script/Engine.AnimSequence'/Game/Anim/AS_IdleStand.AS_IdleStand'";
  p.unreal.characters.j.idleSitting = 'no_such_anim';
  const plan = buildPlan(p, p.episodes[0]);
  assert.deepEqual(plan.characters[0].idle, { sitting: '/Game/Anim/AS_IdleSit', standing: '/Game/Anim/AS_IdleStand.AS_IdleStand' });
  assert.deepEqual(plan.characters[1].idle, { sitting: '', standing: '' });
  assert.match(plan.warnings.map((w) => w.message).join(), /idle "no_such_anim" is not in the animation list/);
  const anim = plan.scenes[0].events.find((e) => e.kind === 'anim');
  assert.equal(anim.anims[0].posture, 'sitting');
});

test('normalizeUnreal keeps character idles', () => {
  const u = normalizeUnreal(
    { characters: { m: { asset: 'a', idleSitting: 'idle_sit', idleStanding: 7 } } },
    { characterIds: new Set(['m']), locationIds: new Set(), makeId: id },
  );
  assert.deepEqual(u.characters.m, { asset: 'a', mark: '', idleSitting: 'idle_sit', idleStanding: '' });
});

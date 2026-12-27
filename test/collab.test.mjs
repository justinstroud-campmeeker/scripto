// node --test test/
import test from 'node:test';
import assert from 'node:assert/strict';
import { ProjectBinding, seedDoc, readProject, isEmpty, Y } from '../src/js/collab/binding.js';
import { defaultUnreal } from '../src/js/unreal.js';

const NET = 'network';

/** A small project in the shape normalize() produces, with fixed ids. */
function sample() {
  const unreal = defaultUnreal();
  unreal.characters.dana = { asset: '/Game/Characters/BP_Dana', mark: '', idleSitting: '', idleStanding: '' };
  unreal.animations.push({ id: 'a1', name: 'stares', asset: '/Game/Anim/AS_Stare' });
  return {
    app: 'scripto',
    version: 1,
    series: {
      title: 'The Break Room',
      logline: 'Two coworkers turn a ten-minute break into a daily crisis.',
      background: '',
      notes: '',
      timeline: [{ id: 't1', when: 'Episode 1', title: 'The Microwave Incident', text: '' }],
    },
    characters: [
      { id: 'dana', name: 'Dana', actor: '', description: 'Assistant regional manager in her own head.', traits: ['ambitious', 'organized'], color: '#e5c07b' },
      { id: 'gus', name: 'Gus', actor: '', description: 'Twelve years in Shipping.', traits: ['unbothered'], color: '#61afef' },
    ],
    locations: [
      { id: 'room', name: 'Break Room', description: 'Beige.', assets: [{ id: 'mw', name: 'Microwave', note: 'Must ding.' }] },
    ],
    episodes: [
      {
        id: 'ep1',
        title: 'The Microwave',
        synopsis: 'Gus starts a 47-minute burrito.',
        scenes: [
          {
            id: 's1',
            heading: 'INT. BREAK ROOM – DAY',
            locationId: 'room',
            lines: [
              { id: 'l1', type: 'direction', text: 'DANA stares at the microwave.' },
              { id: 'l2', type: 'dialogue', characterId: 'dana', text: 'Who puts a burrito in for forty-seven minutes?' },
              { id: 'l3', type: 'dialogue', characterId: 'gus', text: "It's not a burrito. It's a commitment." },
              { id: 'l4', type: 'dialogue', characterId: 'dana', text: "It's a fire hazard." },
              { id: 'l5', type: 'direction', text: 'The microwave dings. Nobody moves.' },
            ],
          },
        ],
      },
    ],
    unreal,
  };
}

// ------------------------------------------------------------- harness --

// One clock for every copy, ticking on each read, so commit order is the order of the calls.
let clock = 1_000_000;
const now = () => ++clock;

/** A copy of the shared project: its document, its live project object and its binding. */
function makePeer(doc, clockFn = now) {
  const project = {};
  const binding = new ProjectBinding(doc, project, { now: clockFn });
  // Every update this copy made, and how far each other copy has received them.
  const log = [];
  const sent = new Map();
  doc.on('update', (update, origin) => {
    if (origin !== NET) log.push(update);
  });
  return { doc, project, binding, log, sent };
}

/** The owner shares a project; `count - 1` others join. */
function share(count = 2, project = sample()) {
  const ownerDoc = new Y.Doc();
  seedDoc(ownerDoc, project, { now });
  const peers = [makePeer(ownerDoc)];
  for (let i = 1; i < count; i++) {
    const doc = new Y.Doc();
    Y.applyUpdate(doc, Y.encodeStateAsUpdate(ownerDoc), NET);
    peers.push(makePeer(doc));
  }
  return peers;
}

/**
 * Connect these copies: each receives every update the others made that it hasn't had yet.
 * Copies left out stay offline and catch up the next time they're included.
 */
function deliverAll(peers, { reverse = false } = {}) {
  for (const from of peers) {
    for (const to of peers) {
      if (to === from) continue;
      const pending = from.log.slice(from.sent.get(to) || 0);
      from.sent.set(to, from.log.length);
      for (const u of reverse ? pending.reverse() : pending) Y.applyUpdate(to.doc, u, NET);
    }
  }
}

/** Every copy holds the same project, and each live project matches its document. */
function assertConverged(peers) {
  const first = readProject(peers[0].doc);
  for (const p of peers) {
    assert.deepEqual(readProject(p.doc), first, 'documents differ');
    assert.deepEqual(p.project, first, 'a live project is out of step with its document');
  }
  return first;
}

const sceneOf = (p, ep = 0, sc = 0) => p.project.episodes[ep].scenes[sc];
const lineOf = (p, id) => sceneOf(p).lines.find((l) => l.id === id);
const lineIds = (p) => sceneOf(p).lines.map((l) => l.id);

function change(p, fn) {
  fn(p.project);
  p.binding.pushLocal();
}

// ---------------------------------------------------------------- tests --

test('a seeded document reads back as the same project', () => {
  const doc = new Y.Doc();
  assert.equal(isEmpty(doc), true);
  seedDoc(doc, sample());
  assert.equal(isEmpty(doc), false);
  assert.deepEqual(readProject(doc), sample());
  assert.throws(() => seedDoc(doc, sample()), /already holds/);
});

test('someone joining gets the whole project', () => {
  const [, guest] = share();
  assert.deepEqual(guest.project, sample());
});

test('two people commit the same line: the later commit wins everywhere', () => {
  const peers = share();
  const [a, b] = peers;
  change(a, () => (lineOf(a, 'l4').text = "Honestly, it's a fire hazard."));
  change(b, () => (lineOf(b, 'l4').text = "It's a fire hazard, Gus.")); // later
  deliverAll(peers, { reverse: true });
  const project = assertConverged(peers);
  assert.equal(project.episodes[0].scenes[0].lines[3].text, "It's a fire hazard, Gus.");
});

test('the later commit wins whichever copy hears about it first', () => {
  for (const order of [[0, 1], [1, 0]]) {
    const peers = share();
    const [a, b] = peers;
    change(b, () => (lineOf(b, 'l1').text = 'B, earlier.'));
    change(a, () => (lineOf(a, 'l1').text = 'A, later.'));
    deliverAll(order.map((i) => peers[i]));
    assert.equal(assertConverged(peers).episodes[0].scenes[0].lines[0].text, 'A, later.');
  }
});

test('a commit made offline loses to a later one, and beats an earlier one', () => {
  const peers = share(3);
  const [a, b, c] = peers;
  change(b, () => (lineOf(b, 'l2').text = 'Offline, early.')); // b is offline
  change(a, () => (lineOf(a, 'l2').text = 'Online, later.'));
  change(c, () => (lineOf(c, 'l3').text = 'Online, early.'));
  deliverAll([a, c]);
  change(b, () => (lineOf(b, 'l3').text = 'Offline, later.'));
  deliverAll(peers); // b reconnects
  const lines = assertConverged(peers).episodes[0].scenes[0].lines;
  assert.equal(lines[1].text, 'Online, later.');
  assert.equal(lines[2].text, 'Offline, later.');
});

test("a commit made after seeing someone else's wins, even with a clock that's behind", () => {
  const peers = share();
  const [a] = peers;
  const behind = makePeer(new Y.Doc(), () => 0); // a clock stuck at 1970
  Y.applyUpdate(behind.doc, Y.encodeStateAsUpdate(a.doc), NET);
  const all = [a, behind];
  change(a, () => (lineOf(a, 'l5').text = 'From A.'));
  deliverAll(all);
  change(behind, () => (lineOf(behind, 'l5').text = 'From the copy with the wrong clock.'));
  deliverAll(all);
  assert.equal(assertConverged(all).episodes[0].scenes[0].lines[4].text, 'From the copy with the wrong clock.');
});

test('a text field holds one commit once everyone is in step', () => {
  const peers = share();
  const [a, b] = peers;
  const register = (p) => p.doc.getMap('episodes').get('ep1').get('scenes').get('s1').get('lines').get('l1').get('text');
  change(a, () => (lineOf(a, 'l1').text = 'One.'));
  change(b, () => (lineOf(b, 'l1').text = 'Two.'));
  deliverAll(peers);
  change(a, () => (lineOf(a, 'l1').text = 'Three.'));
  deliverAll(peers);
  assertConverged(peers);
  assert.equal(register(a).size, 1);
  assert.equal(register(b).size, 1);
});

test('emoji and other text round-trip unchanged', () => {
  const peers = share();
  const [a] = peers;
  change(a, () => (lineOf(a, 'l1').text = 'DANA stares at the microwave. 🌯🔥 — “47:00”'));
  deliverAll(peers);
  assert.equal(assertConverged(peers).episodes[0].scenes[0].lines[0].text, 'DANA stares at the microwave. 🌯🔥 — “47:00”');
});

test('two people adding a line in the same place both keep their line', () => {
  const peers = share();
  const [a, b] = peers;
  change(a, (p) => p.episodes[0].scenes[0].lines.splice(2, 0, { id: 'la', type: 'direction', text: 'Gus enters.' }));
  change(b, (p) => p.episodes[0].scenes[0].lines.splice(2, 0, { id: 'lb', type: 'dialogue', characterId: 'gus', text: 'Morning.' }));
  deliverAll(peers);
  assertConverged(peers);
  const ids = lineIds(a);
  assert.deepEqual(ids.filter((id) => !['la', 'lb'].includes(id)), ['l1', 'l2', 'l3', 'l4', 'l5']);
  assert.ok(ids.indexOf('la') > ids.indexOf('l2') && ids.indexOf('la') < ids.indexOf('l3'));
  assert.ok(ids.indexOf('lb') > ids.indexOf('l2') && ids.indexOf('lb') < ids.indexOf('l3'));
});

test('a line can still be added between two lines that were inserted at the same spot', () => {
  const peers = share();
  const [a, b] = peers;
  change(a, (p) => p.episodes[0].scenes[0].lines.splice(2, 0, { id: 'la', type: 'direction', text: 'A' }));
  change(b, (p) => p.episodes[0].scenes[0].lines.splice(2, 0, { id: 'lb', type: 'direction', text: 'B' }));
  deliverAll(peers);
  // Both got the same position; insert between them on one copy.
  const ids = lineIds(a);
  const at = ids.indexOf('la') < ids.indexOf('lb') ? ids.indexOf('la') + 1 : ids.indexOf('lb') + 1;
  change(a, (p) => p.episodes[0].scenes[0].lines.splice(at, 0, { id: 'lc', type: 'direction', text: 'C' }));
  deliverAll(peers);
  assertConverged(peers);
  assert.equal(lineIds(b).indexOf('lc'), at);
});

test('moving a line while someone else edits it keeps the move and the edit, with no duplicate', () => {
  const peers = share();
  const [a, b] = peers;
  change(a, (p) => {
    const lines = p.episodes[0].scenes[0].lines;
    lines.unshift(...lines.splice(4, 1)); // l5 to the top
  });
  change(b, () => (lineOf(b, 'l5').text = 'The microwave dings. Nobody moves. Nobody breathes.'));
  deliverAll(peers);
  const project = assertConverged(peers);
  assert.deepEqual(lineIds(a), ['l5', 'l1', 'l2', 'l3', 'l4']);
  assert.equal(project.episodes[0].scenes[0].lines[0].text, 'The microwave dings. Nobody moves. Nobody breathes.');
});

test('a move changes only the moved line', () => {
  const [a] = share();
  const positions = () => {
    const lines = a.doc.getMap('episodes').get('ep1').get('scenes').get('s1').get('lines');
    return Object.fromEntries([...lines.entries()].map(([id, y]) => [id, y.get('pos')]));
  };
  const before = positions();
  change(a, (p) => {
    const lines = p.episodes[0].scenes[0].lines;
    lines.splice(1, 0, ...lines.splice(3, 1)); // l4 up two places
  });
  const after = positions();
  const changed = Object.keys(before).filter((id) => before[id] !== after[id]);
  assert.deepEqual(changed, ['l4']);
});

test('two people moving the same line: it ends up in one place, once', () => {
  const peers = share();
  const [a, b] = peers;
  change(a, (p) => {
    const lines = p.episodes[0].scenes[0].lines;
    lines.unshift(...lines.splice(2, 1));
  });
  change(b, (p) => {
    const lines = p.episodes[0].scenes[0].lines;
    lines.push(...lines.splice(2, 1));
  });
  deliverAll(peers);
  assertConverged(peers);
  assert.equal(lineIds(a).filter((id) => id === 'l3').length, 1);
  assert.equal(lineIds(a).length, 5);
});

test('deleting a line someone else is editing: the delete wins everywhere', () => {
  const peers = share();
  const [a, b] = peers;
  change(a, (p) => p.episodes[0].scenes[0].lines.splice(3, 1)); // delete l4
  change(b, () => (lineOf(b, 'l4').text = "It's a fire hazard. Literally."));
  deliverAll(peers);
  assertConverged(peers);
  assert.deepEqual(lineIds(b), ['l1', 'l2', 'l3', 'l5']);
});

test("a line added by someone else isn't deleted by an unrelated local change", () => {
  const peers = share();
  const [a, b] = peers;
  change(b, (p) => p.episodes[0].scenes[0].lines.push({ id: 'lb', type: 'direction', text: 'Lights out.' }));
  deliverAll(peers);
  change(a, () => (lineOf(a, 'l1').text = 'DANA glares at the microwave.'));
  deliverAll(peers);
  assertConverged(peers);
  assert.ok(lineIds(a).includes('lb'));
});

test('speaker and other single values: the last write wins, the same everywhere', () => {
  const peers = share();
  const [a, b] = peers;
  change(a, () => (lineOf(a, 'l2').characterId = 'gus'));
  change(b, () => {
    const l = lineOf(b, 'l2');
    l.type = 'direction';
    delete l.characterId;
  });
  deliverAll(peers);
  const line = assertConverged(peers).episodes[0].scenes[0].lines[1];
  assert.ok(['dialogue', 'direction'].includes(line.type));
});

test('edits made offline merge when people reconnect, whatever order updates arrive in', () => {
  const peers = share(3);
  const [a, b, c] = peers;
  // b is offline for a while and makes several changes.
  change(b, (p) => p.episodes[0].scenes.push({ id: 's2', heading: 'INT. HALLWAY – DAY', locationId: null, lines: [] }));
  change(b, (p) => p.episodes[0].scenes[1].lines.push({ id: 'h1', type: 'direction', text: 'DANA paces.' }));
  change(b, () => (lineOf(b, 'l3').text = "It's not a burrito, Dana. It's a commitment."));
  // Meanwhile a and c keep working, and sync with each other only.
  change(a, (p) => p.characters.push({ id: 'pell', name: 'Mr. Pell', actor: '', description: '', traits: [], color: '#e06c75' }));
  change(c, (p) => (p.series.notes = 'Pilot table read Friday.'));
  change(a, () => (lineOf(a, 'l3').text = "(entering) It's not a burrito. It's a commitment."));
  deliverAll([a, c]);
  // b comes back. Updates are delivered newest first, to check out-of-order delivery.
  deliverAll(peers, { reverse: true });
  const project = assertConverged(peers);
  assert.equal(project.episodes[0].scenes.length, 2);
  assert.equal(project.episodes[0].scenes[1].lines[0].text, 'DANA paces.');
  assert.deepEqual(project.characters.map((ch) => ch.id), ['dana', 'gus', 'pell']);
  assert.equal(project.series.notes, 'Pilot table read Friday.');
  assert.equal(project.episodes[0].scenes[0].lines[2].text, "(entering) It's not a burrito. It's a commitment.");
});

test("remote changes patch the live project in place, so views' references stay good", () => {
  const peers = share();
  const [a, b] = peers;
  const scene = sceneOf(b);
  const lines = scene.lines;
  const l1 = lineOf(b, 'l1');
  const l2 = lineOf(b, 'l2');
  let calls = 0;
  b.binding.onRemote = () => calls++;
  change(a, () => (lineOf(a, 'l2').text = 'Who microwaves a burrito for forty-seven minutes?'));
  change(a, (p) => p.episodes[0].scenes[0].lines.push({ id: 'l6', type: 'direction', text: 'Fade out.' }));
  deliverAll(peers);
  assertConverged(peers);
  assert.ok(calls > 0);
  assert.equal(sceneOf(b), scene);
  assert.equal(sceneOf(b).lines, lines);
  assert.equal(lineOf(b, 'l1'), l1);
  assert.equal(lineOf(b, 'l2'), l2);
  assert.equal(l2.text, 'Who microwaves a burrito for forty-seven minutes?');
});

test('undo reverses only your own edits', () => {
  const peers = share();
  const [a, b] = peers;
  const undo = a.binding.createUndoManager({ captureTimeout: 0 });
  change(a, () => (lineOf(a, 'l1').text = 'DANA glares at the microwave.'));
  deliverAll(peers);
  change(b, () => (lineOf(b, 'l5').text = 'The microwave dings twice.'));
  change(b, (p) => p.episodes[0].scenes[0].lines.push({ id: 'lb', type: 'direction', text: 'Fade out.' }));
  deliverAll(peers);
  undo.undo();
  deliverAll(peers);
  assertConverged(peers);
  assert.equal(lineOf(a, 'l1').text, 'DANA stares at the microwave.');
  assert.equal(lineOf(a, 'l5').text, 'The microwave dings twice.');
  assert.ok(lineIds(a).includes('lb'));
  undo.redo();
  deliverAll(peers);
  assertConverged(peers);
  assert.equal(lineOf(b, 'l1').text, 'DANA glares at the microwave.');
});

test('undo brings back a deleted scene with its lines', () => {
  const peers = share();
  const [a, b] = peers;
  const undo = a.binding.createUndoManager({ captureTimeout: 0 });
  change(a, (p) => p.episodes[0].scenes.splice(0, 1));
  deliverAll(peers);
  assert.equal(b.project.episodes[0].scenes.length, 0);
  undo.undo();
  deliverAll(peers);
  const project = assertConverged(peers);
  assert.deepEqual(project.episodes[0].scenes[0].lines.map((l) => l.id), ['l1', 'l2', 'l3', 'l4', 'l5']);
});

test('Unreal mappings for different characters, edited at once, are both kept', () => {
  const peers = share();
  const [a, b] = peers;
  change(a, (p) => (p.unreal.characters.dana.mark = 'MARK_Fridge'));
  change(b, (p) => (p.unreal.characters.gus = { asset: '/Game/Characters/BP_Gus', mark: '', idleSitting: '', idleStanding: '' }));
  change(b, (p) => p.unreal.animations.push({ id: 'a2', name: 'shrug', asset: '/Game/Anim/AS_Shrug' }));
  deliverAll(peers);
  const project = assertConverged(peers);
  assert.equal(project.unreal.characters.dana.mark, 'MARK_Fridge');
  assert.equal(project.unreal.characters.gus.asset, '/Game/Characters/BP_Gus');
  assert.deepEqual(project.unreal.animations.map((r) => r.name), ['stares', 'shrug']);
});

test('series fields, traits, timeline and location assets all sync', () => {
  const peers = share();
  const [a, b] = peers;
  change(a, (p) => (p.series.title = 'The Break Room: Season 2'));
  change(b, (p) => p.characters[0].traits.push('easily rattled'));
  change(b, (p) => p.locations[0].assets.push({ id: 'fr', name: 'Fridge', note: '' }));
  change(a, (p) => (p.series.timeline[0].text = 'Nobody forgets.'));
  deliverAll(peers);
  const project = assertConverged(peers);
  assert.equal(project.series.title, 'The Break Room: Season 2');
  assert.deepEqual(project.characters[0].traits, ['ambitious', 'organized', 'easily rattled']);
  assert.deepEqual(project.locations[0].assets.map((x) => x.id), ['mw', 'fr']);
  assert.equal(project.series.timeline[0].text, 'Nobody forgets.');
});

test('committing a line sends a small update, not the whole project', () => {
  const [a] = share();
  change(a, () => (lineOf(a, 'l5').text += '!'));
  const size = a.log.at(-1).length;
  assert.ok(size < 100, `update was ${size} bytes`);
});

test('a long script stays quick to commit to', () => {
  const project = sample();
  const scene = project.episodes[0].scenes[0];
  for (let s = 0; s < 30; s++) {
    project.episodes[0].scenes.push({
      ...scene,
      id: `s${s + 2}`,
      lines: Array.from({ length: 40 }, (_, i) => ({ id: `s${s}l${i}`, type: 'direction', text: `Line ${i} of scene ${s}, with some words in it.` })),
    });
  }
  const [a] = share(1, project);
  const line = a.project.episodes[0].scenes[15].lines[20];
  const start = performance.now();
  for (let i = 0; i < 50; i++) {
    line.text += 'x';
    a.binding.pushLocal();
  }
  const perCommit = (performance.now() - start) / 50;
  // About 1,200 lines. Generous, so a slow test machine doesn't fail it; typically a few ms.
  assert.ok(perCommit < 50, `${perCommit.toFixed(1)} ms per commit`);
});

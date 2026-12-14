// Unreal Engine export: the [actor:…] / [anim:…] / [lookat] cue syntax, the asset
// mapping that links Scripto things to UE assets, and the episode "plan" that the
// UE Editor importer (unreal/import_scripto.py) turns into Level Sequences.
//
// Pure functions only: no DOM, no store imports, so it runs under `node --test`.
//
// Cue syntax, inside a stage direction (or at the start of a line of dialogue):
//   [actor:michael] is [anim:sitting_at_bar_talking_to_left]    michael plays that animation once
//   [actor:michael] [anim:sit_down,sitting_at_bar]              …or several, one after the other
//   [actor:camera][lookat][actor:michael]                       cut to a shot of michael
//   [actor:joe][lookat][actor:michael]                          joe turns to face michael
//   michael: [audio:VO_Michael_001] Hey joe…                    use that sound asset, not a placeholder
// Words between cues ("is") are ignored. Names match a character's name, or its first
// name, ignoring case; spaces may be written as _ ("[actor:mr_pell]").

export const PLAN_FORMAT = 'scripto-ueplan';
/** 2: an anim event holds a list of animations (`anims`) played once each, in order. */
export const PLAN_VERSION = 2;

// Timing, in seconds. Dialogue uses the same 150 words a minute as Scripto's runtime estimate.
export const WORDS_PER_SECOND = 2.5;
export const MIN_LINE_SECONDS = 1.0;
export const LINE_GAP_SECONDS = 0.25;
/** A stage direction with no cues in it is a beat of action. Directions with cues take no time. */
export const PROSE_DIRECTION_SECONDS = 2.0;
/** No scene sequence is shorter than this. */
export const MIN_SCENE_SECONDS = 2.0;

export const CAMERA = 'camera';

// ------------------------------------------------------------- mapping --

export function defaultUnreal() {
  return {
    fps: 24,
    contentPath: '/Game/Scripto',
    characters: {}, // characterId → { asset, mark, idleSitting, idleStanding }
    locations: {}, // locationId → { map }
    animations: [], // [{ id, name, asset }]  name is what [anim:name] uses
    actors: [], // [{ id, name, label }]    other [actor:name] targets: an actor label in the level
  };
}

const str = (v) => (typeof v === 'string' ? v : '');

/**
 * Validate the `unreal` block of a project file. Entries for characters and locations
 * that no longer exist are dropped. `makeId` fills in missing row ids.
 */
export function normalizeUnreal(raw, { characterIds, locationIds, makeId }) {
  const out = defaultUnreal();
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return out;
  const fps = Number(raw.fps);
  if (Number.isFinite(fps) && fps >= 1 && fps <= 240) out.fps = Math.round(fps);
  if (str(raw.contentPath).trim()) out.contentPath = str(raw.contentPath).trim();
  const byId = (obj, ids, pick) => {
    const res = {};
    if (obj && typeof obj === 'object' && !Array.isArray(obj)) {
      for (const [id, v] of Object.entries(obj)) {
        if (ids.has(id) && v && typeof v === 'object') res[id] = pick(v);
      }
    }
    return res;
  };
  out.characters = byId(raw.characters, characterIds, (v) => ({
    asset: str(v.asset),
    mark: str(v.mark),
    idleSitting: str(v.idleSitting),
    idleStanding: str(v.idleStanding),
  }));
  out.locations = byId(raw.locations, locationIds, (v) => ({ map: str(v.map) }));
  const rows = (v) => (Array.isArray(v) ? v.filter((x) => x && typeof x === 'object') : []);
  const rowId = (v) => (typeof v === 'string' && v ? v : makeId());
  out.animations = rows(raw.animations).map((a) => ({ id: rowId(a.id), name: str(a.name), asset: str(a.asset) }));
  out.actors = rows(raw.actors).map((a) => ({ id: rowId(a.id), name: str(a.name), label: str(a.label) }));
  return out;
}

/** How a name is matched: lower case, spaces and underscores the same. */
export const nameKey = (s) => str(s).trim().toLowerCase().replace(/[\s_]+/g, '_');

/**
 * Turn whatever the user pasted into a plain object path. Accepts
 * "/Game/A/B", "/Game/A/B.B" and Unreal's Copy Reference form "/Script/Engine.X'/Game/A/B.B'".
 */
export function cleanAssetPath(raw) {
  let s = str(raw).trim();
  const quoted = s.match(/'([^']+)'/);
  if (quoted) s = quoted[1];
  return s.replace(/^"+|"+$/g, '').trim();
}

// ---------------------------------------------------------------- cues --

const TOKEN = /\[([a-z]+)(?::([^\]\n]*))?\]/gi;

/** Split text into cue tokens: [{ kind, value, index }]. */
export function tokenize(text) {
  const out = [];
  for (const m of str(text).matchAll(TOKEN)) {
    out.push({ kind: m[1].toLowerCase(), value: (m[2] ?? '').trim(), index: m.index, raw: m[0] });
  }
  return out;
}

export const hasCues = (text) => tokenize(text).length > 0;

/** The text with cues taken out, for word counts. */
export const stripCues = (text) => str(text).replace(TOKEN, ' ').replace(/[ \t]+/g, ' ').trim();

/** The animation names in an [anim:…] value: "a, b" → ['a', 'b']. Empty entries are skipped. */
export const animNames = (value) => str(value).split(',').map((s) => s.trim()).filter(Boolean);

/**
 * Parse the cues in one line into commands:
 *   { cmd: 'anim', actor, anims }        anims: the names in [anim:a,b], in order
 *   { cmd: 'lookat', actor, target }     actor may be 'camera'
 *   { cmd: 'audio', asset }              the line's recorded audio (dialogue only)
 * plus warnings for cues that don't make sense. Names are left unresolved.
 */
export function parseCues(text) {
  const commands = [];
  const warnings = [];
  let subject = null;
  let looking = false;
  for (const t of tokenize(text)) {
    if (t.kind === 'actor') {
      if (!t.value) {
        warnings.push(`${t.raw} has no name`);
        continue;
      }
      if (looking) {
        commands.push({ cmd: 'lookat', actor: subject, target: t.value });
        looking = false;
      } else {
        subject = t.value;
      }
    } else if (t.kind === 'lookat') {
      if (!subject) warnings.push('[lookat] needs an [actor:…] before it');
      else looking = true;
    } else if (t.kind === 'anim') {
      const anims = animNames(t.value);
      if (!anims.length) warnings.push(`${t.raw} has no animation name`);
      else if (!subject || nameKey(subject) === CAMERA) warnings.push(`[anim:${t.value}] needs a character [actor:…] before it`);
      else commands.push({ cmd: 'anim', actor: subject, anims });
    } else if (t.kind === 'audio') {
      if (!t.value) warnings.push(`${t.raw} has no audio asset`);
      else commands.push({ cmd: 'audio', asset: t.value });
    } else {
      warnings.push(`Unknown cue ${t.raw}`);
    }
  }
  if (looking) warnings.push('[lookat] needs an [actor:…] after it');
  return { commands, warnings };
}

/** Cues read as plain words, for PDF and Fountain: "[actor:joe] is [anim:sitting_down]" → "JOE is sitting down". */
export function humanizeCues(text) {
  return str(text)
    .replace(TOKEN, (_, kind, value = '') => {
      const v = value.trim().replace(/_+/g, ' ');
      switch (kind.toLowerCase()) {
        case 'actor': return v.toUpperCase();
        case 'anim': return animNames(value).map((a) => a.replace(/_+/g, ' ')).join(', then ');
        case 'audio': return '';
        case 'lookat': return ' looks at ';
        default: return v;
      }
    })
    .replace(/[ \t]{2,}/g, ' ')
    .trim();
}

// ------------------------------------------------------------- resolving --

/** Build lookups from the project for names used in cues. */
export function makeResolver(project) {
  const unreal = project.unreal || defaultUnreal();
  const chars = new Map();
  const firstNames = new Map();
  for (const c of project.characters) {
    const key = nameKey(c.name);
    if (!key) continue;
    if (!chars.has(key)) chars.set(key, c);
    const first = nameKey(c.name.trim().split(/\s+/)[0]);
    firstNames.set(first, firstNames.has(first) ? null : c); // null: ambiguous
  }
  const anims = new Map();
  for (const a of unreal.animations) if (nameKey(a.name)) anims.set(nameKey(a.name), a);
  const actors = new Map();
  for (const a of unreal.actors) if (nameKey(a.name)) actors.set(nameKey(a.name), a);

  return {
    unreal,
    character(name) {
      const k = nameKey(name);
      return chars.get(k) || firstNames.get(k) || null;
    },
    /** A [actor:…] name: the camera, a character, or another actor in the level. */
    actor(name) {
      const k = nameKey(name);
      if (k === CAMERA) return { type: CAMERA };
      const c = this.character(name);
      if (c) return { type: 'character', id: c.id };
      const a = actors.get(k);
      if (a) return { type: 'level', name: a.name, label: a.label.trim() || a.name.trim() };
      return null;
    },
    animation(name) {
      return anims.get(nameKey(name)) || null;
    },
  };
}

/** Every [actor:…] and [anim:…] name used in the project, with how often, for the mapping page. */
export function cueUsage(project) {
  const actors = new Map();
  const anims = new Map();
  const bump = (map, name) => {
    const k = nameKey(name);
    if (!k) return;
    const e = map.get(k) || { name, count: 0 };
    e.count++;
    map.set(k, e);
  };
  for (const ep of project.episodes) {
    for (const scene of ep.scenes) {
      for (const line of scene.lines) {
        for (const t of tokenize(line.text)) {
          if (t.kind === 'actor') bump(actors, t.value);
          else if (t.kind === 'anim') animNames(t.value).forEach((a) => bump(anims, a));
        }
      }
    }
  }
  return { actors, anims };
}

/**
 * Whether an animation leaves the character sitting or standing, from its name:
 * "sitting_at_bar" → sitting, "stand_up" → standing. null when the name doesn't say.
 */
export function postureOf(animName) {
  const k = nameKey(animName);
  if (/(^|_)(sit|sits|sitting|seated|sat)(_|$)|sit_down/.test(k)) return 'sitting';
  if (/(^|_)(stand|stands|standing|stood)(_|$)|stand_up/.test(k)) return 'standing';
  return null;
}

/** A character's idle setting: an animation name from the list, or an asset path. */
function resolveIdle(r, value) {
  const v = str(value).trim();
  if (!v) return { asset: '' };
  if (v.startsWith('/')) return { asset: cleanAssetPath(v) };
  const anim = r.animation(v);
  return anim && cleanAssetPath(anim.asset) ? { asset: cleanAssetPath(anim.asset), name: anim.name } : { asset: '', missing: v };
}

// ---------------------------------------------------------------- timing --

function countWords(text) {
  const t = stripCues(text).replace(/^\s*\([^)\n]*\)\s*/, ''); // a leading (beat) isn't spoken
  return t ? t.split(/\s+/).filter((w) => /[\p{L}\p{N}]/u.test(w)).length : 0;
}

/** Seconds a line of dialogue takes, not counting the gap after it. */
export function dialogueSeconds(text) {
  return Math.max(MIN_LINE_SECONDS, countWords(text) / WORDS_PER_SECOND);
}

const round3 = (n) => Math.round(n * 1000) / 1000;

// ------------------------------------------------------------------ plan --

/**
 * Build the plan for one episode. `episodeNumber` is 1-based.
 * Returns the plan object; plan.warnings lists everything that didn't resolve.
 */
export function buildPlan(project, ep, { episodeNumber = 1, exportedAt = new Date().toISOString() } = {}) {
  const r = makeResolver(project);
  const { unreal } = r;
  const warnings = [];
  const usedChars = new Set();
  const usedAnims = new Map();
  const charName = (id) => project.characters.find((c) => c.id === id)?.name.trim() || 'Unknown';

  const scenes = ep.scenes.map((scene, si) => {
    const sceneNo = si + 1;
    const where = (line, li) => `Scene ${sceneNo}, line ${li + 1}`;
    const warn = (line, li, msg) => warnings.push({ scene: sceneNo, line: li + 1, lineId: line.id, message: `${where(line, li)}: ${msg}` });
    const events = [];
    const present = new Set();
    let t = 0;
    let cameraCued = false;

    const target = (line, li, name) => {
      const a = r.actor(name);
      if (!a) warn(line, li, `"${name}" is not a character or a mapped actor`);
      return a;
    };

    scene.lines.forEach((line, li) => {
      const { commands, warnings: cueWarnings } = parseCues(line.text);
      cueWarnings.forEach((m) => warn(line, li, m));

      let audio = null;
      for (const c of commands) {
        if (c.cmd === 'audio') {
          if (line.type !== 'dialogue') warn(line, li, `[audio:${c.asset}] only works in a line of dialogue`);
          else if (audio) warn(line, li, `more than one [audio:…]; using [audio:${audio}]`);
          else audio = cleanAssetPath(c.asset);
          continue;
        }
        const who = target(line, li, c.actor);
        if (!who) continue;
        if (c.cmd === 'anim') {
          if (who.type !== 'character') {
            warn(line, li, `[anim:${c.anims.join(',')}] can only be played by a character, not "${c.actor}"`);
            continue;
          }
          // Each plays once, in order; an unmapped one is left out of the chain.
          const anims = [];
          for (const name of c.anims) {
            const anim = r.animation(name);
            if (!anim || !cleanAssetPath(anim.asset)) {
              warn(line, li, `animation "${name}" has no Unreal asset mapped`);
              continue;
            }
            usedAnims.set(nameKey(anim.name), cleanAssetPath(anim.asset));
            anims.push({ name: anim.name, asset: cleanAssetPath(anim.asset), posture: postureOf(anim.name) });
          }
          if (!anims.length) continue;
          present.add(who.id);
          events.push({ t: round3(t), kind: 'anim', actor: who.id, anims });
        } else if (c.cmd === 'lookat') {
          const tgt = target(line, li, c.target);
          if (!tgt) continue;
          if (tgt.type === CAMERA) {
            warn(line, li, 'nothing can [lookat] the camera');
            continue;
          }
          const targetRef = tgt.type === 'character' ? { type: 'character', id: tgt.id } : { type: 'level', label: tgt.label };
          if (tgt.type === 'character') present.add(tgt.id);
          if (who.type === CAMERA) {
            cameraCued = true;
            events.push({ t: round3(t), kind: 'camera', target: targetRef });
          } else if (who.type === 'character') {
            present.add(who.id);
            events.push({ t: round3(t), kind: 'face', actor: who.id, target: targetRef });
          } else {
            warn(line, li, `"${c.actor}" is a level actor; only characters and the camera can [lookat]`);
          }
        }
      }

      const text = stripCues(line.text);
      if (line.type === 'dialogue') {
        const ch = project.characters.find((c) => c.id === line.characterId);
        if (!ch) {
          warn(line, li, 'dialogue has no speaker');
          return;
        }
        if (!text) return;
        present.add(ch.id);
        const dur = dialogueSeconds(line.text);
        // With [audio:…], Unreal replaces this estimate with the sound's real length.
        const ev = { t: round3(t), dur: round3(dur), kind: 'dialogue', actor: ch.id, lineId: line.id, text };
        if (audio) ev.audio = audio;
        events.push(ev);
        t += dur + LINE_GAP_SECONDS;
      } else if (text && !commands.length && !cueWarnings.length && !audio) {
        events.push({ t: round3(t), dur: PROSE_DIRECTION_SECONDS, kind: 'direction', lineId: line.id, text });
        t += PROSE_DIRECTION_SECONDS;
      }
    });

    // Camera: with no camera cues in the scene, cut to whoever is talking. Either way,
    // anything before the first cut is covered by a wide shot of everyone.
    if (!cameraCued) {
      let last = null;
      for (const e of events.filter((x) => x.kind === 'dialogue')) {
        if (e.actor === last) continue;
        events.push({ t: e.t, kind: 'camera', target: { type: 'character', id: e.actor }, auto: true });
        last = e.actor;
      }
    }
    if (!events.some((e) => e.kind === 'camera' && e.t === 0)) {
      events.push({ t: 0, kind: 'camera', target: { type: 'wide' }, auto: true });
    }
    // Stable order: by time, then anims and facing before the cut, dialogue last.
    const order = { anim: 0, face: 1, camera: 2, direction: 3, dialogue: 4 };
    events.sort((a, b) => a.t - b.t || order[a.kind] - order[b.kind]);
    // Two cuts at the same moment: the later cue wins.
    for (let i = events.length - 1; i > 0; i--) {
      const e = events[i];
      if (e.kind !== 'camera') continue;
      const dup = events.findIndex((x, j) => j < i && x.kind === 'camera' && x.t === e.t);
      if (dup >= 0) events.splice(dup, 1);
    }

    present.forEach((id) => usedChars.add(id));
    const loc = project.locations.find((l) => l.id === scene.locationId) || null;
    const map = loc ? cleanAssetPath(unreal.locations[loc.id]?.map) : '';
    if (!loc) warnings.push({ scene: sceneNo, message: `Scene ${sceneNo}: no location, so it will be built in whatever level is open` });
    else if (!map) warnings.push({ scene: sceneNo, message: `Scene ${sceneNo}: location "${loc.name.trim() || 'Unnamed'}" has no Unreal level mapped` });
    if (!events.some((e) => e.kind === 'dialogue' || e.kind === 'direction')) {
      warnings.push({ scene: sceneNo, message: `Scene ${sceneNo}: has no dialogue, so its sequence is empty` });
    }

    return {
      id: scene.id,
      index: sceneNo,
      title: scene.heading.trim() || loc?.name.trim().toUpperCase() || `Scene ${sceneNo}`,
      location: loc ? { id: loc.id, name: loc.name.trim(), map } : null,
      duration: round3(Math.max(t, MIN_SCENE_SECONDS)),
      characters: [...present],
      events,
    };
  });

  const characters = project.characters
    .filter((c) => usedChars.has(c.id))
    .map((c) => {
      const m = unreal.characters[c.id] || {};
      const asset = cleanAssetPath(m.asset);
      if (!asset) warnings.push({ message: `Character "${charName(c.id)}" has no Unreal asset mapped; it gets a placeholder` });
      const idle = {};
      for (const [posture, key] of [['sitting', 'idleSitting'], ['standing', 'idleStanding']]) {
        const res = resolveIdle(r, m[key]);
        if (res.missing) warnings.push({ message: `Character "${charName(c.id)}": idle "${res.missing}" is not in the animation list` });
        idle[posture] = res.asset;
      }
      return {
        id: c.id,
        name: c.name.trim() || 'Unnamed',
        asset,
        mark: str(m.mark).trim() || `MARK_${(c.name.trim() || 'Unnamed').replace(/\W+/g, '')}`,
        color: c.color,
        idle,
      };
    });

  return {
    format: PLAN_FORMAT,
    version: PLAN_VERSION,
    exportedAt,
    fps: unreal.fps,
    contentPath: cleanAssetPath(unreal.contentPath) || '/Game/Scripto',
    series: project.series.title.trim() || 'Untitled Series',
    episode: { id: ep.id, number: episodeNumber, title: ep.title.trim() },
    characters,
    animations: Object.fromEntries(usedAnims),
    scenes,
    warnings,
  };
}

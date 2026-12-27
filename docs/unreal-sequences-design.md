# Scripto → Unreal Engine 5: rough-draft Level Sequences

Status: proposal. Nothing here is built yet. The UE Python sketches have not been run in an editor.
Target: UE 5.4–5.6 with the Python Editor Script Plugin enabled. §5.6 adds generated motion with
NVIDIA Kimodo, which works on any of these versions run outside the editor, and inside Sequencer from 5.9.

---

## 1. What Scripto has today

### Data model (`src/js/store.js`)

A project is one JSON object. `normalize()` rebuilds it field by field on every load:

```
project
├─ app: "scripto", version: 1
├─ series      { title, logline, background, notes, timeline[{id, when, title, text}] }
├─ characters[ { id, name, actor, description, traits[], color } ]
├─ locations[  { id, name, description, assets[{ id, name, note }] } ]
└─ episodes[   { id, title, synopsis,
                 scenes[{ id, heading, locationId|null,
                          lines[ { id, type:"dialogue", characterId, text }
                               | { id, type:"direction", text } ] }] } ]
```

Facts that drive this design:

- **Every object has a stable `id`** (`uid()`, a short random string). `normalize()` keeps existing
  ids, and "Import… keep both" on the iPad goes through `normalize()`, so ids survive copies.
  UE bindings can be keyed by Scripto id.
- **`normalize()` drops unknown fields.** Adding something like `character.ue = {...}` means
  changing `normalize()` and bumping `version`. Anything that rides inside `text` costs nothing:
  it survives load, undo, autosave, the web app and older builds.
- **Stage directions are free text.** There is no structure inside a line. The only convention is a
  leading `(parenthetical)` on dialogue, which `export.js` splits off (`splitParenthetical`).
- **A scene has at most one location** (`locationId`). Location "assets" are props, set pieces and
  wardrobe: a name plus a note.
- **There is no timing.** The only duration is `episodeStats()`: 150 spoken words per minute.
- Lines are edited in plain `<textarea>`s (`views/script.js`), so there is no rich-text layer.
- The composer's `Name: text` shortcut (`/^([^:\n]{1,40}):/`) only switches speaker when the
  part before the colon matches a character, so a line starting with `[[Dana: sit]]` is left alone.

### Save and export

- **`.scripto`** is `JSON.stringify(project, null, 2)`. Desktop writes it atomically (`main.js`
  `writeAtomic`), autosaving 400 ms after a change. The web app keeps it in browser storage and
  can download or share it.
- **Fountain** (`toFountain`): headings, action, cues, parentheticals. A direction beginning with
  `[` gets a forcing `!`.
- **PDF** (`toPrintHtml` → Electron `printToPDF`, or the print sheet on the web).
- `exportText({name, content, extension, label})` already exists on both platforms. A new export
  format needs no new IPC.

---

## 2. Design at a glance

```
 Scripto (writer)                     Unreal Editor (layout artist)
 ─────────────────                    ─────────────────────────────
 script text + [[cues]]
        │  cues.js parses, checks
        │  names as you type
        ▼
 File › Export Episode for Unreal…
        │
        ▼
 E01.scripto-plan.json  ───────────▶  scripto importer (Python)
 (beats, resolved ids,                  ├─ reads <Series>.bindings.json
  word counts, cues)                    │    (Scripto ids → UE assets/actors)
                                        ├─ timing, blocking, camera math (pure Python)
                                        └─ build.py → LS_E01 master + one sequence per scene
```

Main decisions:

1. **Cues live inside line text as Fountain notes, `[[ … ]]`.** The `.scripto` format does not
   change. Fountain export already treats `[[ ]]` as notes, which other apps hide. PDF export
   strips cues.
2. **Scripto parses and Unreal schedules.** Scripto knows the characters, so it resolves names and
   flags typos while you write. Unreal knows animation lengths, walking distances and audio
   durations, so the final timing is worked out there. The plan file between them is
   engine-neutral and easy to diff.
3. **UE knowledge stays on the UE side**, in a bindings manifest keyed by Scripto id. Writers
   never see asset paths, and the iPad app doesn't need to know Unreal exists.
4. **Every cue is optional.** A script with no cues still imports: characters are placed, lines
   are timed, and a default set of shots is generated. Cues override those defaults.

---

## 3. Expanded stage-direction syntax

### 3.1 Where cues go

A cue is `[[ … ]]` anywhere in a **direction or dialogue line**. Several cues can sit side by side.
A cue fires at its position in the line: one halfway through a speech fires halfway through the
spoken time. Cues at the same position start together.

```
[[WIDE]] [[Dana: at Fridge; look Microwave]] DANA stares at the microwave. [[INSERT Microwave]] The display reads 47:00.
```

How a cue is classified (first match wins, case-insensitive):

| Cue looks like | Kind |
| --- | --- |
| `Name: …` (a colon after a character name) | character action |
| first word is a shot type, or `CAM` | camera |
| `BEAT`, `HOLD`, `PAUSE` | timing |
| `SFX`, `MUSIC` | sound |
| `NOTE …`, or anything else | note: ignored, with a warning if it looked like a typo |

Names resolve as the composer's `matchSpeaker()` does: the exact name, or a unique first name.
"Mr. Pell" can be `[[Pell: …]]`. Prop and mark names resolve against the scene location's
**assets** (and against extra marks defined in the bindings manifest, such as `Door`).

### 3.2 Camera

```
[[<SHOT> <subject>[, <subject>…] [over <char>] [from left|right|high|low] [<n>mm] [<move>] [hold <dur>]]]
```

| Shot | Meaning | Default framing (subject height covered) | Lens |
| --- | --- | --- | --- |
| `EWS` | extreme wide, whole set | location bounds | 18 mm |
| `WIDE` / `WS` | full body, or the room when no subject is given | 1.25 × character height | 24 mm |
| `MS` / `MED` | waist up | 85 cm | 35 mm |
| `MCU` | chest up | 50 cm | 50 mm |
| `CU` | face | 30 cm | 75 mm |
| `ECU` | eyes, mouth | 12 cm | 100 mm |
| `TWO` / `GROUP` | everyone named, side by side | spread + 80 cm | 35 mm |
| `OTS A over B` | on A, over B's shoulder | as MCU | 50 mm |
| `POV A` | from A's eyes toward what A is looking at | n/a | 35 mm |
| `INSERT <prop>` | a prop close up | prop bounds × 1.3 | 50 mm |
| `CAM AUTO` | go back to automatic shots | | |

Moves: `push` (dolly in about 30%), `pull` (dolly out), `pan to <subject>`, `track` (follow the
subject's moves), `static` (the default). Duration: `over 2s`, otherwise the length of the shot.

A camera cue cuts to the new shot, and the shot holds until the next camera cue or the end of the
scene. Examples: `[[CU Dana]]`, `[[OTS Dana over Gus]]`, `[[TWO Dana, Gus from high]]`,
`[[MS Gus push]]`, `[[INSERT Microwave 85mm]]`.

### 3.3 Character actions

```
[[<Character>: <verb> [args] [<dur>] ; <verb> … ]]
```

`;` runs actions one after another for that character. Separate cues run at the same time.

| Verb | Args | Effect in UE |
| --- | --- | --- |
| `at` | mark | place instantly (use at scene start) |
| `offstage` | | not present until `enter` |
| `enter` | mark (an entrance) | appears at the mark, plays enter/walk |
| `exit` | mark | walks to the mark, then disappears |
| `walk to` / `run to` | mark, prop or character | moves along a straight path with the locomotion clip |
| `turn to` / `look` | mark, prop, character, `camera` | turns the body (yaw); head-only look-at comes later |
| `sit` / `stand` | optional prop (`sit Chair`) | transition clip, then a seated or standing idle loop |
| `gesture` / `react` | catalog tag (`shrug`, `facepalm`, `startled`) | one-shot clip on an upper layer |
| `idle` | catalog tag (`nervous`, `bored`) | changes the base idle loop |
| `play` | catalog id | escape hatch: any clip from the action catalog |
| `wait` | duration | delays this character's next action |

Durations are written `1.5s` or `36f`. Verb names come from the action catalog (§4.3), so a team can
add verbs without changing Scripto. Scripto only warns about verbs it doesn't know.

Parentheticals: the manifest can map them to actions (`entering → enter`, `sighs → gesture sigh`),
so existing scripts get some movement with no cues at all.

**Style phrases (for generated motion, §5.6).** Any action can end with a quoted description of how
it is done, and `do` takes a description on its own:

```
[[Dana: walk to Fridge "stomping, annoyed"]]
[[Gus: do "slowly lowers the burrito, never breaking eye contact" 2s]]
```

With hand-made catalog clips the phrase is ignored, apart from choosing a tagged variant when one
matches. With Kimodo it becomes the text prompt. Scripto only checks that the quotes are closed.

### 3.4 Timing and sound

- `[[BEAT]]` adds 1 s at that point. `[[HOLD 2.5s]]` and `[[PAUSE 2.5s]]` add that much.
- `[[SFX ding]]` and `[[MUSIC sting_01]]` add an audio section, looked up in the manifest's sound
  table.

### 3.5 The sample episode, marked up

```
INT. BREAK ROOM – DAY

[[WIDE]] [[Dana: at Fridge; look Microwave]] [[Gus: offstage]]
DANA stares at the microwave. [[INSERT Microwave]] The display reads 47:00.

            DANA
  [[CU Dana]] Who puts a burrito in for forty-seven minutes?

            GUS
  (entering) [[Gus: enter Door; walk to Microwave]] [[MS Gus track]]
  It's not a burrito. It's a commitment.

            DANA
  [[OTS Dana over Gus]] It's a fire hazard.

            GUS
  [[OTS Gus over Dana]] Everything worth doing is a fire hazard, Dana.

[[SFX ding]] The microwave dings. [[TWO Dana, Gus]] [[HOLD 2s]] Nobody moves.
```

Estimated timeline at 24 fps, with no recorded audio:

| t (s) | Beat | Shot |
| --- | --- | --- |
| 0.0–2.7 | Direction (9 words, 0.3 s/word, clamped to 1–4 s) | WIDE, then INSERT Microwave at 1.5 s |
| 2.7–6.2 | DANA, 8 words ÷ 2.5 w/s + 0.25 s gap | CU Dana |
| 6.2–9.2 | GUS, 7 words; his walk runs alongside the line | MS Gus, tracking |
| 9.2–11.1 | DANA, 4 words | OTS Dana over Gus |
| 11.1–14.5 | GUS, 8 words | OTS Gus over Dana |
| 14.5–18.0 | Direction 1.5 s + HOLD 2 s; ding at 14.5 s | TWO Dana, Gus |

About 18 s, or 432 frames.

### 3.6 Scripto changes

| File | Change |
| --- | --- |
| `src/js/cues.js` (new) | `parseCues(text, ctx)` returns `{ plain, cues[{kind, offsetWords, …}], warnings }`; `stripCues(text)`. No DOM, so it can be unit-tested in Node. |
| `export.js` | `toPrintHtml`: strip cues by default. `toFountain`: leave them in (they are valid notes). New `toUnrealPlan(ep)`. |
| `store.js` | `episodeStats`: count words on `stripCues(text)`. No change to the model or to `normalize()`. |
| `views/script.js` | A line made only of cues is saved as a direction, whoever is selected as speaker. A warning dot appears on lines with unresolved names, and hovering lists them. Inline syntax colouring (a mirror div behind the textarea) can come later. |
| `main.js`, `app.js` | "Export Episode for Unreal…" calls the existing `exportText` with extension `scripto-plan.json`. |

---

## 4. Linking Scripto to real UE assets

### 4.1 The bindings manifest

One file per series in the UE project, for example `<Project>/Scripto/TheBreakRoom.bindings.json`.
Keys are Scripto ids. Names are kept for people to read and as a fallback when an id isn't found,
for example after a character is deleted and re-created.

```jsonc
{
  "series": "The Break Room",
  "fps": 24,
  "output": "/Game/Cinematics/Scripto/TheBreakRoom",
  "characters": {
    "k3x9a2f81bq": {
      "name": "Dana",
      "actor_tag": "scripto.char.Dana",          // level actor to possess, created if missing
      "class": "/Game/Characters/Dana/BP_Dana",  // used to place one when missing
      "anim_component": "Body",                  // MetaHuman body skeletal mesh component
      "skeleton": "metahuman",                   // picks clips from the action catalog
      "height_cm": 168,
      "walk_speed_cm_s": 140,
      "idle": "idle_standing_alert"
    }
  },
  "locations": {
    "p7q2m0d4zz1": {
      "name": "Break Room",
      "map": "/Game/Maps/BreakRoom",
      "stage_front": "scripto.mark.StageFront",  // the audience side; cameras stay on it
      "default_marks": ["scripto.mark.A", "scripto.mark.B", "scripto.mark.C"],
      "marks": { "Door": "scripto.mark.Door" },  // extra marks that aren't Scripto assets
      "assets": {
        "a19fk2m...": { "name": "Microwave", "actor_tag": "scripto.prop.Microwave" },
        "b72kd0q...": { "name": "Laminated signs", "ignore": true }
      }
    }
  },
  "actions": "/Game/Pipeline/Scripto/DT_ScriptoActions",
  "parentheticals": { "entering": "enter Door", "sighs": "gesture sigh" },
  "sounds": { "ding": "/Game/Audio/SFX/S_Microwave_Ding" },
  "dialogue_audio": "/Game/Audio/TheBreakRoom/{episode}/{lineId}"   // optional, see §5.2
}
```

Conventions keep the file short. When a location asset has no entry, the importer looks for a
level actor tagged `scripto.prop.<Asset Name>`. When a character has no entry, it tries
`/Game/Characters/<Name>/BP_<Name>`. Actor **tags** are used rather than labels, because labels
get renamed.

`scripto_import --init plan.json` writes or updates the manifest. It adds every character,
location and asset in the plan with its conventional guess and `"status": "unbound"`, and leaves
existing entries alone. This is the hand-off from the writer: "here is everything the script
needs".

Wardrobe and similar assets are marked `"ignore": true`. A later version can map wardrobe entries
to MetaHuman outfit variants.

### 4.2 Why not store this in the `.scripto` file

It would mean a format version bump, `normalize()` changes, and new UI in a writing app (including
the iPad, which can't check UE paths). Also, a series could be built in more than one UE project.
If writers later want to see which characters are bound, Scripto can read the manifest without
owning it.

### 4.3 Action catalog

A DataTable (`DT_ScriptoActions`, row struct `FScriptoActionRow`), or JSON for the first version:

```jsonc
{
  "sit":     { "metahuman": { "in": "/Game/Anim/MH/AS_Sit_Down", "loop": "/Game/Anim/MH/AS_Sit_Idle" }, "posture": "seated" },
  "stand":   { "metahuman": { "in": "/Game/Anim/MH/AS_Stand_Up" }, "posture": "standing" },
  "walk":    { "metahuman": { "loop": "/Game/Anim/MH/AS_Walk_Fwd" }, "locomotion": true },
  "gesture": { "metahuman": { "shrug": "/Game/Anim/MH/AS_Shrug", "facepalm": "/Game/Anim/MH/AS_Facepalm" }, "layer": 2 },
  "idle":    { "metahuman": { "alert": "...", "nervous": "...", "bored": "..." }, "loop": true },
  "talk":    { "metahuman": { "loop": "/Game/Anim/MH/AS_Talk_Gesture_Loop" }, "layer": 2, "auto": "during_own_lines" }
}
```

Missing verbs or clips fall back (an unknown gesture to `idle`, an unknown idle to the default) and
are listed in the import report. Generating a draft never fails on a missing clip.

---

## 5. The UE Editor Python importer

### 5.1 Layout

`Content/Python` is on UE's `sys.path` automatically:

```
Content/Python/scripto/
  __init__.py
  plan.py       load and validate the plan JSON into dataclasses          (pure)
  bindings.py   load the manifest; resolve ids → tags/paths; --init       (pure)
  schedule.py   beat timing: words, HOLDs, blocking actions, audio        (pure)
  blocking.py   per-character position/facing/posture over time          (pure)
  camera.py     shot → camera transform, lens, focus distance            (pure)
  coverage.py   automatic shot rules                                      (pure)
  build.py      the only module that imports `unreal`
  compat.py     version shims for the Sequencer API calls that move between releases
  report.py     log, plus a text report next to the plan
```

Everything marked *pure* runs under plain `pytest` outside the editor, fed the sample episode.
Only `build.py` and `compat.py` need UE. Run it from the Python console, from a Tools menu entry
(`unreal.ToolMenus`), or from an Editor Utility Widget:

```python
import scripto
scripto.run(plan="D:/Show/E01.scripto-plan.json",
            bindings="D:/Show/UE/Scripto/TheBreakRoom.bindings.json")
```

### 5.2 Pipeline

1. **Load and resolve.** Every cue's character, prop and mark gets an actor tag or asset path.
   Unresolved cues are dropped with a warning.
2. **Schedule** (`schedule.py`), working through the beats in order:
   - Dialogue: if `dialogue_audio` has a sound for this `lineId`, use its length. Otherwise
     `max(1.0, words / 2.5) + 0.25` s, which matches Scripto's 150 wpm.
   - Direction: `clamp(words × 0.3, 1, 4)` s, plus `HOLD`s, and at least as long as any *blocking*
     action that starts in it. A walk inside a direction waits for the walk to finish. A walk
     inside dialogue doesn't hold up the line.
   - A cue's time is `beat_start + beat_duration × (word offset / words)`.
   - Walk length is distance ÷ `walk_speed_cm_s`, with positions from the blocking pass.
     Clip-based actions use the clip length. Scheduling and blocking run together, one beat at a
     time.
   Recording a table read or generating TTS per line, named by line id, gives real timing with no
   change to the script.
3. **Block** (`blocking.py`). Each character's state is mark/position, yaw, posture and whether
   they're present. If no cue places a character, everyone who speaks or is named in caps in the
   scene goes on `default_marks` in order, facing the centre of the group. A character whose first
   action is `enter` starts offstage.
4. **Shots.** Explicit camera cues come first. Where there are none, or after `[[CAM AUTO]]`,
   `coverage.py` applies these rules, in order:
   1. The scene opens on a WIDE of the location for its first beat (at least 2 s).
   2. Each dialogue line gets a single shot of the speaker (MCU). In a back-and-forth between two
      people, alternate OTS shots: speaker over listener.
   3. A direction with an `enter`, `exit` or `walk` gets a WIDE. A direction that mentions a
      location asset by name ("stares at the microwave") gets an INSERT of it.
   4. Lines under 1.5 s don't get their own cut. They fold into a TWO of the speakers involved.
5. **Camera placement** (`camera.py`). These are rough-draft numbers, not good cinematography:
   - Lens: vertical FOV `= 2·atan(sensor_h / 2f)`, using the CineCamera's default 16:9 filmback.
   - Distance `= frame_height / (2·tan(vFOV/2))`, aimed at eye height (`0.93 × height_cm`) for CU
     and MCU, and lower for MS and WIDE.
   - Angle: 30° off the subject's facing direction, **always on the `stage_front` side**. That is
     the multi-camera sitcom rule, and it keeps every shot on one side of the 180° line for free.
   - OTS A over B: start at B's shoulder, move 70 cm back along A→B and 40 cm toward stage front,
     and look at A's eyes.
   - TWO: centred on the midpoint, perpendicular to the line between them, on the audience side.
     Width fits the spread.
   - Focus: manual distance set to the computed subject distance. Tracking focus on spawned or
     possessed actors can come later.
   - Walls are not checked for in v1. v2 can line-trace from subject to camera and dolly in when
     the trace hits something.
6. **Build** (`build.py`): see the sketch below.
7. **Save and report.** Generated assets get metadata `scripto.generated=true` and
   `scripto.plan_hash`. The report lists bound and unbound items, fallbacks, dropped cues, and
   the final timing for each line.

### 5.3 Output

```
/Game/Cinematics/Scripto/TheBreakRoom/E01_TheMicrowave/
  LS_E01_TheMicrowave            master: Cinematic Shot track, one section per scene
  Generated/
    LS_E01_S01_BreakRoom         one sequence per scene
```

**Re-import:** generated scene sequences are rebuilt from scratch every time. The importer refuses
to overwrite a sequence without the `scripto.generated` tag. To keep hand edits, an artist
duplicates a scene into `Edit/` and points the master's shot section at the copy. The importer
never touches `Edit/`. Merging by line id is possible later, but rebuild-and-promote is enough for
rough drafts.

### 5.4 Characters: possess, don't spawn

Characters are **possessed level actors** found by `actor_tag`. If an actor is missing, the importer
places one from `class` in a `<Map>_Scripto` sublevel, so the main map stays clean. The reason:
MetaHuman bodies are animated through the `Body` skeletal mesh component, and binding a component
under a possessed actor is the well-trodden path in Python. Doing it under a spawnable's template
is not. Cameras are spawnables, because they belong to the sequence.

### 5.5 `build.py` sketch

```python
import unreal
from . import compat

EAS = unreal.get_editor_subsystem(unreal.EditorActorSubsystem)

def build_scene(sp, ctx):
    """sp: a fully scheduled ScenePlan (pure data). ctx: paths, fps, resolver, report."""
    seq = ctx.new_generated_sequence(f"LS_{ctx.ep_code}_S{sp.index:02d}_{sp.slug}")
    seq.set_display_rate(unreal.FrameRate(ctx.fps, 1))
    seq.set_playback_start(0)
    seq.set_playback_end(ctx.f(sp.duration))

    with unreal.ScopedSlowTask(len(sp.cast) + len(sp.shots), f"Scene {sp.index}") as task:
        task.make_dialog(True)
        for cast in sp.cast:
            task.enter_progress_frame(1, cast.name)
            build_character(seq, cast, ctx)
        cut_track = compat.add_root_track(seq, unreal.MovieSceneCameraCutTrack)
        for shot in sp.shots:
            task.enter_progress_frame(1, shot.name)
            cam = build_camera(seq, shot, ctx)
            sec = cut_track.add_section()
            sec.set_range(ctx.f(shot.start), ctx.f(shot.end))
            compat.set_camera_binding(seq, sec, cam)

    audio = None
    for beat in sp.beats:
        compat.add_marker(seq, ctx.f(beat.start), beat.label)   # "DANA: Who puts a burrito…"
        for snd in beat.sounds:                                  # dialogue audio and SFX
            audio = audio or compat.add_root_track(seq, unreal.MovieSceneAudioTrack)
            s = audio.add_section()
            s.set_sound(unreal.load_asset(snd.path))
            s.set_range(ctx.f(snd.start), ctx.f(snd.start + snd.length))
    return seq


def build_character(seq, cast, ctx):
    actor = ctx.find_or_place_actor(cast.binding)               # by tag, else from class
    b = seq.add_possessable(actor)
    xf = b.add_track(unreal.MovieScene3DTransformTrack).add_section()
    xf.set_range(0, ctx.f(ctx.scene_end))
    for k in cast.transform_keys:                               # from blocking.py
        compat.key_transform(xf, ctx.f(k.t), k.location, k.yaw,
                             interp="linear" if k.moving else "constant")

    body = compat.component_binding(seq, b, actor, cast.binding.anim_component)
    track = body.add_track(unreal.MovieSceneSkeletalAnimationTrack)
    for clip in cast.clips:                                     # idle on row 0, actions above
        s = track.add_section()
        s.set_range(ctx.f(clip.start), ctx.f(clip.end))
        s.set_row_index(clip.layer)
        params = s.get_editor_property("params")
        params.set_editor_property("animation", unreal.load_asset(clip.asset))
        s.set_editor_property("params", params)
        compat.set_ease(s, ctx.f(clip.blend_in), ctx.f(clip.blend_out))


def build_camera(seq, shot, ctx):
    # Configure a temporary level actor, turn it into a spawnable, then remove it.
    tmp = EAS.spawn_actor_from_class(unreal.CineCameraActor, shot.keys[0].location, shot.keys[0].rotation)
    comp = tmp.get_cine_camera_component()
    comp.set_editor_property("current_focal_length", shot.lens_mm)
    fs = comp.get_editor_property("focus_settings")
    fs.set_editor_property("focus_method", unreal.CameraFocusMethod.MANUAL)
    fs.set_editor_property("manual_focus_distance", shot.focus_cm)
    comp.set_editor_property("focus_settings", fs)
    b = seq.add_spawnable_from_instance(tmp)
    EAS.destroy_actor(tmp)
    b.set_display_name(shot.name)                               # "CAM_S01_04_OTS_Dana_over_Gus"
    xf = b.add_track(unreal.MovieScene3DTransformTrack).add_section()
    xf.set_range(ctx.f(shot.start), ctx.f(shot.end))
    for k in shot.keys:                                         # 1 key static, 2+ for push/pull/track
        compat.key_transform(xf, ctx.f(k.t), k.location, k.rotation, interp="cubic")
    return b
```

`compat.py` holds the calls that differ between releases or that I haven't verified:

| Shim | What it covers |
| --- | --- |
| `add_root_track` | `add_track` (5.2+) vs the older `add_master_track` |
| `set_camera_binding` | `get_binding_id` vs `get_portable_binding_id`, which changed around 5.3 |
| `add_marker` | `MovieSceneMarkedFrame.frame_number` is in **tick resolution**, not display frames: convert with `get_tick_resolution()` |
| `component_binding` | possessable for a component, parented under the actor binding |
| `key_transform` | channel order of `get_all_channels()` on a transform section (Location XYZ, Rotation XYZ = roll/pitch/yaw, Scale XYZ) and setting interpolation per key |
| `set_ease` | section easing fields |

### 5.6 Generated motion with NVIDIA Kimodo (UE 5.9)

Kimodo is NVIDIA's open text-to-motion model (`nv-tlabs/kimodo`, NVIDIA Open Model License). It
generates skeletal body motion from a text prompt plus optional constraints: a path, key poses at
given frames, and a duration. UE 5.9 ships an **experimental** plugin that runs it inside Sequencer.
Epic's release notes call the plugin GaiA, and a 5.9 Preview 2 post called it AnimGenOffline. I
haven't confirmed how those names relate.

Kimodo needs nearly the same inputs the pipeline already produces:

| Kimodo input | Produced by |
| --- | --- |
| Path (spline or waypoints) | `blocking.py`: start and end marks of `walk to`, `enter`, `exit`; v2 can route around props |
| Key poses at frames | `at`, `sit Chair`, `turn to Gus`: the pose and position the character must reach by that time |
| Duration | `schedule.py`: the action's start and end |
| Text prompt | verb + style phrase (§3.3), else a default built from the verb and the character's traits ("easily rattled" → "nervously") |

For a speaking character with no action cue, the line text and the parenthetical can go into a
prompt for a talking gesture ("gestures while saying: It's a fire hazard.").

#### Motion providers

The importer picks a **motion provider** for each action. The manifest sets a series default, and
the `actions` table can override it for one verb:

```jsonc
"motion": {
  "default": "catalog",                 // catalog | kimodo_offline | kimodo_sequencer
  "by_verb": { "walk": "kimodo_offline", "do": "kimodo_offline", "gesture": "kimodo_offline" },
  "kimodo": {
    "model": "Kimodo-SOMA-RP-v1",
    "retargeter": "/Game/Pipeline/Scripto/RTG_SOMA_to_MH",
    "cache": "/Game/Animations/Generated/Kimodo",
    "seed": 1
  }
}
```

1. **`catalog`**: the hand-made clips from §4.3. These are always the fallback.
2. **`kimodo_offline`**: works today and is the recommended starting point.
   - A small runner (`Content/Python/scripto/kimodo_runner.py`) reads the scheduled plan and runs
     Kimodo outside the editor as a separate process, one job per action.
   - The import step brings in each result, retargets it from Kimodo's skeleton to MetaHuman with
     the IK Retargeter, and uses it exactly like a catalog clip.
   - The runner doesn't import `unreal`, so it can run on a separate GPU machine.
   - Cost: the official repo needs about 17 GB of GPU memory, mostly for the text encoder. Running
     the text encoder on the CPU brings that under 3 GB.
3. **`kimodo_sequencer`**: once verified, this is the cleanest option.
   - The importer creates the 5.9 plugin's generation section on the character binding, filled in
     with the spline, key poses and text, and Sequencer generates the motion in place.
   - **Not verified:** Epic says 5.9 broadened Python coverage for Sequencer and animation, but I
     found no Python reference for this plugin. Until the spike confirms one, treat this option as
     unavailable.

#### Caching and determinism

Each generated clip is cached under a hash of everything that shaped it: provider, model version,
prompt, constraints with marks resolved to positions, duration, skeleton and seed. Re-importing
reuses cached clips, so takes the artist already liked don't change. Editing one cue regenerates
only that action. Two cues give an artist control:

- `[[Dana: walk to Fridge "stomping" take 3]]` changes the seed, giving a different take of the
  same action.
- `[[Dana: walk to Fridge !lock]]` freezes the current clip even if its inputs change.

The import report lists every generated clip with its prompt, seed and cache key.

#### Limits to plan around

- **It produces drafts.** NVIDIA's model card says motion doesn't always follow the text, and
  reviewers of the 5.9 integration call the output a starting point for hand refinement. That fits
  a rough-draft pipeline, as long as catalog clips stay available as a fallback.
- **Foot contact after retargeting** isn't covered by the release notes. The spike should check for
  sliding on a walk, and on a sit or stand.
- **Interaction between characters** (hand-offs, Dana tracking Gus as he walks in) isn't covered by
  anything I found. Assume one character at a time, with interaction faked through key poses.
- **Faces aren't included.** Kimodo generates body motion. Facial animation and lip-sync stay with
  the dialogue-audio work in §6.
- **The 5.9 plugin is experimental,** so its API can change between releases. Keep its calls in
  `compat.py`, like the other version-specific ones.

---

## 6. Build order

1. **Spike in UE (half a day).** Prove the four risky calls on the target version: component binding
   for a MetaHuman `Body`, camera-cut binding ids, marker frame units, and spawnable-from-instance
   cameras keeping their filmback and focus. These are the parts of the sketch most likely to be
   wrong.
2. **Plan export with no cue syntax.** Add `toUnrealPlan` and the menu item. Beats carry line ids,
   resolved character ids and word counts.
3. **Importer v1:** manifest `--init`, scheduling, default blocking, automatic shots, markers.
   **Every existing script becomes a watchable animatic** with no writer changes.
4. **Cue syntax in Scripto:** `cues.js`, warnings in the editor, PDF stripping, cue-aware word
   counts.
5. **Importer v2:** explicit camera cues and moves, `at/enter/exit/walk/turn/sit/stand/gesture`,
   SFX, parenthetical aliases.
6. **Generated motion (§5.6):** style phrases in `cues.js`, then the `kimodo_offline` provider with
   caching, starting with `walk` and `do`. Add a Kimodo check to the spike: a walk and a sit
   retargeted to MetaHuman, checked for foot sliding, and whether the 5.9 plugin can be driven from
   Python. Switch verbs to `kimodo_sequencer` only after that.
7. **Later:** per-line dialogue audio (table read or TTS) for real timing; MetaHuman facial and
   lip-sync from that audio; head look-at with Control Rig; checking cameras against walls; an
   optional pass where an LLM suggests cues from character traits as *suggestions the writer
   accepts*, emitting the same `[[ ]]` syntax so nothing downstream changes.

## 7. Open questions (defaults assumed above)

- **UE version.** 5.4–5.6 is assumed. This decides most of `compat.py`. Moving to 5.9 is only
  required for the `kimodo_sequencer` provider.
- **GPU for Kimodo.** Is there a machine with about 17 GB of GPU memory, or should the runner
  default to the CPU text encoder (slower, under 3 GB)?
- **Characters.** MetaHumans are assumed. Mannequin-based stand-ins work the same way with
  `anim_component` left empty.
- **One map per location, or one map with sublevels.** Either works, but the importer only builds
  scenes whose location map is open, and warns about the rest.
- **Frame rate.** 24 is assumed. It's per series in the manifest.

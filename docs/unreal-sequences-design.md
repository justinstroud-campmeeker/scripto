# Scripto → Unreal Engine 5: rough-draft Level Sequences

Status: proposal · December 2026 · based on `scripto` at commit `7bed4e7`

> **Update: a first rough version is built** (`src/js/unreal.js`, `src/js/views/unreal.js`,
> `unreal/`). It uses a simpler cue syntax than section 3 proposes:
> `[actor:x] is [anim:y]`, `[actor:camera][lookat][actor:x]` and `[actor:x][lookat][actor:y]`.
> The asset links live in a project-level `unreal` block edited in **Series › Unreal Engine**,
> not on each character and location. Dialogue gets placeholder audio. Movement, marks per
> line, shot sizes and camera moves are not built yet. See `unreal/README.md` for what works now.

The goal: a writer marks up a Scripto episode with a few camera and blocking cues, exports
it, and a UE Editor Python script turns it into a playable Level Sequence. The sequence is a
**rough draft**, like an animatic: characters in the right places, walking between marks,
playing plausible animations, with cameras cutting on dialogue. People in Unreal then
polish it by hand.

---

## 1. What Scripto has today

### Data model (`src/js/store.js`)

A project is one JSON document, saved as a `.scripto` file:

```
project
├── app: "scripto", version: 1
├── series      { title, logline, background, notes, timeline[{id, when, title, text}] }
├── characters  [{ id, name, actor, description, traits[], color }]
├── locations   [{ id, name, description, assets[{ id, name, note }] }]
└── episodes    [{ id, title, synopsis,
                   scenes[{ id, heading, locationId|null,
                            lines[ {id, type:"dialogue", characterId, text}
                                 | {id, type:"direction", text} ] }] }]
```

Points that matter for this design:

- **IDs are stable strings** (`uid()`): good keys for linking to UE assets and for
  re-importing the same scene again.
- **A stage direction is free text with no structure.** Dialogue has a speaker but no
  listener, timing or emotion. Parentheticals are only a convention: `splitParenthetical()`
  in `export.js` splits off a leading `(entering)` when exporting.
- **A scene has at most one location.** Location `assets` (props, set pieces, wardrobe)
  are named things with a note, for example "Microwave". They make good targets for
  blocking ("walk to Microwave").
- **`normalize()` keeps only the fields it lists.** It runs on every load, so any new
  field (for example a UE asset path) is **silently dropped on load and then on the next
  save** unless `normalize()` is taught about it. An older build, such as an iPad with a
  cached service worker, will strip new fields the same way. Any change to the model has to
  go through `normalize()` first.
- **Timing already exists in rough form.** `episodeStats()` assumes about 150 spoken words
  a minute. The importer should use the same rate so Scripto's runtime estimate and the
  sequence length agree.

### Save and export

- **Save:** the whole project as pretty JSON (`serialize()`). The desktop app writes it
  atomically through `main.js` (`writeAtomic`). The web app keeps it in browser storage and
  can share or import `.scripto` files.
- **Export:** per episode, as a PDF (`toPrintHtml` → `printToPDF`) or as Fountain
  (`toFountain`). Both print direction text exactly as typed. Fountain export adds `!` to
  force an action line when the text could be read as a heading or cue, including any line
  that starts with `[`.
- There is no plugin or extension point. New export formats are added to `export.js`, the
  File menu (`main.js`) and the ☰ menu (`platform-web.js`).

---

## 2. Architecture

```
 Scripto (JS)                                   Unreal Editor (Python)
┌──────────────────────────────┐              ┌───────────────────────────────────┐
│ .scripto project             │              │ scripto_ue importer                │
│  + unreal links on chars/locs│   episode    │  1. load + validate plan           │
│  + [[cues]] in lines         │  .ueplan.json│  2. resolve assets, marks, anims   │
│                              │ ───────────▶ │  3. build LS per scene + master    │
│ cues.js: parse, resolve,     │              │  4. write warnings report          │
│ time, auto-coverage          │              │                                    │
└──────────────────────────────┘              └───────────────────────────────────┘
         ▲ live highlighting / warnings                 ▲ anim catalog, MARK_ actors,
         │ in the editor                                │ camera presets (UE-side)
```

**Main decision: parse and time the script in Scripto, and build the sequence in Unreal.**

- The parser has to live in Scripto anyway, so the editor can highlight cues, autocomplete
  names and flag mistakes while the writer types. Running it a second time in Python would
  mean keeping two parsers in step.
- The handoff is a **fully resolved, timed plan**: every event has a start time in seconds,
  a duration, and IDs that point to things. The Python side then has no script-reading logic
  in it. It is a deterministic builder that can be unit-tested without opening Unreal.
- **Spatial data stays in Unreal.** Scripto never stores coordinates. Writers type names
  ("Fridge", "Door"), and the layout artist places named actors in the map. That keeps the
  script readable and the map the single source of truth for space.

---

## 3. Expanded stage-direction syntax

### Design rules

1. **Plain prose still works.** Lines without cues import with sensible defaults
   (see Auto-coverage below), so a script with no markup still produces a sequence.
2. **Cues sit inside the text in `[[double brackets]]`.** In Fountain, `[[...]]` is a
   *note*, so Fountain apps hide cues and the existing Fountain export needs no change.
   The PDF export strips them (with an option to print them as a shooting script).
3. **Few, readable words, typed with the same speed as the rest of Scripto.** Names
   resolve the way the line box already does (`matchSpeaker`: exact name, then a unique
   first name).
4. **Unknown cues are warnings, never errors.** A rough draft should always build.

### Grammar

```
cue        := "[[" body "]]"
body       := camera | place | timing | action
camera     := ("CAM" | "CUT") shot [subject] [move] [lens] [duration]   | "CAM auto"
shot       := wide | ws | medium | ms | close | cu | ecu | two | ots | insert | pov | @<CameraMark>
subject    := Name | Name ">" Name          (OTS: over A's shoulder, onto B)
move       := static | push | pull | pan to T | track | handheld
lens       := <n>mm
duration   := <n>s
place      := "PLACE" Name "at" Target { "," Name ("at" Target | "offstage") }
timing     := "BEAT" [duration] | "HOLD" duration
action     := Names ":" step { "then" step }
Names      := Name { "," Name }
step       := enter [from Mark] | exit [to Mark] | walk to T | run to T | turn to T
            | look at T | sit [at T] | stand | pick up Prop | put down Prop [on T]
            | give Prop to Name | idle <mood> | anim <catalogId> | <word>
Target     := Name | Prop | Mark
```

Notes:

- `<word>` as a step (`[[Gus: shrug]]`) is looked up in the animation catalog by ID, then
  by tag. Writers don't need to remember `anim`.
- `idle <mood>` changes the character's resting loop from then on (`idle nervous`).
- A **Target** resolves in this order: a character in the scene, a prop (one of the
  location's `assets`), then a mark. Marks are named spots that exist only in the UE map
  (see section 4), so Scripto accepts any name it can't resolve as a mark and leaves the
  check to the importer.
- Steps joined by `then` run one after the other. Separate cues in one line run at the same
  time.

### Timing

| Thing | Duration |
| --- | --- |
| Dialogue line | words ÷ 2.5 words a second (150 wpm), minimum 1 s, plus 0.25 s gap |
| Direction line, prose only | 1.5 s, plus 0.1 s a word, at most 4 s |
| Direction line with actions | the longer of the prose time and its longest action chain |
| `walk to` / `run to` | distance ÷ 1.4 m/s (walk) or 3.5 m/s (run). The plan stores a *nominal* 2 s, and the importer recomputes it from real mark positions and shifts later events (section 5) |
| `BEAT [n]` | adds n s (default 1 s) of silence |
| `HOLD n` | the line lasts at least n s |

**Cues inside dialogue** fire at their word position: in
`Who puts a burrito in [[Gus: enter from Door]] for forty-seven minutes?` Gus enters about
1.6 s into the line. A camera cue at the start of a dialogue line means "cut on this line".

**Parentheticals become actions.** A leading `(entering)`, `(sitting)`, `(to Gus)`,
`(sighs)` maps through a small editable table to `enter`, `sit`, `look at Gus`, and
`anim sigh`. So existing scripts gain blocking without any change.

### Auto-coverage (when a scene has no explicit `CAM`)

The scene starts in `CAM auto`. An explicit `CAM` holds until the next `CAM`. `CAM auto`
hands control back. In auto mode:

1. The scene opens on a **wide** of everyone present, for the first line or 2 s.
2. On each **dialogue** line, cut to the speaker unless the shot is already on them:
   **OTS** from the last person they spoke to when exactly two characters are present,
   otherwise a **medium**. Lines longer than about 12 words, or lines with
   `(emotional)` cues, get a **close-up**.
3. A **direction with movement** (enter, exit, walk) cuts back to the wide.
4. Avoid cuts shorter than 1.2 s: merge them into the previous shot.

This alone turns today's sample episode into a passable animatic.

### Worked example: the sample episode, marked up

```
ACTION  [[PLACE Dana at Microwave, Gus offstage]] DANA stares at the microwave.
        The display reads 47:00. [[CAM insert Microwave 2s]] [[Dana: idle suspicious]]
DANA    [[CAM medium Dana]] Who puts a burrito in for forty-seven minutes?
GUS     (entering) It's not a burrito. It's a commitment.
DANA    [[CAM ots Gus>Dana]] It's a fire hazard.
GUS     [[CAM close Gus push]] Everything worth doing is a fire hazard, Dana.
ACTION  The microwave dings. Nobody moves. [[CAM two Dana Gus]] [[HOLD 3s]]
```

`(entering)` becomes `Gus: enter from <the location's default entrance>` with no markup
needed. The importer reports a warning if the map has no `MARK_Entrance`.

---

## 4. Linking Scripto to Unreal assets

### In the Scripto file (small, optional)

Add an optional `unreal` object to characters and locations. It is edited in a collapsed
"Unreal" section on the Characters and Locations screens.

```jsonc
// character
"unreal": {
  "blueprint": "/Game/Characters/Dana/BP_Dana",   // spawnable class (MetaHuman BP is fine)
  "rig": "metahuman",                              // selects the animation set
  "heightCm": 168                                  // framing math, optional
}
// location
"unreal": {
  "map": "/Game/Scripto/Maps/L_BreakRoom",
  "entrance": "Door"                               // default for bare "enter"/"exit"
}
```

Required changes: extend `newCharacter`, `newLocation` and **`normalize()`** to keep
`unreal` (validated: strings only, paths must start with `/Game/` or a plugin mount). Bump
`version` to 2 so a future build can warn "this file is newer than this app" instead of
silently stripping fields.

Why keep these few fields in Scripto, and not in a sidecar file: the `.scripto` file is
what people already send around, and a character's casting (`actor`) already lives there.
The importer also accepts an optional `bindings.json` in the UE project, keyed by Scripto
ID, that **overrides** these values. That covers teams where writers shouldn't have to see
UE paths, and branches with different maps.

### In the UE project (naming conventions, not data entry)

| Scripto name | UE actor in the location's map |
| --- | --- |
| Mark "Door", "Window" | `TargetPoint` labelled `MARK_Door`, `MARK_Window` (its transform is the spot and the facing) |
| Prop "Microwave" (location asset) | any actor labelled `PROP_Microwave`, or with actor tag `scripto:Microwave` |
| Camera mark `@cam_door` | `CineCameraActor` labelled `CAM_cam_door`: a hand-placed camera to cut to |
| Seat for `sit at Couch` | the prop's socket or child `TargetPoint` named `SEAT`, else the prop's location |

Matching ignores case, spaces and punctuation, so "Mr. Pell's Desk" matches
`PROP_MrPellsDesk`. A **Validate** command (Python, runs in the open map) lists every name
the episode uses and whether it resolved. Writers can do layout in their own vocabulary.

### Animation catalog (UE-side, owned by the tech artist)

`/Game/Scripto/anim_catalog.json`, one entry per clip, per rig:

```json
{ "id": "sigh", "rig": "metahuman", "asset": "/Game/Animations/Catalog/AS_Sigh_01",
  "tags": ["sigh", "tired"], "loop": false, "blendIn": 0.2 }
```

Reserved IDs the importer needs for every rig: `idle`, `walk`, `run`, `sit_down`, `sit_idle`,
`stand_up`, `pickup`, `turn_l`, `turn_r`, `talk_idle`. Moods (`idle nervous`) resolve to
`idle_nervous` and fall back to `idle`. Scripto can import the list of IDs and tags (as a
file the writer opens) to offer autocomplete, but it never needs asset paths.

---

## 5. The handoff format: `.ueplan.json`

Created by **File › Export Episode for Unreal…** (and in the ☰ menu on the web). One file
per episode:

```jsonc
{
  "format": "scripto-ueplan", "version": 1, "fps": 24,
  "source": { "project": "The Break Room", "episodeId": "k3x9…", "episode": 1, "title": "The Microwave",
              "exportedAt": "2026-12-14T21:40:00Z" },
  "characters": [{ "id": "a1…", "name": "Dana", "unreal": { "blueprint": "/Game/Characters/Dana/BP_Dana", "rig": "metahuman" } }],
  "scenes": [{
    "id": "s1…", "index": 1, "title": "INT. BREAK ROOM – DAY",
    "location": { "id": "l1…", "name": "Break Room", "unreal": { "map": "/Game/Scripto/Maps/L_BreakRoom", "entrance": "Door" } },
    "duration": 18.4,
    "initial": [ { "char": "a1…", "at": { "mark": "Microwave", "kind": "prop" } },
                 { "char": "g7…", "offstage": true } ],
    "events": [
      { "t": 0.0, "dur": 2.0, "kind": "shot",   "shot": "insert", "subjects": [{ "prop": "Microwave" }], "auto": false },
      { "t": 0.0, "dur": 3.2, "kind": "line",   "lineId": "x1…", "type": "direction", "text": "DANA stares at the microwave…" },
      { "t": 0.0,             "kind": "action", "char": "a1…", "verb": "idle", "arg": "suspicious" },
      { "t": 3.2, "dur": 2.9, "kind": "line",   "lineId": "x2…", "type": "dialogue", "char": "a1…", "text": "Who puts a burrito…" },
      { "t": 6.4, "dur": 2.0, "kind": "action", "char": "g7…", "verb": "enter", "from": { "mark": "Door" }, "nominal": true }
    ],
    "warnings": [ { "lineId": "x5…", "msg": "\"Coffee maker\" is not a character or prop; treated as a mark" } ]
  }]
}
```

- Times are in **seconds**. The importer converts them to frames at `fps`.
- Each event keeps its `lineId`, so warnings from Unreal can point back to a line in Scripto.
- Events marked `nominal: true` (walks) get their real duration in Unreal. Everything after
  them in the scene that starts later is shifted by the difference. That keeps the timing
  model honest without Scripto knowing where anything is.
- `text` is included so the importer can add marked frames (dialogue in the Sequencer
  timeline) and, later, generate scratch TTS audio.

---

## 6. The UE Editor Python importer

### Package layout

```
Content/Python/scripto_ue/          (auto-added to sys.path by the Python plugin)
  __init__.py        menu registration (ToolMenus: "Scripto › Import Episode…", "Validate")
  plan.py            load + schema-validate .ueplan.json (pure Python, unit-tested outside UE)
  catalog.py         anim catalog lookup with tag and mood fallbacks (pure Python)
  timing.py          frame conversion, nominal-duration reflow (pure Python)
  framing.py         camera placement maths for shot types (pure Python, uses plain vectors)
  resolve.py         marks/props/cameras in the open map → transforms (unreal)
  build.py           LevelSequence construction (unreal)
  report.py          warnings → Output Log + Saved/Scripto/<episode>_report.txt
```

The four pure-Python modules hold most of the logic and can be tested with `pytest` on any
machine. Only `resolve.py` and `build.py` need the editor.

### Build steps, per scene

1. **Open the location's map**
   (`unreal.get_editor_subsystem(unreal.LevelEditorSubsystem).load_level(map)`). Collect
   `MARK_*`, `PROP_*` and `CAM_*` actors by label (`EditorActorSubsystem.get_all_level_actors()`).
2. **Create or replace `LS_<Series>_E01_S01`** under
   `/Game/Scripto/Generated/<Series>/E01/` with
   `AssetTools.create_asset(…, unreal.LevelSequence, unreal.LevelSequenceFactoryNew())`.
   Set the display rate (`fps`) and the playback range.
3. **Characters as spawnables**: `seq.add_spawnable_from_class(bp_class)`. Spawnables keep
   the map clean, and the same map can serve many scenes. Characters who start offstage get
   a spawn track that is off until their `enter`.
4. **Blocking → transform track** (`MovieScene3DTransformTrack`). Key the starting mark,
   then each `walk`/`enter`/`exit`: a straight line between marks at walking speed, a yaw key
   to face the direction of travel, and a yaw key at the end to face the mark's forward or
   the `look at` target. Rough-draft collisions (walking through a table) are allowed in v1.
   v2 could ask the navmesh for a path (`NavigationSystemV1.find_path_to_location_synchronously`)
   and key its points.
5. **Animation → skeletal animation track** (`MovieSceneSkeletalAnimationTrack` on the
   character binding). Lay a base layer of `idle_<mood>` loops, cut in `walk` loops during
   moves, and put one-shot clips (`sigh`, `pickup`) on a second row with blend-in and
   blend-out. A missing clip uses `idle` and adds a warning.
   MetaHuman faces are **out of scope for v1**: body only. A later step can add ARKit or
   Audio-to-Face curves to the face Control Rig track.
6. **Cameras**: one spawnable `CineCameraActor` per shot. The focal length and a manual
   focus distance are set on the spawnable's object template, and the move is keyed on its
   transform track. `framing.py` places it:
   - Subject point = character location + `heightCm` × 0.93 (eyes), or the prop's bounds
     centre.
   - Frame height: ECU 0.25 m · CU 0.45 m · MS 1.1 m · WS = group bounds + 30 %.
     Distance = frame height ÷ (2 · tan(vFOV/2)), with default lenses of 50 mm for CU,
     35 mm for MS and 24 mm for WS.
   - **180° rule**: for each scene, the line of action runs between the two characters with
     the most lines together. All auto cameras stay on one side of it (the side the opening
     wide picks). OTS goes behind A's far shoulder, offset 0.35 m, aimed at B's eyes.
   - `@CameraMark` shots use the placed `CAM_*` actor's transform and lens as they are.
   - `push`/`pull` = 15 % dolly over the shot. `pan to T` = yaw from the subject to T.
7. **Camera cut track** (`seq.add_track(unreal.MovieSceneCameraCutTrack)`). Add one section
   for each shot, bound with `section.set_camera_binding_id(seq.get_portable_binding_id(seq, cam_binding))`.
8. **Dialogue markers**: one marked frame per line (`seq.add_marked_frame`, label
   `DANA: Who puts a burrito…`) so editors can scrub the script in the timeline. If
   `Content/Scripto/Audio/<lineId>.wav` exists (temp recordings or TTS), add it on an audio
   track at that time.
9. **Episode master**: `LS_<Series>_E01` with a `MovieSceneCinematicShotTrack` holding each
   scene sequence in order. Scenes in different maps can't share a master in one play
   session. v1 marks such a master "preview per scene", and v2 moves the locations into
   sublevels of one episode map, with a Level Visibility track.

Wrap the whole build in `unreal.ScopedSlowTask`, and save the assets at the end
(`EditorAssetLibrary.save_directory`).

### Re-import and hand edits

Generated sequences are **disposable**. They live under `Generated/`, and re-importing
replaces them. To polish a scene, **Promote** it (a menu command that duplicates it to
`/Game/Cinematics/…`). The importer never writes outside `Generated/`, so hand work is never
overwritten. Each generated asset stores `scripto.episodeId`, `scripto.sceneId` and the
plan's `exportedAt` as asset metadata (`EditorAssetLibrary.set_metadata_tag`), so a later
version can show "script changed since this scene was promoted".

> API note: the calls named here are the UE 5.4–5.6 Python names. `add_master_track` was
> replaced by `add_track` in 5.2. Check binding-ID helpers and marked-frame signatures
> against the target engine version when you build.

---

## 7. Changes inside Scripto

| Area | Change |
| --- | --- |
| `store.js` | `unreal` fields on characters and locations; `normalize()` keeps them; `version: 2` |
| new `src/js/cues.js` | tokenizer + parser for `[[…]]`, name resolution, parenthetical table, timing, auto-coverage, `toUePlan(ep)`. Pure functions, with tests (`node --test`) |
| `views/script.js` | highlight cues in lines; colour unknown names; `[[` autocompletes verbs, characters, props and catalog IDs; small warning badge per line |
| `views/characters.js`, `locations.js` | collapsed "Unreal" section; locations get an "Entrance" field |
| `export.js` | PDF strips `[[…]]` (option: "Include camera and blocking notes"); Fountain unchanged; new `exportUePlan(ep)` |
| `main.js`, `platform-web.js` | "Export Episode for Unreal…" menu items (reuse `export:text` with `extension: 'ueplan.json'`) |
| `episodeStats()` | use the same timing model as `cues.js`, so the runtime in Scripto equals the sequence length |

---

## 8. Phases

1. **Plain-script import (no new syntax).** `toUePlan` with auto-coverage and parenthetical
   mapping only. The importer handles spawnables, idle loops, marks, cameras and cuts.
   Proves the loop on the sample episode and shows how far defaults get.
2. **Cue syntax + editor support.** Parser, highlighting, autocomplete, PDF stripping, the
   Validate command in Unreal.
3. **Better motion.** Navmesh paths, `sit`/`pickup` with props, look-at with a head aim
   (Control Rig), nominal-duration reflow.
4. **Sound and faces.** Scratch TTS per line, audio tracks, lip-sync curves on MetaHumans,
   one map per episode with sublevels and a playable episode master.
5. **Generated motion (section 10).** Kimodo clips for animation names that have no clip, run
   outside the editor first. The 5.9 Sequencer plugin comes once its Python API is confirmed.

---

## 9. Open questions

- **One map per location, or one map per episode with sublevels?** This decides whether
  the master sequence plays end to end in v1.
- **Who owns the animation catalog,** and does it differ per character (Mr. Pell's walk)
  or only per rig? The schema above allows per-rig sets. Per-character sets would add a
  `characters` filter.
- **Mark syntax on the writer side:** is "any unknown name is a mark" too loose? The
  alternative is to declare marks on the Location screen, which gives autocomplete and
  typo detection but means more typing.
- **Should cues be visible to non-technical collaborators?** If the iPad writers never want
  to see them, the editor needs a "hide cues" toggle as well as the PDF option.

---

## 10. Generated motion with NVIDIA Kimodo (UE 5.9)

Status: proposal, not built. This section is written against the export that is built
(`src/js/unreal.js`, `unreal/`), not the larger design in sections 3–7.

**Kimodo** is NVIDIA's open text-to-motion model (`nv-tlabs/kimodo`, NVIDIA Open Model
License). From a text prompt, it generates skeletal body motion, optionally constrained by:

- a duration;
- a path;
- key poses at given frames.

UE 5.9 ships an **experimental** plugin that runs it inside Sequencer. Epic's release notes call
it GaiA, and a 5.9 Preview 2 post called it AnimGenOffline. How those names relate isn't
confirmed.

### Why it fits the built export

The writer's vocabulary already works as a prompt. Animation names are descriptive
(`sitting_at_bar_talking_to_left`), and `humanizeCues()` already turns them into words for PDF
and Fountain. Today a name with no clip in the Animations table plays nothing and produces a
warning. With Kimodo it can become a generated clip, so a writer can cue a moment before anyone
has found or captured an animation for it.

### Scripto side: generated rows in the Animations table

The **Animations** table in **Series › Unreal Engine** gets a second kind of row. Today a row
maps a name to an **asset**. A generated row maps it to a **prompt** instead:

```jsonc
// unreal.animations[]
{ "id": "…", "name": "slams_fridge_door", "asset": "" ,
  "generate": { "prompt": "slams the fridge door shut, annoyed", "seconds": 2.5, "take": 1 } }
```

- `prompt` defaults to the humanized name ("slams fridge door"), so most rows need only a length.
- `take` changes the random seed, giving a different take of the same motion.
- A row with both an asset and `generate` uses the asset. Clearing the asset falls back to the
  prompt.
- A project option, **Generate unmapped animations**, treats every name used in the script with
  no row as a generated row with default values. The mapping page's existing list of unmapped
  names shows these as "generated".
- `normalizeUnreal()` must keep `generate` (strings and finite numbers only, `seconds` within
  0.5–20).

The plan's anim entries gain a `generate` object and a `cacheKey` next to `name` and
`posture`, and `PLAN_VERSION` goes to 3. `posture` still comes from the name, as now. It also
goes into the prompt's constraints: the clip must start and end in that posture, so the
crossfade into and out of the character's sitting or standing idle stays clean.

### Unreal side: three motion sources

1. **Asset**: today's behaviour, and the fallback for everything below.
2. **Kimodo outside the editor**: works today, and is where to start.
   - A runner, `unreal/kimodo_runner.py`, reads a plan and generates one clip for each
     `cacheKey` it hasn't generated before. It doesn't import `unreal`, so it can run on another
     machine with a big GPU.
   - On the next import, `build.py` brings each new clip in as an animation on Kimodo's
     skeleton. It retargets that to the character's skeleton with an IK Retargeter set in the
     mapping, using the batch retarget API, and plays the result like any mapped clip.
   - A clip that hasn't been generated yet is a warning ("run the Kimodo runner"), and the
     character holds their idle, as with any missing animation now.
3. **The UE 5.9 Sequencer plugin**: cleanest, but not verified.
   - Instead of importing a clip, `build.py` would add the plugin's generation section to the
     character's binding, filled in with the prompt, the length and the start pose (the
     character's mark), and let Sequencer generate the motion.
   - Epic says 5.9 broadened Python coverage for Sequencer and animation, but no Python reference
     for this plugin turned up. Treat this source as unavailable until a spike shows it can be
     scripted.

This is one deliberate exception to the README's rule that the importer creates no assets
other than sequences and placeholder audio. Generated clips go under
`<contentPath>/<Series>/Kimodo/`, outside the episode folders. Unlike sequences, re-importing
**keeps** them.

### Caching and takes

`cacheKey` is a hash of everything that shapes a clip:

- prompt, seconds, posture and take;
- model version;
- target skeleton.

Re-importing reuses cached clips, so a take someone liked doesn't change under them. Editing one
row regenerates only that row. The import report lists every generated clip with its prompt,
take and cache key.

### Hardware

The official repo needs about 17 GB of GPU memory, mostly for the text encoder. Running the
text encoder on the CPU brings that under 3 GB, at the cost of speed. Community ports such as
`kimodo.cpp` claim less. The runner should default to the official repo with a flag for the CPU
encoder.

### Later, once characters move

Section 3's `walk to`, `enter` and `exit` would give Kimodo its strongest constraint: a path
from the start mark to the end mark, with a key pose at the end. That would replace walk loops
sliding along a straight line. Until characters move, generated clips are in place, like every
clip now.

### Limits to plan around

- **It produces drafts.** NVIDIA's model card says motion doesn't always follow the prompt, and
  reviews of the 5.9 integration call the output a starting point for hand work. That fits a
  rough-draft export, as long as mapped assets stay the fallback.
- **Foot contact after retargeting** isn't covered in the release notes. The spike should check
  for sliding on a sit, a stand and a gesture.
- **Interaction between characters** (hand-offs, reacting to each other) isn't covered by
  anything found so far. Assume one character at a time.
- **Faces aren't included.** Kimodo generates body motion only, like the current export.
- **The 5.9 plugin is experimental,** so its API can change between releases. Keep its calls in
  one place, as with the other version-specific calls.

### Spike (about a day)

1. Run the official Kimodo repo on three prompts from the sample script (a sit, a gesture, a
   reaction) and confirm what format and skeleton it writes.
2. Retarget the results to a MetaHuman and check foot contact and the crossfade into the idles.
3. In UE 5.9, check whether the generation plugin can be created and filled in from Python.

### Open questions

- **GPU:** is there a machine with about 17 GB of GPU memory, or should the runner default to
  the CPU text encoder?
- **UE version:** the export targets 5.2–5.6. Moving to 5.9 is only needed for the Sequencer
  plugin source.
- **Generate unmapped animations by default?** On by default makes every cue produce motion;
  off keeps generation a deliberate choice per row.

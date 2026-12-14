# Scripto → Unreal Engine importer

Builds rough-draft Level Sequences from a Scripto episode: characters spawned at their
marks and playing their animations, cameras cutting between them, placeholder dialogue
audio timed to the script, and the script itself as markers on the timeline.

It's a first rough version: it aims to work, not to look good. See
`docs/unreal-sequences-design.md` for where it could go next.

## 1. In Scripto

**Write cues in stage directions** (type `direction:` in the line box, or press Alt+0):

```
direction: [actor:michael] is [anim:sitting_at_bar_talking_to_left]
direction: [actor:joe] is [anim:sitting_at_bar_facing_right]
direction: [actor:camera][lookat][actor:michael]
michael: Hey joe, what's up?
direction: [actor:camera][lookat][actor:joe]
joe: Not much mike
```

| Cue | Does |
| --- | --- |
| `[actor:x] … [anim:y]` | Character x plays animation y once, from here, then goes back to their idle |
| `[actor:x] … [anim:y,z]` | Character x plays y, then z, once each, crossfading from one to the next |
| `[actor:camera][lookat][actor:x]` | Cut to a camera on x (a character or another mapped actor). Holds until the next camera cue |
| `[actor:x][lookat][actor:y]` | Character x turns to face y |
| `[audio:name]` in a line of dialogue | Use that Sound asset (its name, or a path) instead of a placeholder. The line lasts as long as the sound, and everything after it moves to fit |

- Names match a character's name or first name, ignoring case. Write spaces as `_`
  (`[actor:mr_pell]`).
- Words between cues ("is") are ignored. Directions with cues take no time.
  A direction without cues is a 2-second beat.
- Dialogue lasts its word count at 150 words a minute (at least 1 second), plus a
  quarter-second gap.
- A scene with **no** camera cues cuts to whoever is speaking. Before the first cut, the
  camera is a wide of everyone.
- In PDF and Fountain exports, cues print as words ("MICHAEL is sitting at bar talking to left").

**Map the assets** in **Series › Unreal Engine**:

- **Characters:** the Blueprint (MetaHumans work) or Skeletal Mesh to spawn, and the
  label of the actor in the level where they start (default `MARK_<Name>`). Use a Target
  Point and rotate it to set which way the character faces.
  Each character also has a **sitting idle** and a **standing idle**: an animation name from
  the list, or a path.
- **Locations:** the level each location's scenes are built in.
- **Animations:** what each `[anim:name]` plays. Names used in the script but not mapped
  yet are listed there; click one to add it.
- **Other actors:** non-characters that can be looked at, by their actor label in the level.

Paste paths in any form Unreal gives you (`/Game/A/B`, `/Game/A/B.B`, or right-click ›
Copy Reference).

Then **File › Export Episode for Unreal…** (☰ menu on the web) writes
`<Series> - E01 - <Title>.ueplan.json`. Anything that didn't resolve is listed in the toast,
in the developer console and in the file's `warnings`, and becomes a warning in Unreal too.
Nothing stops the export.

## 2. In Unreal (UE 5.2 or later)

This assumes the Unreal project already exists and already contains the characters,
animations and levels you mapped in Scripto. The importer never imports or creates any of
them. The only assets it creates are the Level Sequences and the placeholder audio. An asset
it can't find is a mistake in the mapping: it's reported as a warning, and stands in as a
grey cylinder (characters) or is left out (animations) so the rest of the sequence still builds.

1. Enable the **Python Editor Script Plugin** (Edit › Plugins), and restart.
2. Copy this folder's contents (`import_scripto.py`, `init_unreal.py`, `scripto_ue/`) into
   `<YourProject>/Content/Python/`. Restart the editor. A **Scripto** menu appears in the
   main menu bar.
3. Put the `.ueplan.json` in `<YourProject>/Scripto/` and choose **Scripto › Import Newest
   Plan**. Or, in the Output Log (Cmd box):

   ```
   py "C:/path/to/import_scripto.py" "C:/path/to/Bar Talk - E01 - Pilot.ueplan.json"
   ```

It creates, under the folder set in Scripto (default `/Game/Scripto`):

```
/Game/Scripto/Bar_Talk/E01/LS_E01_S01      one sequence per scene
/Game/Scripto/Bar_Talk/E01/LS_E01_Pilot    the episode: a Shots track of the scenes, opened when done
/Game/Scripto/Bar_Talk/E01/Audio/VO_S01_001_Michael …   placeholder audio, one per line
```

Warnings go to the Output Log (filter on `Scripto`) and to `<plan>.report.txt` next to the plan.

**Re-importing replaces everything in that folder.** To keep hand edits, duplicate a
sequence to another folder first.

### What you get

- **Characters** are spawnables, placed at their mark with its yaw. An unmapped or missing
  asset becomes a grey cylinder placeholder, so the blocking still reads.
- **Animations** are sections on a Skeletal Animation track. A cued `[anim:…]` plays once,
  from its cue, as long as the animation is (the importer reads each one's length). With
  several (`[anim:a,b]`) they play one after the other. Then the character loops their idle
  until their next cue. Speaking doesn't animate anyone: a character who needs to move, while
  talking or listening, needs an `[anim:…]` cue in a stage direction.
  - The idle is the sitting one if the latest animation whose name says so says sitting
    (`sit`, `sitting`, `seated`, `sit_down`), the standing one otherwise. Before their first
    cue, the first posture any of their animations names counts, so someone who starts the
    scene `sitting_at_bar` idles sitting from frame 0.
  - With no idle set for that posture, they hold the last frame of their last animation.
  - Crossfades are 0.25 s (or half the shorter animation, if that's less): each animation in
    a chain starts 0.25 s before the previous one ends, the idle fades in over the end of the
    last one, and a new cue fades in over whatever was playing. Feet may slide during a
    crossfade; fix those by hand.
- **Cameras**: one Cine Camera per subject, at a fixed distance (35 mm, about 2.3 m away)
  from the side of the other characters. All cameras stay on one side of the line between
  the first two characters (the 180-degree rule). The wide uses 24 mm. Depth of field is off.
- **Dialogue audio** on a `VO <Name>` audio track: the line's `[audio:…]` sound if it has one,
  otherwise a placeholder, a quiet murmur exactly as long as the estimated line, with a
  different pitch per character. An `[audio:…]` name is looked up among the Sound assets under
  `/Game`. If it isn't found, the line gets a placeholder and a warning.
- **A Sequencer folder per character** holds their actor and their VO track.
- **Script markers**: each line is a marked frame on the timeline.

### Known limits

- Characters don't move. `[lookat]` only turns the whole actor.
- Camera framing assumes eyes at 150 cm. Seated or very tall characters may need a nudge.
- If a Blueprint's mesh uses an Animation Blueprint, Sequencer animation plays only if
  that Anim Blueprint has a `DefaultSlot` slot node. Skeletal Mesh assets are set to play
  animations directly. MetaHumans animate their body; faces are not driven.
- Scenes in different levels can't play back to back in the episode sequence. Open each
  scene's sequence with its level.
- The calls were written for UE 5.2–5.6 and tested only against a stand-in for the
  `unreal` module, not in a real editor yet. If a call fails on your version, the Output
  Log says which one.

## Tests

```
python3 -m unittest discover -s unreal/tests      # importer logic, with a fake `unreal`
npm test                                          # Scripto's cue parser and plan builder
```

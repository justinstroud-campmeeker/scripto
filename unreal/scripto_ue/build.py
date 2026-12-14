"""Build Level Sequences from a Scripto plan. Runs inside the Unreal Editor (Python Editor Script Plugin).

One Level Sequence per scene, plus an episode sequence that plays the scenes in order:

  <contentPath>/<Series>/E01/LS_E01_S01      scene 1
  <contentPath>/<Series>/E01/LS_E01_<Title>  the episode, a Shots track of the scenes
  <contentPath>/<Series>/E01/Audio/VO_…      placeholder dialogue audio

Everything in that folder is regenerated on each import: duplicate a sequence somewhere
else before polishing it by hand.
"""

import os

import unreal

from . import placeholder_audio, plan as planlib, staging

PLACEHOLDER_MESH = "/Engine/BasicShapes/Cylinder"
PLACEHOLDER_HEIGHT = 180.0


class Report:
    def __init__(self):
        self.lines = []

    def warn(self, msg):
        self.lines.append(msg)
        unreal.log_warning(f"[Scripto] {msg}")

    def info(self, msg):
        unreal.log(f"[Scripto] {msg}")


# ------------------------------------------------------------------ helpers --


def _subsystem(cls):
    return unreal.get_editor_subsystem(cls)


def _asset_tools():
    return unreal.AssetToolsHelpers.get_asset_tools()


def _package_path(object_path):
    """/Game/A/B.B -> /Game/A/B"""
    return object_path.split(".")[0]


def _new_sequence(folder, name, fps, frames):
    path = f"{folder}/{name}"
    if unreal.EditorAssetLibrary.does_asset_exist(path):
        unreal.EditorAssetLibrary.delete_asset(path)
    seq = _asset_tools().create_asset(name, folder, unreal.LevelSequence, unreal.LevelSequenceFactoryNew())
    if seq is None:
        raise RuntimeError(f"Couldn't create {path}")
    seq.set_display_rate(unreal.FrameRate(fps, 1))
    seq.set_playback_start(0)
    seq.set_playback_end(max(1, frames))
    return seq


def _add_root_track(seq, cls):
    """A track not bound to any object. add_master_track was renamed add_track in UE 5.2."""
    fn = getattr(seq, "add_track", None) or getattr(seq, "add_master_track")
    return fn(cls)


def _binding_id(seq, binding):
    """The camera-cut binding ID; the helper's name changed across UE 5 versions."""
    for name in ("get_portable_binding_id", "get_binding_id"):
        fn = getattr(seq, name, None)
        if fn is None:
            continue
        try:
            return fn(seq, binding) if name == "get_portable_binding_id" else fn(binding)
        except TypeError:
            continue
    raise RuntimeError("This Unreal version has no binding ID helper on LevelSequence")


def _spawn_always(binding, frames):
    """Make sure a spawnable exists for the whole sequence."""
    tracks = binding.find_tracks_by_type(unreal.MovieSceneSpawnTrack)
    track = tracks[0] if tracks else binding.add_track(unreal.MovieSceneSpawnTrack)
    sections = track.get_sections()
    section = sections[0] if sections else track.add_section()
    section.set_range(0, max(1, frames))
    for ch in section.get_all_channels():
        ch.set_default(True)


def _transform_section(binding, frames):
    track = binding.add_track(unreal.MovieScene3DTransformTrack)
    section = track.add_section()
    section.set_range(0, max(1, frames))
    return section, section.get_all_channels()  # x y z, roll pitch yaw, sx sy sz


def _set_static_transform(binding, frames, loc, pitch_yaw=(0.0, 0.0), scale3=None):
    _, ch = _transform_section(binding, frames)
    pitch, yaw = pitch_yaw
    for c, v in zip(ch[0:3], loc):
        c.set_default(float(v))
    ch[3].set_default(0.0)
    ch[4].set_default(float(pitch))
    ch[5].set_default(float(yaw))
    if scale3:
        for c, v in zip(ch[6:9], scale3):
            c.set_default(float(v))


def _level_actors():
    """Actors in the open level, by label key."""
    found = {}
    for actor in _subsystem(unreal.EditorActorSubsystem).get_all_level_actors():
        found.setdefault(planlib.label_key(actor.get_actor_label()), actor)
    return found


def _open_level(map_path, report):
    if not map_path:
        return
    pkg = _package_path(planlib.clean_asset_path(map_path))
    world = _subsystem(unreal.UnrealEditorSubsystem).get_editor_world()
    current = _package_path(world.get_path_name()) if world else ""
    if current == pkg:
        return
    if not unreal.EditorAssetLibrary.does_asset_exist(pkg):
        report.warn(f"Level {pkg} doesn't exist; building in the open level")
        return
    if not _subsystem(unreal.LevelEditorSubsystem).load_level(pkg):
        report.warn(f"Couldn't open level {pkg}; building in the open level")


# --------------------------------------------------------------- characters --


def _add_character(seq, char, report):
    """A spawnable for the character's asset, or a placeholder cylinder. Returns (binding, is_placeholder)."""
    path = planlib.clean_asset_path(char.get("asset"))
    asset = unreal.load_asset(path) if path else None
    if path and asset is None:
        report.warn(f"{char['name']}: asset {path} not found; using a placeholder")
    binding = None
    if isinstance(asset, unreal.Blueprint):
        cls = unreal.EditorAssetLibrary.load_blueprint_class(_package_path(path))
        binding = seq.add_spawnable_from_class(cls)
    elif isinstance(asset, unreal.SkeletalMesh):
        binding = seq.add_spawnable_from_class(unreal.SkeletalMeshActor)
        comp = binding.get_object_template().get_editor_property("skeletal_mesh_component")
        if hasattr(comp, "set_skeletal_mesh_asset"):
            comp.set_skeletal_mesh_asset(asset)
        else:
            comp.set_skeletal_mesh(asset)
        # Without an Anim Blueprint, Sequencer animation needs the single-node mode.
        comp.set_editor_property("animation_mode", unreal.AnimationMode.ANIMATION_SINGLE_NODE)
    elif asset is not None:
        report.warn(f"{char['name']}: {path} is a {asset.get_class().get_name()}, not a Blueprint or Skeletal Mesh; using a placeholder")
    if binding is None:
        binding = seq.add_spawnable_from_class(unreal.StaticMeshActor)
        comp = binding.get_object_template().get_editor_property("static_mesh_component")
        comp.set_mobility(unreal.ComponentMobility.MOVABLE)
        comp.set_static_mesh(unreal.load_asset(PLACEHOLDER_MESH))
        binding.set_display_name(f"{char['name']} (placeholder)")
        return binding, True
    binding.set_display_name(char["name"])
    return binding, False


def _character_spots(scene, chars_by_id, actors, report):
    """Start position and yaw for each character in the scene, from their marks."""
    ids = [c for c in scene.get("characters", []) if c in chars_by_id]
    spots, missing = {}, []
    for cid in ids:
        mark = actors.get(planlib.label_key(chars_by_id[cid]["mark"]))
        if mark is None:
            missing.append(cid)
            continue
        loc = mark.get_actor_location()
        spots[cid] = ((loc.x, loc.y, loc.z), mark.get_actor_rotation().yaw)
    if missing:
        names = ", ".join(f"{chars_by_id[c]['name']} ({chars_by_id[c]['mark']})" for c in missing)
        report.warn(f"Scene {scene['index']}: no mark in the level for {names}; standing them in a row at the origin")
        for cid, spot in zip(missing, staging.fallback_spots(len(missing))):
            spots[cid] = spot
    return staging.Stage([(cid, spots[cid]) for cid in ids])


def _character_tracks(seq, binding, char, scene, stage, fps, frames, placeholder, anim_spans, lengths, report):
    cid = char["id"]
    loc, yaw = stage.spots[cid]
    section, ch = _transform_section(binding, frames)
    lift = PLACEHOLDER_HEIGHT / 2.0 if placeholder else 0.0  # the cylinder's pivot is its middle
    for c, v in zip(ch[0:3], (loc[0], loc[1], loc[2] + lift)):
        c.set_default(float(v))
    if placeholder:
        for c, v in zip(ch[6:9], (0.5, 0.5, PLACEHOLDER_HEIGHT / 100.0)):
            c.set_default(v)
    yaw_ch = ch[5]
    yaw_ch.set_default(float(yaw))
    faces = [e for e in scene["events"] if e.get("kind") == "face" and e.get("actor") == cid]
    if faces:
        constant = unreal.MovieSceneKeyInterpolation.CONSTANT
        yaw_ch.add_key(unreal.FrameNumber(0), float(yaw), interpolation=constant)
        for e in faces:
            point = _target_point(e["target"], stage)
            if point is None:
                report.warn(f"Scene {scene['index']}: can't find what {char['name']} looks at")
                continue
            new_yaw = staging.yaw_towards(loc, point)
            yaw_ch.add_key(unreal.FrameNumber(planlib.to_frame(e["t"], fps)), float(new_yaw), interpolation=constant)

    spans = anim_spans.get(cid, [])
    if not spans:
        return
    if placeholder:
        report.warn(f"Scene {scene['index']}: {char['name']} is a placeholder and can't play animations; map an asset in Scripto")
        return
    track = binding.add_track(unreal.MovieSceneSkeletalAnimationTrack)
    for i, span in enumerate(spans):
        anim = unreal.load_asset(span.asset)
        if anim is None:
            report.warn(f"Scene {scene['index']}: animation {span.name} ({span.asset}) not found")
            continue
        sec = track.add_section()
        sec.set_range(span.start, span.end)
        # A "once" section is as long as its animation, so it plays once; a "loop" one is
        # longer, and Sequencer loops it.
        params = sec.get_editor_property("params")
        params.set_editor_property("animation", anim)
        if span.mode == "hold":
            # Skip to the last frame: the section then loops that one frame, holding the pose.
            seconds = lengths.get(span.asset, planlib.DEFAULT_ANIM_SECONDS)
            _try(report, f"hold the last pose of {span.name}", lambda: params.set_editor_property(
                "start_frame_offset", unreal.FrameNumber(_ticks(seq, max(0.0, seconds - 1.0 / fps)))))
        sec.set_editor_property("params", params)
        _set_crossfade(seq, sec, span, fps, report)
        set_row = getattr(sec, "set_row_index", None)
        if set_row and (span.ease_in or span.ease_out):
            set_row(i % 2)  # overlapping sections on alternate rows, so both show


def _try(report, what, fn):
    """Run an optional Unreal call; a failure is a warning, never a failed import."""
    try:
        fn()
        return True
    except Exception as err:
        report.warn(f"Couldn't {what}: {err}")
        return False


def _ticks(seq, seconds):
    """Seconds in the sequence's tick resolution, which easing and clip offsets are measured in."""
    tick = seq.get_tick_resolution()
    return int(round(seconds * tick.numerator / tick.denominator))


def _set_crossfade(seq, sec, span, fps, report):
    """Ease the section in and out over the frames it overlaps its neighbours: a crossfade."""
    if not (span.ease_in or span.ease_out):
        return

    def apply():
        easing = sec.get_editor_property("easing")
        if span.ease_in:
            easing.set_editor_property("manual_ease_in", True)
            easing.set_editor_property("manual_ease_in_duration", _ticks(seq, span.ease_in / fps))
        if span.ease_out:
            easing.set_editor_property("manual_ease_out", True)
            easing.set_editor_property("manual_ease_out_duration", _ticks(seq, span.ease_out / fps))
        sec.set_editor_property("easing", easing)

    _try(report, f"crossfade {span.name}", apply)


def _anim_seconds(anim):
    """An animation's length in seconds, or None if Unreal can't say."""
    for get in (
        lambda: anim.get_play_length(),
        lambda: unreal.AnimationLibrary.get_sequence_length(anim),
        lambda: anim.get_editor_property("sequence_length"),
    ):
        try:
            seconds = float(get())
        except Exception:
            continue
        if seconds > 0:
            return seconds
    return None


def _anim_lengths(scenes, report):
    """{asset_path: seconds} for every animation a cue plays. Idles loop, so their length doesn't matter."""
    lengths = {}
    for path in sorted(set().union(*(planlib.cued_assets(s) for s in scenes)) if scenes else ()):
        anim = unreal.load_asset(path)
        if anim is None:
            continue  # reported where it's used
        seconds = _anim_seconds(anim)
        if seconds is None:
            report.warn(f"Can't tell how long animation {path} is; timing it as {planlib.DEFAULT_ANIM_SECONDS:g} s")
        else:
            lengths[path] = seconds
    return lengths


# ------------------------------------------------------------------ cameras --

_level_cache = {}


def _target_point(target, stage):
    kind = target.get("type")
    if kind == "character":
        return stage.head(target["id"]) if target["id"] in stage.spots else None
    if kind == "level":
        actor = _level_cache.get(planlib.label_key(target["label"]))
        if actor is None:
            return None
        origin, extent = actor.get_actor_bounds(False)
        return (origin.x, origin.y, origin.z + extent.z * 0.5)
    return None


def _camera_tracks(seq, scene, stage, fps, frames, report):
    cut_track = _add_root_track(seq, unreal.MovieSceneCameraCutTrack)
    cameras = {}
    for start, stop, target in planlib.shots(scene, fps):
        key = planlib.target_key(target)
        if key not in cameras:
            if key == "wide":
                loc, rot, focal = stage.wide()
                name = "Cam Wide"
            else:
                point = _target_point(target, stage)
                if point is None:
                    what = target.get("label") or target.get("id")
                    report.warn(f"Scene {scene['index']}: camera target {what} isn't in the scene or the level; using the wide")
                    key = "wide"
                    loc, rot, focal = stage.wide()
                    name = "Cam Wide"
                else:
                    exclude = target["id"] if target.get("type") == "character" else None
                    loc, rot, focal = stage.single(point, exclude=exclude)
                    name = f"Cam {target.get('name') or target.get('label') or 'Single'}"
            if key not in cameras:
                binding = seq.add_spawnable_from_class(unreal.CineCameraActor)
                binding.set_display_name(name)
                comp = binding.get_object_template().get_cine_camera_component()
                comp.set_editor_property("current_focal_length", focal)
                focus = comp.get_editor_property("focus_settings")
                focus.set_editor_property("focus_method", unreal.CameraFocusMethod.DISABLE)
                comp.set_editor_property("focus_settings", focus)
                _spawn_always(binding, frames)
                _set_static_transform(binding, frames, loc, rot)
                cameras[key] = binding
        cut = cut_track.add_section()
        cut.set_range(start, stop)
        cut.set_camera_binding_id(_binding_id(seq, cameras[key]))


def _name_cameras(scene, chars_by_id):
    """Give character camera targets a name for the binding label."""
    for e in scene["events"]:
        if e.get("kind") == "camera" and e["target"].get("type") == "character":
            e["target"].setdefault("name", chars_by_id.get(e["target"]["id"], {}).get("name", "Single"))


# -------------------------------------------------------------------- audio --


def _sound_index():
    """Sound assets under /Game by lower-case asset name: {name: [package paths]}."""
    index = {}
    registry = unreal.AssetRegistryHelpers.get_asset_registry()
    for data in registry.get_assets_by_path("/Game", recursive=True):
        cls = getattr(data, "asset_class_path", None)
        cls_name = str(cls.asset_name) if cls is not None else str(getattr(data, "asset_class", ""))
        if "Sound" not in cls_name:
            continue
        index.setdefault(str(data.asset_name).lower(), []).append(str(data.package_name))
    return index


def _sound_seconds(sound):
    """A sound's length in seconds, or None if Unreal can't say (or it loops forever)."""
    for get in (lambda: sound.get_duration(), lambda: sound.get_editor_property("duration")):
        try:
            seconds = float(get())
        except Exception:
            continue
        if 0 < seconds < 3600:
            return seconds
    return None


def _recorded_audio(plan, report):
    """Resolve [audio:...] tags. Returns ({lineId: sound}, {lineId: seconds})."""
    sounds, durations = {}, {}
    index = None
    for scene in plan["scenes"]:
        for e in scene["events"]:
            ref = e.get("audio") if e.get("kind") == "dialogue" else None
            if not ref:
                continue
            path = planlib.clean_asset_path(ref)
            if not path.startswith("/"):
                if index is None:
                    index = _sound_index()
                matches = index.get(path.lower(), [])
                if len(matches) > 1:
                    report.warn(f"Scene {scene['index']}: several sounds are called {path}; using {matches[0]}")
                path = matches[0] if matches else ""
            sound = unreal.load_asset(path) if path else None
            if sound is None:
                report.warn(f"Scene {scene['index']}: audio {ref} not found; using a placeholder")
                continue
            seconds = _sound_seconds(sound)
            if seconds is None:
                report.warn(f"Scene {scene['index']}: can't tell how long {ref} is; keeping the estimated timing")
            else:
                durations[e["lineId"]] = seconds
            sounds[e["lineId"]] = sound
    return sounds, durations


def _import_audio(plan, folder, scratch_dir, report, skip=()):
    """Write and import a placeholder WAV for each dialogue line not in `skip`. Returns {lineId: SoundWave}."""
    chars = [c["id"] for c in plan["characters"]]
    tasks, names = [], {}
    for scene in plan["scenes"]:
        for n, e in enumerate(e for e in scene["events"] if e.get("kind") == "dialogue"):
            if e["lineId"] in skip:
                continue
            who = next((c["name"] for c in plan["characters"] if c["id"] == e["actor"]), "Unknown")
            name = f"VO_S{scene['index']:02d}_{n + 1:03d}_{planlib.safe_name(who)}"
            wav = os.path.join(scratch_dir, name + ".wav")
            pitch = placeholder_audio.pitch_for(chars.index(e["actor"]) if e["actor"] in chars else 0)
            placeholder_audio.write_placeholder(wav, e["dur"], pitch)
            task = unreal.AssetImportTask()
            task.set_editor_property("filename", wav)
            task.set_editor_property("destination_path", folder)
            task.set_editor_property("destination_name", name)
            task.set_editor_property("automated", True)
            task.set_editor_property("replace_existing", True)
            task.set_editor_property("save", True)
            tasks.append(task)
            names[e["lineId"]] = f"{folder}/{name}"
    if tasks:
        _asset_tools().import_asset_tasks(tasks)
    sounds = {}
    for line_id, path in names.items():
        sound = unreal.load_asset(path)
        if sound is None:
            report.warn(f"Placeholder audio {path} didn't import")
        else:
            sounds[line_id] = sound
    return sounds


def _audio_tracks(seq, scene, chars_by_id, sounds, fps):
    """One VO track per speaking character. Returns {character_id: track}."""
    tracks = {}
    for e in scene["events"]:
        if e.get("kind") != "dialogue" or e["lineId"] not in sounds:
            continue
        track = tracks.get(e["actor"])
        if track is None:
            track = _add_root_track(seq, unreal.MovieSceneAudioTrack)
            track.set_display_name(f"VO {chars_by_id.get(e['actor'], {}).get('name', 'Unknown')}")
            tracks[e["actor"]] = track
        sec = track.add_section()
        start = planlib.to_frame(e["t"], fps)
        sec.set_range(start, max(start + 1, planlib.to_frame(e["t"] + e["dur"], fps)))
        if hasattr(sec, "set_sound"):
            sec.set_sound(sounds[e["lineId"]])
        else:
            sec.set_editor_property("sound", sounds[e["lineId"]])
    return tracks


def _character_folder(seq, name, binding, track, report):
    """A Sequencer folder named after the character holding their actor and their VO track."""
    try:
        folder = seq.add_root_folder_to_sequence(name)
        folder.add_child_object_binding(binding)
        if track is not None:
            add = getattr(folder, "add_child_track", None) or getattr(folder, "add_child_master_track")
            add(track)
    except Exception as err:  # Tidiness only: never fail the import over it.
        report.warn(f"Couldn't make a Sequencer folder for {name}: {err}")


def _marked_frames(seq, scene, chars_by_id, report):
    """The script on the timeline: one marked frame per line of dialogue or action."""
    try:
        tick = seq.get_tick_resolution()
        per_second = tick.numerator / tick.denominator
        for e in scene["events"]:
            if e.get("kind") not in ("dialogue", "direction"):
                continue
            who = chars_by_id.get(e.get("actor"), {}).get("name", "").upper()
            text = e["text"].replace("\n", " ")
            label = f"{who}: {text}" if who else text
            mark = unreal.MovieSceneMarkedFrame()
            mark.set_editor_property("frame_number", unreal.FrameNumber(int(round(e["t"] * per_second))))
            mark.set_editor_property("label", label[:120])
            seq.add_marked_frame(mark)
    except Exception as err:  # Nice to have: never fail the import over it.
        report.warn(f"Couldn't add script markers: {err}")


# --------------------------------------------------------------------- main --


def build(plan, report=None):
    """Build every scene sequence and the episode sequence. Returns (episode_sequence, report)."""
    report = report or Report()
    fps = plan["fps"]
    ep = plan["episode"]
    ep_tag = f"E{int(ep.get('number') or 1):02d}"
    folder = f"{planlib.clean_asset_path(plan.get('contentPath')) or '/Game/Scripto'}/{planlib.safe_name(plan['series'])}/{ep_tag}"
    chars_by_id = {c["id"]: c for c in plan["characters"]}
    scratch = os.path.join(unreal.Paths.project_saved_dir(), "Scripto", planlib.safe_name(plan["series"]), ep_tag)

    unreal.LevelSequenceEditorBlueprintLibrary.close_level_sequence()
    for w in plan.get("warnings", []):
        report.warn(f"From Scripto: {w['message']}")

    scenes = plan["scenes"]
    built = []
    with unreal.ScopedSlowTask(len(scenes) + 2, "Scripto: building sequences") as task:
        task.make_dialog(True)
        task.enter_progress_frame(1, "Dialogue audio")
        sounds, durations = _recorded_audio(plan, report)
        # Lines with recorded audio take its real length; later events move to fit.
        scenes = [planlib.retime(sc, durations) for sc in scenes]
        sounds.update(_import_audio(dict(plan, scenes=scenes), f"{folder}/Audio", scratch, report, skip=set(sounds)))
        idles = {c["id"]: c.get("idle") or {} for c in plan["characters"]}
        lengths = _anim_lengths(scenes, report)

        for scene in scenes:
            if task.should_cancel():
                report.warn("Cancelled")
                break
            task.enter_progress_frame(1, f"Scene {scene['index']}: {scene['title']}")
            _open_level((scene.get("location") or {}).get("map"), report)
            _level_cache.clear()
            _level_cache.update(_level_actors())
            frames = planlib.to_frame(scene["duration"], fps)
            seq = _new_sequence(folder, f"LS_{ep_tag}_S{scene['index']:02d}", fps, frames)

            stage = _character_spots(scene, chars_by_id, _level_cache, report)
            spans = planlib.anim_spans(scene, fps, idles, lengths)
            bindings = {}
            for cid in stage.order:
                binding, placeholder = _add_character(seq, chars_by_id[cid], report)
                _spawn_always(binding, frames)
                _character_tracks(seq, binding, chars_by_id[cid], scene, stage, fps, frames, placeholder, spans, lengths, report)
                bindings[cid] = binding
            _name_cameras(scene, chars_by_id)
            _camera_tracks(seq, scene, stage, fps, frames, report)
            vo_tracks = _audio_tracks(seq, scene, chars_by_id, sounds, fps)
            for cid, binding in bindings.items():
                _character_folder(seq, chars_by_id[cid]["name"], binding, vo_tracks.get(cid), report)
            _marked_frames(seq, scene, chars_by_id, report)
            unreal.EditorAssetLibrary.save_loaded_asset(seq, False)
            built.append((seq, frames))
            report.info(f"Built {seq.get_path_name()}")

        task.enter_progress_frame(1, "Episode sequence")
        total = sum(f for _, f in built)
        title = planlib.safe_name(ep.get("title"), "Episode")
        master = _new_sequence(folder, f"LS_{ep_tag}_{title}", fps, total)
        shots = _add_root_track(master, unreal.MovieSceneCinematicShotTrack)
        at = 0
        for seq, frames in built:
            sec = shots.add_section()
            sec.set_sequence(seq)
            sec.set_range(at, at + max(1, frames))
            at += max(1, frames)
        unreal.EditorAssetLibrary.save_loaded_asset(master, False)

    maps = {(s.get("location") or {}).get("map") for s in scenes}
    if len(maps) > 1:
        report.warn("Scenes use different levels: play each scene sequence with its own level open")
    unreal.LevelSequenceEditorBlueprintLibrary.open_level_sequence(master)
    return master, report

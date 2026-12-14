"""Tests that run without Unreal: python3 -m unittest discover -s unreal/tests

The pure modules are tested directly. build.py is run against a fake `unreal` module, which
checks the importer's own logic end to end but not that the real Unreal API behaves the same.
"""

import math
import os
import sys
import tempfile
import types
import unittest
import wave
from unittest import mock

HERE = os.path.dirname(os.path.abspath(__file__))
sys.path.insert(0, os.path.dirname(HERE))

from scripto_ue import placeholder_audio, plan as planlib, staging  # noqa: E402

FIXTURE = os.path.join(HERE, "fixtures", "bar.ueplan.json")


class PlanTests(unittest.TestCase):
    def setUp(self):
        self.plan = planlib.load_plan(FIXTURE)

    def test_rejects_other_files(self):
        with self.assertRaises(planlib.PlanError):
            planlib.check_plan({"format": "something-else"})
        with self.assertRaises(planlib.PlanError):
            planlib.check_plan(dict(self.plan, version=99))

    def test_shots_cover_the_scene(self):
        scene = self.plan["scenes"][0]
        cuts = planlib.shots(scene, 24)
        self.assertEqual([planlib.target_key(t) for _, _, t in cuts], ["char:m", "char:j", "level:smbarcounter"])
        self.assertEqual(cuts[0][0], 0)
        self.assertEqual(cuts[-1][1], planlib.to_frame(scene["duration"], 24))
        for (a0, a1, _), (b0, _, _) in zip(cuts, cuts[1:]):
            self.assertEqual(a1, b0)

    LENGTHS = {"/Game/Anim/AS_SitTalkL": 1.0, "/Game/Anim/AS_SitR": 1.5}

    def test_cued_anim_plays_once_then_holds_without_idles(self):
        scene = self.plan["scenes"][0]
        spans = planlib.anim_spans(scene, 24, lengths=self.LENGTHS)
        end = planlib.to_frame(scene["duration"], 24)
        S = planlib.Span
        self.assertEqual(spans["m"], [
            S(0, 24, "sitting_at_bar_talking_to_left", "/Game/Anim/AS_SitTalkL", "once", 0, 0),
            S(24, end, "sitting_at_bar_talking_to_left", "/Game/Anim/AS_SitTalkL", "hold", 0, 0),
        ])

    def test_cued_anim_plays_once_then_idle_loops(self):
        scene = self.plan["scenes"][0]
        idles = {c["id"]: c["idle"] for c in self.plan["characters"]}
        spans = planlib.anim_spans(scene, 24, idles, self.LENGTHS)
        end = planlib.to_frame(scene["duration"], 24)
        S = planlib.Span
        # Each plays its cued animation once from the cue, whoever is speaking or on camera,
        # then loops their sitting idle to the end, crossfading over 6 frames (0.25 s).
        self.assertEqual(spans["m"], [
            S(0, 24, "sitting_at_bar_talking_to_left", "/Game/Anim/AS_SitTalkL", "once", 0, 6),
            S(18, end, "idle_sitting", "/Game/Anim/AS_Idle_Sit_A", "loop", 6, 0),
        ])
        self.assertEqual(spans["j"], [
            S(0, 36, "sitting_at_bar_facing_right", "/Game/Anim/AS_SitR", "once", 0, 6),
            S(30, end, "idle_sitting", "/Game/Anim/AS_Idle_Sit_B", "loop", 6, 0),
        ])

    def test_chain_plays_in_order_with_crossfades_and_a_new_cue_cuts_in(self):
        def anim(name, posture=None):
            return {"name": name, "asset": "/A/" + name, "posture": posture}

        scene = {
            "duration": 10.0,
            "characters": ["m"],
            "events": [
                {"t": 1.0, "kind": "anim", "actor": "m", "anims": [anim("a"), anim("b", "sitting")]},
                {"t": 3.0, "kind": "anim", "actor": "m", "anims": [anim("stand_up", "standing")]},
            ],
        }
        idles = {"m": {"sitting": "/I/Sit", "standing": "/I/Stand"}}
        lengths = {"/A/a": 1.0, "/A/b": 2.0, "/A/stand_up": 1.0}
        S = planlib.Span
        self.assertEqual(planlib.anim_spans(scene, 24, idles, lengths)["m"], [
            # Before the first cue: the idle for the first posture any animation names.
            S(0, 30, "idle_sitting", "/I/Sit", "loop", 0, 6),
            S(24, 48, "a", "/A/a", "once", 6, 6),
            # b starts as a ends, overlapping it by the crossfade.
            S(42, 78, "b", "/A/b", "once", 6, 6),
            # The cue at 3 s (frame 72) cuts b short.
            S(72, 96, "stand_up", "/A/stand_up", "once", 6, 6),
            # stand_up says standing: the standing idle loops from then on.
            S(90, 240, "idle_standing", "/I/Stand", "loop", 6, 0),
        ])

    def test_version_1_anim_events_still_read(self):
        event = {"t": 0, "kind": "anim", "actor": "m", "anim": "wave", "asset": "/Game/A/AS_Wave", "posture": None}
        self.assertEqual(planlib.anim_chain(event), [("wave", "/Game/A/AS_Wave", None)])
        self.assertEqual(planlib.cued_assets(self.plan["scenes"][0]), {"/Game/Anim/AS_SitTalkL", "/Game/Anim/AS_SitR"})

    def test_standing_idle_when_nothing_says_sitting(self):
        scene = self.plan["scenes"][1]  # no [anim:] cues at all
        idles = {c["id"]: c["idle"] for c in self.plan["characters"]}
        spans = planlib.anim_spans(scene, 24, idles)
        end = planlib.to_frame(scene["duration"], 24)
        self.assertEqual(spans["j"], [planlib.Span(0, end, "idle_standing", "/Game/Anim/AS_Idle_Stand", "loop", 0, 0)])
        self.assertEqual(spans["m"], [])  # Michael has no standing idle set

    def test_retime_moves_later_events(self):
        scene = self.plan["scenes"][0]
        out = planlib.retime(scene, {"l4": 3.0})
        by_line = {e.get("lineId"): e for e in out["events"]}
        self.assertEqual(by_line["l4"]["dur"], 3.0)
        self.assertEqual(by_line["l6"]["t"], 1.85 + 1.4)
        self.assertEqual(out["duration"], round(scene["duration"] + 1.4, 3))
        self.assertTrue(all(e["t"] == 0 for e in out["events"] if e["kind"] == "anim"))
        self.assertEqual(out["events"][0]["anims"], scene["events"][0]["anims"])
        self.assertEqual(scene["events"][3]["dur"], 1.6)  # the original is untouched

    def test_names_and_paths(self):
        self.assertEqual(planlib.safe_name("Bar Talk: The Pilot!"), "Bar_Talk_The_Pilot")
        self.assertEqual(planlib.clean_asset_path("/Script/Engine.SkeletalMesh'/Game/C/SKM.SKM'"), "/Game/C/SKM.SKM")
        self.assertEqual(planlib.label_key("SM_Bar Counter"), planlib.label_key("smbar-counter"))


class StagingTests(unittest.TestCase):
    def two(self):
        # Michael at the origin facing +Y, Joe 100 cm along +Y facing -Y: side by side at a bar.
        return staging.Stage([("m", ((0.0, 0.0, 0.0), 90.0)), ("j", ((0.0, 100.0, 0.0), -90.0))])

    def test_singles_stay_on_one_side_of_the_line(self):
        st = self.two()
        cam_m, _, _ = st.single(st.head("m"), exclude="m")
        cam_j, _, _ = st.single(st.head("j"), exclude="j")
        # The line of action runs along Y at x = 0: both cameras must have x on the same side.
        self.assertGreater(cam_m[0] * cam_j[0], 0)

    def test_single_looks_at_its_subject(self):
        st = self.two()
        loc, (pitch, yaw), focal = st.single(st.head("m"), exclude="m")
        self.assertAlmostEqual(yaw, staging.yaw_towards(loc, st.head("m")), places=6)
        self.assertAlmostEqual(pitch, 0.0, places=6)
        self.assertEqual(focal, staging.SINGLE_FOCAL)

    def test_wide_sees_everyone_from_the_same_side(self):
        st = self.two()
        loc, (_, yaw), _ = st.wide()
        cam_m, _, _ = st.single(st.head("m"), exclude="m")
        self.assertGreater(loc[0] * cam_m[0], 0)
        mid = staging.centroid([st.head("m"), st.head("j")])
        self.assertAlmostEqual(yaw, staging.yaw_towards(loc, mid), places=6)
        self.assertGreaterEqual(math.hypot(loc[0] - mid[0], loc[1] - mid[1]), staging.WIDE_MIN_DISTANCE)

    def test_fallback_row(self):
        spots = staging.fallback_spots(3)
        self.assertEqual([s[0][1] for s in spots], [-150.0, 0.0, 150.0])


class AudioTests(unittest.TestCase):
    def test_placeholder_has_the_line_length(self):
        with tempfile.TemporaryDirectory() as d:
            path = os.path.join(d, "a", "vo.wav")
            placeholder_audio.write_placeholder(path, 1.6, 220.0)
            with wave.open(path) as w:
                self.assertAlmostEqual(w.getnframes() / w.getframerate(), 1.6, places=3)


# ------------------------------------------------------------ fake unreal --


def fake_unreal(saved_dir, actors):
    u = mock.MagicMock(name="unreal")
    for name in ("Blueprint", "SkeletalMesh"):
        setattr(u, name, type(name, (), {"get_class": lambda self: mock.MagicMock()}))
    u.AnimSequence = type("AnimSequence", (), {"get_class": lambda self: mock.MagicMock(), "get_play_length": lambda self: 1.0})
    u.SoundWave = type("SoundWave", (), {"get_duration": lambda self: 3.0})
    u.AssetRegistryHelpers.get_asset_registry.return_value.get_assets_by_path.return_value = [
        types.SimpleNamespace(
            asset_name="VO_Michael_Hey",
            package_name="/Game/Audio/VO_Michael_Hey",
            asset_class_path=types.SimpleNamespace(asset_name="SoundWave"),
        )
    ]

    def load_asset(path):
        if not path:
            return None
        if "/Anim/" in path:
            return u.AnimSequence()
        if "/Audio/" in path:
            return u.SoundWave()
        if "BP_" in path:
            return u.Blueprint()
        if "SKM_" in path:
            return u.SkeletalMesh()
        if path.startswith("/Engine/"):
            return mock.MagicMock()
        return None

    u.load_asset.side_effect = load_asset
    u.Paths.project_saved_dir.return_value = saved_dir
    world = mock.MagicMock()
    world.get_path_name.return_value = "/Game/Maps/L_Bar.L_Bar"
    subsystems = {}

    def get_subsystem(cls):
        return subsystems.setdefault(id(cls), mock.MagicMock())

    u.get_editor_subsystem.side_effect = get_subsystem
    get_subsystem(u.UnrealEditorSubsystem).get_editor_world.return_value = world
    get_subsystem(u.EditorActorSubsystem).get_all_level_actors.return_value = actors
    task = u.ScopedSlowTask.return_value.__enter__.return_value
    task.should_cancel.return_value = False
    tick = types.SimpleNamespace(numerator=24000, denominator=1)

    created = []

    def create_asset(name, folder, *_):
        seq = mock.MagicMock(name=name)
        seq.get_tick_resolution.return_value = tick
        seq.get_path_name.return_value = f"{folder}/{name}.{name}"
        created.append(seq)
        return seq

    u.AssetToolsHelpers.get_asset_tools.return_value.create_asset.side_effect = create_asset
    u.EditorAssetLibrary.does_asset_exist.return_value = True
    return u, created


def run_build(u, plan):
    """Import scripto_ue.build fresh against the fake `unreal` and run it."""
    import importlib

    import scripto_ue

    with mock.patch.dict(sys.modules, {"unreal": u}):
        sys.modules.pop("scripto_ue.build", None)
        if hasattr(scripto_ue, "build"):
            delattr(scripto_ue, "build")
        build = importlib.import_module("scripto_ue.build")
        try:
            return build.build(plan)
        finally:
            sys.modules.pop("scripto_ue.build", None)
            delattr(scripto_ue, "build")


def fake_actor(label, x, y, z=0.0, yaw=0.0):
    a = mock.MagicMock(name=label)
    a.get_actor_label.return_value = label
    a.get_actor_location.return_value = types.SimpleNamespace(x=x, y=y, z=z)
    a.get_actor_rotation.return_value = types.SimpleNamespace(yaw=yaw)
    a.get_actor_bounds.return_value = (types.SimpleNamespace(x=x, y=y, z=z + 50), types.SimpleNamespace(x=100, y=20, z=50))
    return a


class BuildSmokeTest(unittest.TestCase):
    def test_builds_the_fixture(self):
        plan = planlib.load_plan(FIXTURE)
        actors = [fake_actor("MARK_Michael", 0, 0, yaw=90), fake_actor("SEAT_2", 0, 100, yaw=-90), fake_actor("SM_BarCounter", 80, 50)]
        with tempfile.TemporaryDirectory() as saved:
            u, created = fake_unreal(saved, actors)
            master, report = run_build(u, plan)
            wavs = sorted(os.listdir(os.path.join(saved, "Scripto", "Bar_Talk", "E01")))

        self.assertEqual(report.lines, [])
        self.assertEqual([s._mock_name for s in created], ["LS_E01_S01", "LS_E01_S02", "LS_E01_Pilot"])
        self.assertIs(master, created[-1])
        # Michael's first line has recorded audio, so it gets no placeholder.
        self.assertEqual(wavs, ["VO_S01_002_Joe.wav", "VO_S02_001_Joe.wav", "VO_S02_002_Michael.wav"])
        scene1 = created[0]
        # Two characters + three cameras (Michael, Joe, the bar counter).
        self.assertEqual(scene1.add_spawnable_from_class.call_count, 5)
        # The recorded line is 3.0 s, not the estimated 1.6 s: the scene is 1.4 s longer.
        scene1.set_playback_end.assert_called_with(planlib.to_frame(plan["scenes"][0]["duration"] + 1.4, 24))
        folders = [c.args[0] for c in scene1.add_root_folder_to_sequence.call_args_list]
        self.assertEqual(folders, ["Michael", "Joe"])
        # Joe's SkeletalMesh gets the single-node animation mode; nothing became a placeholder.
        names = [c.args[0] for c in scene1.add_spawnable_from_class.return_value.set_display_name.call_args_list]
        self.assertEqual(names, ["Michael", "Joe", "Cam Michael", "Cam Joe", "Cam SM_BarCounter"])

    def test_animation_sections_crossfade_and_hold(self):
        plan = planlib.load_plan(FIXTURE)
        plan["characters"][0]["idle"] = {"sitting": "", "standing": ""}  # Michael holds his last pose
        actors = [fake_actor("MARK_Michael", 0, 0, yaw=90), fake_actor("SEAT_2", 0, 100, yaw=-90), fake_actor("SM_BarCounter", 80, 50)]
        with tempfile.TemporaryDirectory() as saved:
            u, created = fake_unreal(saved, actors)
            _, report = run_build(u, plan)
        self.assertEqual(report.lines, [])
        sec = created[0].add_spawnable_from_class.return_value.add_track.return_value.add_section.return_value
        ranges = [c.args for c in sec.set_range.call_args_list]
        # Michael: once (1 s), then hold. Joe: once, then his idle from 6 frames before it ends.
        self.assertIn((0, 24), ranges)
        self.assertIn((18, planlib.to_frame(5.3 + 1.4, 24)), ranges)
        # The hold skips to 1 frame before the end of the 1 s clip: 23/24 s at 24000 ticks a second.
        u.FrameNumber.assert_any_call(23000)
        props = [c.args[0] for c in sec.get_editor_property.return_value.set_editor_property.call_args_list]
        self.assertIn("start_frame_offset", props)
        self.assertIn("manual_ease_out_duration", props)

    def test_missing_marks_and_assets_warn_but_build(self):
        plan = planlib.load_plan(FIXTURE)
        plan["characters"][0]["asset"] = "/Game/Nope/BP_Missing_Typo"
        with tempfile.TemporaryDirectory() as saved:
            u, created = fake_unreal(saved, [])
            u.load_asset.side_effect = lambda p: None if "Missing" in p else mock.MagicMock()
            _, report = run_build(u, plan)
        text = "\n".join(report.lines)
        self.assertIn("not found; using a placeholder", text)
        self.assertIn("no mark in the level", text)
        self.assertIn("camera target SM_BarCounter isn't in the scene or the level", text)
        self.assertEqual(len(created), 3)


if __name__ == "__main__":
    unittest.main()

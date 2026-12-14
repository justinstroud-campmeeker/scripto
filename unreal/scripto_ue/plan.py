"""Load and check a Scripto .ueplan.json file. Pure Python: no `unreal` import."""

import json
import re

FORMAT = "scripto-ueplan"
SUPPORTED_VERSIONS = (1,)


class PlanError(Exception):
    pass


def load_plan(path):
    with open(path, "r", encoding="utf-8") as f:
        try:
            plan = json.load(f)
        except ValueError as e:
            raise PlanError(f"{path} is not valid JSON: {e}") from e
    check_plan(plan)
    return plan


def check_plan(plan):
    if not isinstance(plan, dict) or plan.get("format") != FORMAT:
        raise PlanError("This is not a Scripto Unreal plan (File > Export Episode for Unreal in Scripto).")
    if plan.get("version") not in SUPPORTED_VERSIONS:
        raise PlanError(f"Plan version {plan.get('version')} is newer than this importer. Update scripto_ue.")
    fps = plan.get("fps")
    if not isinstance(fps, int) or not 1 <= fps <= 240:
        raise PlanError(f"Bad frame rate: {fps!r}")
    for key in ("characters", "scenes"):
        if not isinstance(plan.get(key), list):
            raise PlanError(f"Plan has no {key} list")
    for scene in plan["scenes"]:
        if not isinstance(scene.get("events"), list):
            raise PlanError(f"Scene {scene.get('index')} has no events")


def to_frame(seconds, fps):
    return int(round(float(seconds) * fps))


def safe_name(text, fallback="Untitled"):
    """A string usable in an asset name: letters, digits and underscores."""
    cleaned = re.sub(r"[^A-Za-z0-9]+", "_", str(text or "")).strip("_")
    return cleaned or fallback


def clean_asset_path(raw):
    """Accept /Game/A/B, /Game/A/B.B and Unreal's Copy Reference form Class'/Game/A/B.B'."""
    s = str(raw or "").strip()
    m = re.search(r"'([^']+)'", s)
    if m:
        s = m.group(1)
    return s.strip('"').strip()


def label_key(label):
    """How actor labels are matched: case, spaces, underscores and dashes ignored."""
    return re.sub(r"[\s_\-]+", "", str(label or "")).lower()


def shots(scene, fps):
    """Camera cuts as [(start_frame, end_frame, target)], in order, with no empty ones."""
    end = to_frame(scene["duration"], fps)
    cams = sorted((e for e in scene["events"] if e.get("kind") == "camera"), key=lambda e: e["t"])
    out = []
    for i, e in enumerate(cams):
        start = to_frame(e["t"], fps)
        stop = to_frame(cams[i + 1]["t"], fps) if i + 1 < len(cams) else end
        if stop > start:
            out.append((start, stop, e["target"]))
    return out


def anim_spans(scene, fps):
    """Per character: [(start_frame, end_frame, anim_name, asset_path)]. Each anim holds until the next."""
    end = to_frame(scene["duration"], fps)
    by_actor = {}
    for e in sorted((e for e in scene["events"] if e.get("kind") == "anim"), key=lambda e: e["t"]):
        by_actor.setdefault(e["actor"], []).append(e)
    out = {}
    for actor, evs in by_actor.items():
        spans = []
        for i, e in enumerate(evs):
            start = to_frame(e["t"], fps)
            stop = to_frame(evs[i + 1]["t"], fps) if i + 1 < len(evs) else end
            if stop > start:
                spans.append((start, stop, e["anim"], clean_asset_path(e["asset"])))
        out[actor] = spans
    return out


def target_key(target):
    """One camera per thing looked at: 'wide', 'char:<id>' or 'level:<label>'."""
    kind = target.get("type")
    if kind == "character":
        return "char:" + target["id"]
    if kind == "level":
        return "level:" + label_key(target["label"])
    return "wide"

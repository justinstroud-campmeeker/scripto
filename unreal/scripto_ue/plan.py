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


def retime(scene, durations):
    """Copy of `scene` with dialogue lines lasting `durations[lineId]` seconds (their real audio)
    instead of the estimate; everything after a changed line moves by the difference."""
    events = [dict(e) for e in scene["events"]]
    changes = [
        (e["t"], durations[e["lineId"]] - e["dur"], e)
        for e in events
        if e.get("kind") == "dialogue" and e.get("lineId") in durations
    ]
    changes.sort(key=lambda c: c[0])
    total = 0.0
    for t, delta, line in changes:
        line["dur"] = round(line["dur"] + delta, 3)
        if abs(delta) < 1e-6:
            continue
        for e in events:
            if e["t"] > t:
                e["t"] = round(e["t"] + delta, 3)
        total += delta
    out = dict(scene, events=events)
    out["duration"] = round(max(scene["duration"] + total, 0.1), 3)
    return out


def _intervals_contain(intervals, frame):
    return any(a <= frame < b for a, b in intervals)


def anim_spans(scene, fps, idles=None):
    """Per character: [(start_frame, end_frame, anim_name, asset_path)].

    A character plays their cued [anim:...] only while the camera is on them AND they are
    speaking. Otherwise they play their idle for the posture they're in (sitting or standing,
    from the cued animation's name), if one is set; with no idle set, the cued anim carries on.
    """
    idles = idles or {}
    end = to_frame(scene["duration"], fps)
    cuts = shots(scene, fps)
    out = {}
    for cid in scene.get("characters", []):
        cued = sorted(
            (to_frame(e["t"], fps), e["anim"], clean_asset_path(e["asset"]), e.get("posture"))
            for e in scene["events"]
            if e.get("kind") == "anim" and e.get("actor") == cid
        )
        speaking = [
            (to_frame(e["t"], fps), to_frame(e["t"] + e["dur"], fps))
            for e in scene["events"]
            if e.get("kind") == "dialogue" and e.get("actor") == cid
        ]
        on_camera = [(a, b) for a, b, tgt in cuts if tgt.get("type") == "character" and tgt.get("id") == cid]
        idle = idles.get(cid) or {}
        first_posture = next((c[3] for c in cued if c[3]), None) or "standing"

        points = {0, end}
        points.update(c[0] for c in cued)
        for a, b in speaking + on_camera:
            points.update((a, b))
        points = sorted(p for p in points if 0 <= p <= end)

        spans = []
        for a, b in zip(points, points[1:]):
            if b <= a:
                continue
            current = None
            posture = first_posture
            for c in cued:
                if c[0] <= a:
                    current = c
                    posture = c[3] or posture
            focused = _intervals_contain(speaking, a) and _intervals_contain(on_camera, a)
            pick = None
            if current and focused:
                pick = (current[1], current[2])
            elif idle.get(posture):
                pick = (f"idle_{posture}", clean_asset_path(idle[posture]))
            elif current:
                pick = (current[1], current[2])
            if pick is None:
                continue
            if spans and spans[-1][1] == a and spans[-1][3] == pick[1]:
                spans[-1] = (spans[-1][0], b, spans[-1][2], spans[-1][3])
            else:
                spans.append((a, b, pick[0], pick[1]))
        out[cid] = spans
    return out


def target_key(target):
    """One camera per thing looked at: 'wide', 'char:<id>' or 'level:<label>'."""
    kind = target.get("type")
    if kind == "character":
        return "char:" + target["id"]
    if kind == "level":
        return "level:" + label_key(target["label"])
    return "wide"

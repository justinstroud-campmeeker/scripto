"""Load and check a Scripto .ueplan.json file. Pure Python: no `unreal` import."""

import json
import re
from collections import namedtuple

FORMAT = "scripto-ueplan"
# 2: an anim event lists its animations in "anims". A version 1 event (one "anim"/"asset") still reads.
SUPPORTED_VERSIONS = (1, 2)

# Animations in a chain, and an idle taking over, blend over this long.
CROSSFADE_SECONDS = 0.25
# Used for an animation whose length Unreal can't tell us.
DEFAULT_ANIM_SECONDS = 2.0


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


def anim_chain(event):
    """The animations an anim event plays, in order: [(name, asset_path, posture)]."""
    if isinstance(event.get("anims"), list):
        steps = [(a.get("name") or "", clean_asset_path(a.get("asset")), a.get("posture")) for a in event["anims"] if isinstance(a, dict)]
    else:  # plan version 1
        steps = [(event.get("anim") or "", clean_asset_path(event.get("asset")), event.get("posture"))]
    return [s for s in steps if s[1]]


def cued_assets(scene):
    """Every animation asset an [anim:...] cue in the scene plays."""
    return {s[1] for e in scene["events"] if e.get("kind") == "anim" for s in anim_chain(e)}


# One section on a character's animation track. Frames are display frames.
#   mode "once": plays the animation once, from its start
#        "loop": an idle, looping for as long as the span lasts
#        "hold": holds the animation's last frame (no idle set for the posture)
#   ease_in / ease_out: crossfade frames at each end (overlapping the span before / after)
Span = namedtuple("Span", "start end name asset mode ease_in ease_out")


def anim_spans(scene, fps, idles=None, lengths=None, fade=CROSSFADE_SECONDS):
    """Per character: [Span], in order.

    A cue [anim:a,b] plays a, then b, once each, from the cue on; each crossfades into the
    next. Between cues the character loops the idle for the posture they're in (sitting or
    standing, from the latest animation's name that says; before any, the first one's). With
    no idle set for that posture, they hold the last frame of their last animation (or, before
    their first cue, nothing plays). A new cue cuts in on whatever is playing, with a crossfade.

    `lengths` gives each animation asset's length in seconds; DEFAULT_ANIM_SECONDS otherwise.
    """
    idles = idles or {}
    lengths = lengths or {}
    end = to_frame(scene["duration"], fps)
    fade_f = to_frame(fade, fps)

    def length_f(asset):
        return max(1, to_frame(lengths.get(asset, DEFAULT_ANIM_SECONDS), fps))

    out = {}
    for cid in scene.get("characters", []):
        cues = sorted(
            ((to_frame(e["t"], fps), anim_chain(e)) for e in scene["events"] if e.get("kind") == "anim" and e.get("actor") == cid),
            key=lambda c: c[0],
        )
        cues = [c for c in cues if c[1] and c[0] < end]
        idle = idles.get(cid) or {}
        posture = next((s[2] for _, steps in cues for s in steps if s[2]), None) or "standing"
        pieces = []  # dicts: start, end, limit (the most it can be stretched to), name, asset, mode, ease_in, ease_out
        last = None  # the latest one-shot piece

        def fill(a, b):
            """Between animations: the posture's idle loops, or the last animation holds."""
            if b <= a:
                return
            path = clean_asset_path(idle.get(posture))
            if path:
                f = min(fade_f, (last["limit"] - last["start"]) // 2) if last else 0
                if last:
                    last["ease_out"] = f
                pieces.append(dict(start=a - f, end=b, limit=None, name=f"idle_{posture}", asset=path, mode="loop", ease_in=f, ease_out=0))
            elif last:
                pieces.append(dict(start=a, end=b, limit=None, name=last["name"], asset=last["asset"], mode="hold", ease_in=0, ease_out=0))

        for i, (at, steps) in enumerate(cues):
            stop = cues[i + 1][0] if i + 1 < len(cues) else end
            fill(last["limit"] if last else 0, at)
            # Cut in on whatever is playing: it carries on for a crossfade, if it can.
            f = min(fade_f, length_f(steps[0][1]) // 2)
            fade_in = 0
            for p in pieces:
                if p["start"] < at < p["end"] or p["end"] == at:
                    p["end"] = at + f if p["limit"] is None else min(p["limit"], at + f)
                    p["ease_out"] = max(0, p["end"] - at)
                    fade_in = max(fade_in, p["ease_out"])
            prev = None
            for name, asset, step_posture in steps:
                n = length_f(asset)
                if prev is None:
                    start, ease_in = at, fade_in
                else:
                    ease_in = min(fade_f, (prev["limit"] - prev["start"]) // 2, n // 2)
                    start = prev["limit"] - ease_in
                if start >= stop:
                    break  # the next cue comes first
                if prev is not None:
                    prev["ease_out"] = ease_in
                prev = dict(start=start, end=start + n, limit=start + n, name=name, asset=asset, mode="once", ease_in=ease_in, ease_out=0)
                pieces.append(prev)
                posture = step_posture or posture
            last = prev
        fill(last["limit"] if last else 0, end)

        spans = []
        for p in pieces:
            a, b = max(0, p["start"]), min(end, p["end"])
            if b > a:
                spans.append(Span(a, b, p["name"], p["asset"], p["mode"], min(p["ease_in"], b - a), min(p["ease_out"], b - a)))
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

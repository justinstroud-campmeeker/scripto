"""Import a Scripto episode plan into the open Unreal project.

In the Unreal Editor's Output Log (Cmd mode set to Python, or prefix with `py`):

    py "C:/path/to/import_scripto.py" "C:/path/to/My Show - E01 - Pilot.ueplan.json"

With no file given, it imports the newest *.ueplan.json in <YourProject>/Scripto/.
"""

import glob
import importlib
import os
import sys

HERE = os.path.dirname(os.path.abspath(__file__))
if HERE not in sys.path:
    sys.path.insert(0, HERE)

import unreal  # noqa: E402

import scripto_ue.plan  # noqa: E402
import scripto_ue.staging  # noqa: E402
import scripto_ue.placeholder_audio  # noqa: E402
import scripto_ue.build  # noqa: E402

# Pick up edits to the package without restarting the editor.
for mod in (scripto_ue.plan, scripto_ue.staging, scripto_ue.placeholder_audio, scripto_ue.build):
    importlib.reload(mod)


def inbox():
    return os.path.join(unreal.Paths.convert_relative_path_to_full(unreal.Paths.project_dir()), "Scripto")


def newest_plan():
    files = glob.glob(os.path.join(inbox(), "*.ueplan.json"))
    return max(files, key=os.path.getmtime) if files else None


def run(path=None):
    path = path or newest_plan()
    if not path:
        unreal.log_error(f"[Scripto] No plan given, and no *.ueplan.json in {inbox()}")
        return None
    try:
        plan = scripto_ue.plan.load_plan(path)
    except scripto_ue.plan.PlanError as err:
        unreal.log_error(f"[Scripto] {err}")
        return None
    unreal.log(f"[Scripto] Importing {path}")
    master, report = scripto_ue.build.build(plan)
    report_path = os.path.splitext(path)[0] + ".report.txt"
    try:
        with open(report_path, "w", encoding="utf-8") as f:
            f.write("\n".join(report.lines) or "No warnings.")
            f.write("\n")
    except OSError:
        report_path = None
    summary = f"Built {master.get_path_name()} with {len(report.lines)} warning(s)."
    if report_path:
        summary += f" Report: {report_path}"
    unreal.log(f"[Scripto] {summary}")
    return master


if __name__ == "__main__":
    run(sys.argv[1] if len(sys.argv) > 1 else None)

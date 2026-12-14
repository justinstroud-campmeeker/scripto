"""Runs when the editor starts, if this folder is in <YourProject>/Content/Python.

Adds Scripto > Import Newest Plan to the main menu bar. It imports the newest
*.ueplan.json in <YourProject>/Scripto/.
"""

import unreal


def _register():
    menus = unreal.ToolMenus.get()
    main = menus.find_menu("LevelEditor.MainMenu")
    if main is None:
        return
    sub = main.add_sub_menu("Scripto", "Scripto", "Scripto", "Scripto")
    entry = unreal.ToolMenuEntry(name="ScriptoImportNewest", type=unreal.MultiBlockType.MENU_ENTRY)
    entry.set_label("Import Newest Plan")
    entry.set_tool_tip("Build Level Sequences from the newest .ueplan.json in <Project>/Scripto/")
    entry.set_string_command(
        unreal.ToolMenuStringCommandType.PYTHON,
        "",
        "import import_scripto, importlib; importlib.reload(import_scripto); import_scripto.run()",
    )
    sub.add_menu_entry("Import", entry)
    menus.refresh_all_widgets()


_register()

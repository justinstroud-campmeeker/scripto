# Scripto

A small, fast script writer for tiny episodic comedy, built on Electron.

## Run

```
npm install
npm start
```

On first launch Scripto opens a short sample series so there's something to poke at.
Your project autosaves to a `.scripto` file (JSON). Use **File › Save Project As…** to put it
somewhere other than the app's data folder, and **File › Open Project…** to switch.

## Run on a Mac (Apple Silicon, M1 and later)

Electron runs natively on Apple Silicon, so the same steps work: copy the project folder to the
Mac (without `node_modules`), install [Node.js](https://nodejs.org) (the macOS ARM64 installer), then:

```
npm install
npm start
```

On a Mac, shortcuts use ⌘ where this guide says Ctrl, and ⌥ (Option) where it says Alt.
Redo is ⌘⇧Z.

## Run on an iPad (web app)

The same app runs in Safari as a web app. GitHub Pages hosts it straight from `src/`:
`.github/workflows/pages.yml` publishes it on every push to `main`. One-time setup: on GitHub, open
the repo's **Settings › Pages** and set **Source** to **GitHub Actions**. The app then lives at
`https://<your-user>.github.io/scripto/`.

On the iPad, open that address in Safari, tap **Share › Add to Home Screen**, and launch Scripto
from the home screen. It opens full screen and works offline after the first launch.

How it differs from the desktop app:

- **Projects are kept in Safari's storage on that iPad**, not as files. Use the **☰ menu** at the
  bottom left for New, Open, Save As, export, and undo/redo on a touch screen.
- **Share Project File…** opens the share sheet with the `.scripto` file: Mail, Messages and
  AirDrop to send it to someone, or Save to Files. Save a copy to Files now and then as a backup:
  deleting the home-screen app, or clearing Safari's website data, deletes the projects stored there.
- **Open Project › Import a .scripto file…** brings in a file from the desktop app or Files.
  To move work back to the desktop, share it from the iPad and open it with **File › Open Project…**.
- **Print / Save Episode as PDF…** opens the print sheet. To save a PDF, tap the share button
  in the print options and choose **Save to Files**.
- With a keyboard attached, the shortcuts work as in this guide (⌘ for Ctrl, ⌥ for Alt).

To try the web app on this computer, or on a tablet on the same Wi-Fi, run `npm run web` and open
the address it prints. Over plain http, Add to Home Screen and offline mode won't work; that needs
the https GitHub Pages address.

## Sharing a project with a collaborator

A project is one `.scripto` file, so send it like any attachment.

- **Sending from the iPad web app:** ☰ › **Share Project File…**, then pick Mail, Messages or
  AirDrop. In a desktop browser the menu also has **Download Project File**; attach that file.
- **Sending from the desktop app:** **File › Save Project As…** writes the file wherever you like;
  attach it from there. Keep working in the saved copy, or in the original: both are complete.
- **Opening one you received, on an iPad:** save the attachment to Files, then in Scripto choose
  ☰ › **Open Project…** › **Import a .scripto file…**. If you already have a project with that name,
  Scripto asks whether to replace it with the new copy or keep both.
- **Opening one on the desktop:** **File › Open Project…**.

Sharing sends a copy. Edits don't sync, so take turns: one person edits, then sends the file
back.

## Build

Builds use [electron-builder](https://www.electron.build) and land in `dist/`. Build each
platform **on that platform**: the Windows build on Windows, the Mac build on a Mac.
Run `npm install` first if you haven't. The version in the file names comes from `version` in
`package.json`, so bump it there before building a release.

### Windows (x64)

```
npm run dist:win
```

This writes two files to `dist/`:

- `Scripto Setup <version>.exe`: an installer. It asks where to install and adds Start menu and
  desktop shortcuts.
- `Scripto <version>.exe`: a portable app that runs without installing, for example from a
  USB stick.

`dist/win-unpacked/` holds the unpacked app, and you can run `Scripto.exe` from there to check
a build quickly.

The build isn't code-signed, so Windows SmartScreen may say "Windows protected your PC" the first
time. Click **More info**, then **Run anyway**.

### Mac (Apple Silicon)

```
npm run dist:mac
```

It writes `dist/Scripto-<version>-arm64.dmg`. Open it and drag Scripto into Applications.
The build isn't signed with an Apple Developer ID, so the first time, right-click Scripto in
Applications and choose **Open**. If macOS says the app "is damaged and can't be opened", clear the
download flag and give it a local signature:

```
xattr -cr /Applications/Scripto.app
codesign --force --deep -s - /Applications/Scripto.app
```

## Locations

The **Locations** section (Ctrl+3) holds the places your show is set: a name, a description,
and the assets each one needs (props, set pieces, wardrobe), each with an optional note.
In an asset, Enter adds the next one and Backspace on an empty one deletes it.

Each scene can be set at one location: click the location button on the right of the scene
header and pick one, or choose **New location…** to type a name. If the scene heading is left
blank, the location's name is used as the heading in the sidebar and in exports.

## Writing lines

The line box at the bottom of an episode adds lines to the highlighted scene.

| Key | Does |
| --- | --- |
| Enter | Add the line |
| Shift+Enter | Line break inside the line |
| Tab / Shift+Tab | Next / previous speaker |
| Alt+1 … Alt+9 | Pick a character |
| Alt+0 | Stage direction |
| `Name: text` | Picks the speaker as you type |
| Enter (in an existing line) | Next line goes right after it |
| Alt+↑ / Alt+↓ | Move a line |
| Backspace on an empty line | Delete it |

With **Auto-alternate speakers** on, the next speaker is picked for you: after Dana talks,
the box switches to whoever she was talking to. F1 lists every shortcut.

## Export

**File › Export Episode as PDF…** (Ctrl+P) gives a formatted screenplay PDF.
**File › Export Episode as Fountain…** gives a plain-text [Fountain](https://fountain.io) file
that other screenwriting apps can open.
**File › Export Episode Subtitles…** gives an `.srt` subtitle file of the dialogue, for video
editors and YouTube. Nothing is recorded yet, so the timing is an estimate: 150 spoken words a
minute (at least a second a line), a quarter-second pause after each line, and two seconds for
each stage direction written as prose. Directions that only hold `[actor:…]` cues take no time,
and `(beat)`-style parentheticals aren't shown. This is the same timing as the Unreal export, so
the subtitles line up with its episode sequence. Long lines are split into several subtitles of
at most two 42-character rows. Once the episode is cut, shift or retime the subtitles in your
video editor.

## Unreal Engine

Scripto can turn an episode into rough-draft Level Sequences in Unreal Engine 5. Write cues like
`[actor:michael] is [anim:sitting_at_bar]` and `[actor:camera][lookat][actor:joe]` in stage
directions, link characters, locations and animations to Unreal assets in **Series › Unreal
Engine**, then use **File › Export Episode for Unreal…** and run the importer in the editor.
See [`unreal/README.md`](unreal/README.md).

## Layout

- `main.js`: window, menu, file dialogs, saving and export
- `preload.js`: the small API the page uses to talk to `main.js`
- `src/js/platform-web.js`: the same API for the web app, on browser storage;
  `src/sw.js` and `src/manifest.webmanifest` make it installable and offline
- `scripts/`: `serve-web.mjs` (`npm run web`), and `make-icons.mjs`, which draws `src/icons/`
- `unreal/`: the Unreal Editor Python importer for **Export Episode for Unreal**
- `src/`: the page (no framework): `js/store.js` holds state, undo and autosave;
  `js/unreal.js` parses the `[actor:…]` cues and builds the Unreal export;
  `js/subtitles.js` times the dialogue for the `.srt` export;
  `js/views/` has the Series, Characters, Locations and script screens

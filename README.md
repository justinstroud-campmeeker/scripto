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

To build a real app you can keep in Applications, run this **on the Mac**:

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

On a Mac, shortcuts use ⌘ where this guide says Ctrl, and ⌥ (Option) where it says Alt.
Redo is ⌘⇧Z.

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

## Layout

- `main.js`: window, menu, file dialogs, saving and export
- `preload.js`: the small API the page uses to talk to `main.js`
- `src/`: the page (no framework): `js/store.js` holds state, undo and autosave;
  `js/views/` has the Series, Characters, Locations and script screens

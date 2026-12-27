# Scripto

A small, fast script writer for tiny episodic comedy. It runs as a desktop app (Electron), as a
web app (iPad or any browser), and, served by its own small server on Cloudflare, as a shared
script several people can write together, live or at different times.

## Getting started

### What you need

- [Node.js](https://nodejs.org) 20 or later (22 recommended), with npm.
- Git, to clone the repository.
- For shared scripts only: npm 11, which `npx npm@11` fetches for you, and later a free
  [Cloudflare](https://dash.cloudflare.com/sign-up) account to deploy.

### Set up and run the desktop app

```
git clone https://github.com/justinstroud-campmeeker/scripto.git
cd scripto
npm install
npm start
```

### Run the tests

```
npm run security         # no secrets in the repo, only the app in src/, the page's defences
npm test                 # the app's logic: sync layer, Unreal and subtitles export (Node's test runner)
cd server
npx npm@11 install       # once, see "Shared scripts" below
npm test                 # the server, inside the Cloudflare Workers runtime
npm run e2e              # two real browsers sharing a script (needs Playwright, about a minute)
```

### Where things are

| Path | What it is |
| --- | --- |
| `main.js`, `preload.js` | The Electron app: window, menus, file dialogs, saving, export; the small API the page uses |
| `src/` | The app itself, plain ES modules with no framework and no build step |
| `src/js/store.js` | State, undo and autosave |
| `src/js/views/` | The Series, Characters, Locations and script screens |
| `src/js/platform-web.js` | The web app's stand-in for `preload.js`, on browser storage |
| `src/js/collab/` | Shared scripts: `binding.js` (the project ⇄ the shared document), `session.js` (server, WebSocket, offline copy), `online.js` (drafts, commits, sign-in and share dialogs) |
| `src/js/unreal.js` | The `[actor:…]` cues and the Unreal export |
| `src/vendor/yjs.mjs` | Yjs and friends, bundled by `npm run vendor`. Generated: don't edit |
| `src/sw.js`, `src/manifest.webmanifest` | Make the web app installable and work offline |
| `server/` | The Cloudflare Worker for shared scripts. See [`server/README.md`](server/README.md) |
| `unreal/` | The Unreal Editor Python importer |
| `scripts/` | `serve-web.mjs` (`npm run web`), `make-icons.py` (`npm run icons`, needs Python with Pillow), `vendor.mjs` (`npm run vendor`) |
| `test/` | Node tests for the sync layer and the Unreal export |
| `docs/` | Design documents: [collaboration](docs/collaboration-design.md), [Unreal sequences](docs/unreal-sequences-design.md) |

### Working on it

`main` is protected: every change goes through a pull request (see `CLAUDE.md`, Workflow).
GitHub runs `.github/workflows/checks.yml` on every pull request and again after each merge to
`main`: **Security** (`npm run security` plus a gitleaks scan of the whole history), **App tests**,
**Server tests** and **Browser tests**. To make a pull request wait until they pass, add those
four as required status checks in **Settings › Branches** (the rule for `main` › **Require
status checks to pass before merging**).
After changing a version of `yjs`, `y-protocols`, `y-indexeddb` or `fractional-indexing` in
`package.json`, run `npm install` and then `npm run vendor`, and commit `src/vendor/yjs.mjs`.

## Using the desktop app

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

## Shared scripts (writing together online)

When the web app is served by Scripto's own server, a project can be **shared online**: you send
someone a link and a password, and you both edit the same script. Changes appear for everyone as
they're committed, and anyone can keep working offline; their changes sync when they reconnect.

**You are the admin.** Only a device with the admin key can share a project and see its
password. Collaborators can edit, but can't share, change the password or stop sharing.

### Run the server on your computer

```
cd server
npx npm@11 install
```

Create `server/.dev.vars` (git ignores it) with two random secrets, for example from
`openssl rand -hex 24`:

```
ADMIN_KEY=<at least 16 characters: you type this into the app once per device>
SESSION_SECRET=<at least 32 characters: signs sign-in cookies; nobody types it>
```

Then:

```
npm run dev
```

and open `http://localhost:8787`. That one server serves the app and the shared scripts.
Over plain http it works on this computer only: sign-in cookies need https anywhere else. To
share with someone on another device, put it on Cloudflare (next section).

### Put it online (quick deploy to Cloudflare)

A manual deploy for trying it out with someone. The automatic deploy pipeline is still to come
(`docs/collaboration-design.md` §7, step 6). You need a free Cloudflare account.

Run these on your own computer, from an up-to-date `main`:

```
git checkout main && git pull
cd server
npx npm@11 install                                      # once, and after dependencies change
npx wrangler login                                      # opens a browser to sign in to Cloudflare
npx wrangler deploy --var PBKDF2_ITERATIONS:10000       # uploads the server and the app in src/
npx wrangler secret put ADMIN_KEY                       # paste a long random string
npx wrangler secret put SESSION_SECRET                  # paste a different one, 32+ characters
```

- `deploy` prints the address, `https://scripto.<your-subdomain>.workers.dev`. The first time,
  Cloudflare may ask you to pick that subdomain.
- `PBKDF2_ITERATIONS:10000` keeps password checks inside the free plan's 10 ms of CPU per
  request. On the $5/month plan, leave it out to use the full 100,000 (see the design doc, §10).
- Generate the secrets with `openssl rand -hex 24`, and keep the admin key somewhere safe: you
  type it into each of your devices once.
- To update after pulling new code, run the same `deploy` line again. Shared scripts and their
  passwords are kept.

### Share a script (admin)

1. **Once per device:** open your address with `/?admin` on the end (for example
   `https://scripto.<your-subdomain>.workers.dev/?admin`, or `http://localhost:8787/?admin`) and
   enter the admin key. It's kept in that browser only. **☰ › Remove Admin Key from
   This Device** takes it off again.
2. Open the project you want to share, then **☰ › Share Online…**. Enter your name. A password is
   generated for you: keep it or type your own (at least 10 characters).
3. Scripto uploads the project and opens the shared copy. Your local copy stays as it was.
4. Copy the **link** and the **password** and send them separately, for example the link by email and
   the password by text. Scripto keeps only a scrambled form of the password, so note it down.

### Join a script (collaborator)

Open the link. Scripto asks for your name, so others can see who's here, and the password. After
that, the script opens straight away on that browser, and it's listed in **☰ › Open Project…**
with a cloud icon. **Remove** there takes it off this browser only; it stays shared.

### How editing together works

- **Typing is private until you commit it.** What you type in a line stays on your screen until you
  press Enter or leave the field. Then it replaces that line for everyone. There's no merging
  letter by letter: **whoever commits last wins.**
- **If someone commits the line you're typing in,** your text isn't touched. The field gets a
  dashed outline and a note saying who changed it. **Enter** keeps yours (it's now the latest commit), and **Esc** or
  **Use theirs** takes theirs.
- **Adding, moving and deleting** lines, scenes, characters and so on take effect for everyone
  at once. A line someone else moves keeps any edit you commit to it.
- **Undo** (Ctrl+Z outside a text field) takes back only your own changes, even after others
  have made changes since.
- **The live indicator,** at the top of the left-hand bar, shows only in a shared script: a
  hollow green ring when you're live and saving to the shared script on your own, a solid green
  dot with a count when others are here too, amber when offline (your changes are kept and
  sync later), and red when it needs you (sign in again). When someone joins or leaves, it pulses
  and a small note beside it says so for a few seconds. Hover over it for the details.
- **Who's where:** each person gets a colour. The line or field someone is in has an outline in
  their colour with their name on it, and the sidebar shows a dot on the scene they're on.
- **The status bar** shows `Live · Dana, Gus` when connected, `Offline: changes will sync` when
  not, and `Sign in to sync` when the password has changed: click it to enter the new one.
- **Offline:** the browser keeps its own copy, so the script opens and edits work without a
  connection. Everything syncs on reconnect, and the later commit wins where two people changed
  the same line.
- **Exports, PDF, Fountain, Unreal and Download Project File** work as usual and use what's on
  your screen.
- **Save Project As…** in a shared script saves a copy in this browser; the shared script stays
  open.

### What collaborators can and can't see

Someone with the link and password gets the script itself (to read, edit, export and
download) and the names of the people in it. They never get the admin key, the server's
secrets, or the password's stored form, and every admin route refuses their session. The
admin key lives only in the browsers you entered it in. Use **Remove Admin Key from This
Device** on a computer you share. The page only runs the app's own files, and text from a script
always reaches the screen as text, so nothing a collaborator types can run as code in your
browser. `npm run security` and the server tests check all of this on every pull request.

Anyone with the link and password can also change or delete what's in the script. If that
happens, **Sharing Settings… › Daily snapshots** brings back an earlier version.

### Admin tools

On a device with the admin key, the ☰ menu has:

- **Shared Scripts…**: every script you've shared, with who's in it now and when it last
  changed. Click one to open it (no password needed with the admin key), or copy its link.
- **Sharing Settings…** (with a shared script open):
  - **Link**, to copy again.
  - **Password**: set a new one, or generate one. Everyone is signed out at once and sees
    "Sign in again"; send them the new password. Their edits so far are kept. The old password
    can't be shown, because Scripto keeps only a scrambled form of it.
  - **Activity**: who joined and when they left, with how long they stayed and how many changes
    they made; wrong passwords (one line per 15-minute window) and sign-in pauses; and your own
    password changes, restores and download setting. Kept 30 days, at most 2,000 entries per
    script, and only you can see it. It stays well inside Cloudflare's free plan: a visit is two
    storage writes, whatever is typed during it.
  - **Daily snapshots**: one a day while the script changes, kept 30 days, plus the one from when
    it was shared. **Restore** brings one back for everyone at once, after saving the current
    version as a snapshot, so a restore can itself be undone.
  - **Stop sharing**: deletes the script from the server. Everyone keeps what their browser has
    as an ordinary local project.

Everything is also in the server's API, with the admin key as `Authorization: Bearer <key>`;
`docs/collaboration-design.md` §4 lists the routes. For example:

```
curl https://scripto.<your-subdomain>.workers.dev/api/scripts -H "Authorization: Bearer <admin key>"
```

## Sending a project file

Without the server, a project is one `.scripto` file, so send it like any attachment.

- **Sending from the iPad web app:** ☰ › **Share Project File…**, then pick Mail, Messages or
  AirDrop. In a desktop browser the menu also has **Download Project File**; attach that file.
- **Sending from the desktop app:** **File › Save Project As…** writes the file wherever you like;
  attach it from there. Keep working in the saved copy, or in the original: both are complete.
- **Opening one you received, on an iPad:** save the attachment to Files, then in Scripto choose
  ☰ › **Open Project…** › **Import a .scripto file…**. If you already have a project with that name,
  Scripto asks whether to replace it with the new copy or keep both.
- **Opening one on the desktop:** **File › Open Project…**.

Sending a file sends a copy. Edits don't sync, so take turns: one person edits, then sends the file
back. To edit together, use a shared script (above).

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
<<<<<<< HEAD

## Layout

- `main.js`: window, menu, file dialogs, saving and export
- `preload.js`: the small API the page uses to talk to `main.js`
- `src/js/platform-web.js`: the same API for the web app, on browser storage;
  `src/sw.js` and `src/manifest.webmanifest` make it installable and offline
- `scripts/`: `serve-web.mjs` (`npm run web`), and `make-icons.py`, which builds `src/icons/` and
  `build/icon.png` (the desktop icon) from `build/icon-source.png`. To change the icon, replace that
  file and run `npm run icons`
- `unreal/`: the Unreal Editor Python importer for **Export Episode for Unreal**
- `src/`: the page (no framework): `js/store.js` holds state, undo and autosave;
  `js/unreal.js` parses the `[actor:…]` cues and builds the Unreal export;
  `js/subtitles.js` times the dialogue for the `.srt` export;
  `js/views/` has the Series, Characters, Locations and script screens
=======
>>>>>>> 1799d1269ac4c3cf516d6e143f557fc1b3c29096

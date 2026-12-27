# Scripto online: collaborative scripts

Status: proposal, not built. Based on `main` at `9661e14`.

The goal: you share a script from the web app, send someone a link, and they open it with a
password. You can both work on it at the same time and see each other's edits as they happen. Or
either of you can work on it later, including offline, and the changes merge when you reconnect.

---

## 1. Where the web app is today

- **Hosting:** static files from `src/` on GitHub Pages (`.github/workflows/pages.yml`), with a
  service worker (`src/sw.js`) for offline use. There's no server.
- **Storage:** `src/js/platform-web.js` keeps each project as one JSON string in
  `localStorage`. Sharing means sending a copy of the file, and edits don't sync.
- **Editing:** views change `state.project` in place through two functions in `store.js`. There
  are about 50 calls across `views/` and `sidebar.js`:
  - `commit(fn)` for structural changes (add a line, move a scene). It saves a snapshot for undo,
    then re-renders.
  - `edit(fn)` for typing in a text field. It doesn't re-render.

  Either one schedules a save of the **whole project**.
- **Undo** (`store.js`) keeps up to 100 snapshots of the whole project as JSON, and undoing
  restores one.
- **Rendering** (`app.js` `renderAll`) rebuilds the editor and puts focus back by `data-fkey`,
  with the caret at the **same character offsets** as before.

Three of these break once two people edit the same script:

1. **Whole-project saves overwrite each other.** Each person would save a full copy, and the
   last save wins.
2. **Undo would undo other people's work.** Restoring a snapshot also throws away everything a
   collaborator did since it was taken.
3. **Remote changes would land in the middle of typing.** Each keystroke goes into
   `state.project` through `edit()`, and a re-render rebuilds the field being typed in. A remote
   change arriving mid-sentence would overwrite the sentence, and the rebuild would drop the
   textarea's own undo history and interrupt input that is still being composed (accented
   characters, or Asian languages).

---

## 2. Design at a glance

```
 Browser A                         Cloudflare                          Browser B
 ─────────                         ──────────                          ─────────
 views → commit()/edit()           Worker  (routes, password, cookie)  views → commit()/edit()
   │                                  │                                  │
 state.project ⇄ Y.Doc ── WebSocket ─▶ ScriptRoom Durable Object ◀── ⇄ Y.Doc ⇄ state.project
   │                                  │   one per shared script          │
 IndexedDB (offline copy)            SQLite: Yjs updates, snapshots    IndexedDB
```

Main decisions:

1. **Collaboration works a line at a time.** What you type stays on your screen until you
   commit it: press Enter, or leave the field. Then it replaces the line for everyone, and the
   latest commit wins. Nobody sees anyone else's half-typed words, and no edit needs approval.
   It's first come, first served.
2. **Yjs** for sync. Yjs is a widely used CRDT library: it merges concurrent changes without a
   central authority. Here it merges which lines exist, their order and their committed text,
   and commits made offline merge when
   the person reconnects.
3. **The views don't change.** `state.project` stays plain JS objects. A new layer under
   `commit()`/`edit()` turns each change into Yjs operations, and turns remote operations back
   into changes to `state.project`.
4. **One Durable Object per shared script.** It holds the script's Yjs state, its password hash
   and its connected users, and relays edits between them.
5. **The link plus a password, handed out by the admin.** The link carries a long random ID,
   and the password unlocks it. There is one **admin**, you, identified by the **admin key**.
   Only the admin can create shared scripts, see or change their passwords, get their links,
   and stop sharing. Everyone else is a collaborator: they can edit and comment on a script they
   were given, and nothing more (§4).
6. **One origin.** The Worker serves the web app as well as the API, so cookies and WebSockets
   are same-origin. GitHub Pages can keep serving the solo version, or be retired.
7. **The web app only, for now.** Solo projects keep working exactly as today. The desktop app
   can join shared scripts later (§9).

---

## 3. The shared document (Yjs mapping)

### Shape

Every collection becomes a **`Y.Map` keyed by id**, rather than a `Y.Array`. Each item holds a
fractional position string `pos`, and order comes from sorting by `pos`.

```
Y.Doc
├─ meta        Y.Map    { app, version, schema: 1 }
├─ series      Y.Map    { title: T, logline: T, background: T, notes: T,
│                         timeline: Y.Map<id, Y.Map{ pos, when: T, title: T, text: T }> }
├─ characters  Y.Map<id, Y.Map{ pos, name: T, actor: T, description: T,
│                               traits: Y.Array<string>, color }>
├─ locations   Y.Map<id, Y.Map{ pos, name: T, description: T,
│                               assets: Y.Map<id, Y.Map{ pos, name: T, note: T }> }>
├─ episodes    Y.Map<id, Y.Map{ pos, title: T, synopsis: T,
│                               scenes: Y.Map<id, Y.Map{ pos, heading: T, locationId,
│                                 lines: Y.Map<id, Y.Map{ pos, type, characterId, text: T }> }> }>
└─ unreal      Y.Map    the Unreal mapping block, field by field

T = a text register: Y.Map<clientId, { v: text, at: commit time }>
```

**Text registers.** Each text field holds the latest commit from each copy that has committed to
it, and its value is the one with the latest time. Yjs alone would settle two conflicting commits
made at the same time (or while one person was offline) by client id, which is arbitrary. The
register makes "the last Enter wins" true even then. Two rules keep it sensible:

- A commit is timed after every commit it has already seen for that field. Someone whose clock
  is behind still wins when they commit after seeing someone else's text.
- Committing deletes the entries it beats, so a register normally holds one entry.

Commit times come from the device clock plus an offset the server sends on connect (step 2), so
a badly set clock can't make one person win every unseen conflict. An offline device uses the
last offset it had.

Why a map keyed by id, not an array:

- **Moving merges cleanly.** Moving a line (Alt+↑/↓) or a scene only changes its `pos`. Yjs
  arrays have no move, only delete and re-insert, so a move would lose edits a collaborator made
  to the line while it moved.
- **Ids already exist.** Every Scripto object has a stable `uid()`.

`pos` is a fractional index: a string that sorts between its neighbours, so inserting never
renumbers the others. If two people insert at the same spot, both get the same `pos`, and the id
breaks the tie, so both lines survive in a consistent order.

### What merges how

| Edit | Result when two people do it at once |
| --- | --- |
| Committing the same text field (Enter, or leaving the field) | The later commit wins, by commit time, even if one of them was made offline |
| Adding lines, scenes, characters | Both are kept |
| Moving items | Each item ends where its last move put it; nothing is lost |
| Changing a single value (speaker, location, colour) | The last write wins |
| Deleting something the other person is editing | The delete wins. A toast tells the other person, and **Undo** brings it back |

### The binding layer: `src/js/collab/binding.js`

- **Local → shared.** After `commit()` or `edit()` runs, the binding compares `state.project`
  with the document by id, inside one Yjs transaction tagged as local:
  - It adds, removes and repositions items, and sets changed values.
  - For a text field that changed, it writes a commit to that field's register.
  - It runs on **commits** only: `commit()`, Enter, and leaving a field. In a shared script,
    `edit()` no longer writes each keystroke into `state.project`. The typing stays in the
    textarea until it's committed.
- **Shared → local.** `observeDeep` on the document patches the same objects in `state.project`
  in place, runs `normalize()` on the affected part, and re-renders. Patching in place matters,
  because the views hold references to those objects.
- It's pure JS with no DOM, so it's tested with `node --test` by running two documents side by
  side.

### Undo

In a shared script, undo uses Yjs's `Y.UndoManager`, scoped to **local** changes only. So undo
reverses only your own edits, even after your collaborator has made changes. Solo projects keep
today's snapshot undo.

### Drafts and commits

- **Typing is a draft.** While you're in a field, what you type exists only in that field on your
  screen. Others see the line as it was last committed, and presence shows that you're editing
  it (step 4).
- **Committing** happens on Enter in a line (as now, Enter in an existing line moves on to the
  next one), on leaving any field, and on closing or hiding the tab. Committing writes the field
  to the shared document, so it replaces the line for everyone.
- **When someone else commits the line you're drafting,** your field isn't touched: you keep
  your draft. The field gets a dashed outline and a note, "Someone else changed this line",
  with **Use theirs (Esc)**. Step 4 puts the person's name in it. Escape drops your draft and
  takes their version. Enter commits yours, and as the later commit it replaces theirs.
- **Re-rendering** keeps the focused field. The views re-render as usual, then the person's own
  element, with its draft, caret and selection, goes back in place of the fresh one. Remote
  changes elsewhere (new lines, reordering, other lines' text) show as usual. One known limit:
  the element leaves the page for a moment, so an IME composition in progress (Japanese, Chinese
  and so on) is interrupted by a remote change.
- **Starting offline:** a browser that has opened shared scripts before opens them from its own
  copy even when the server can't be reached, and syncs once it can.

---

## 4. Server: Cloudflare Workers + Durable Objects

### Layout

```
server/
  wrangler.jsonc          Worker, ScriptRoom Durable Object (SQLite), static assets from ../src
  src/worker.js           routes, admin key, password login, session cookie, WebSocket hand-off
  src/script-room.js      the Durable Object: Yjs state, sync protocol, presence, rate limits
  src/auth.js             password hashing and session tokens (WebCrypto)
  test/                   @cloudflare/vitest-pool-workers: real Workers runtime, locally
```

### Routes

| Route | Who | Does |
| --- | --- | --- |
| `GET /`, `/s/:id` | anyone | the web app. `/s/:id` redirects to `/?s=:id`, which opens the password screen for that script. The app's relative paths keep working that way |
| `GET /api/time` | anyone | the server's clock. Every API response also carries it in `X-Server-Time`, for commit times |
| `POST /api/scripts` | admin key | create a shared script from a Yjs update (base64url) and a password. Returns the id and link |
| `GET /api/scripts` | admin key | the admin's list of shared scripts: title, link, created, last edited, who's connected |
| `POST /api/s/:id/login` | anyone | check the password. On success, set a session cookie for this script |
| `GET /api/s/:id/session` | session cookie | whether the session is still good (so the app knows whether to ask for the password) |
| `POST /api/s/:id/logout` | anyone | clear the session cookie |
| `GET /api/s/:id/ws` | session cookie | WebSocket: Yjs sync, plus presence (who's here, what they're on) |
| `GET /api/s/:id/export` | session cookie or admin key | the current script as a `.scripto` file, unless the admin turned downloads off |
| `GET /api/s/:id/status` | admin key | title, created, last edited, connected count and names, download setting |
| `POST /api/s/:id/password` | admin key | change the password, which signs everyone out |
| `POST /api/s/:id/settings` | admin key | `{ allowDownload }` |
| `GET /api/s/:id/snapshots` | admin key | the snapshot list |
| `GET /api/s/:id/activity` | admin key | the activity log, newest first (`?limit=`, at most 500) |
| `POST /api/s/:id/restore` | admin key | `{ snapshot }`: bring one back, live, keeping the state just before as a new snapshot |
| `DELETE /api/s/:id` | admin key | stop sharing: delete the script on the server |

WebSocket close codes the app acts on: `4001` the password changed (sign in again), `4002` the
script is no longer shared, `4009` a change was too large.

Only the admin can list scripts. Everyone else can reach a script only with its id.

### ScriptRoom (one Durable Object per script)

- **Storage:** the Durable Object's SQLite database holds the password hash, its version, the
  Yjs updates received since the last compaction, and compacted snapshots. After about 500
  updates, or when the last person leaves, it merges them into one snapshot. Scripts are text,
  so a busy script stays well under a megabyte.
- **Sync:** the standard `y-protocols` sync and awareness messages over WebSockets, using the
  WebSocket Hibernation API. The object sleeps between messages, so idle open tabs cost almost
  nothing. Cloudflare maintains `y-partyserver`, which does this on Durable Objects. Step 2 picks
  between using it and a small handler written directly on `y-protocols` (about 200 lines).
- **A safety net:** once a day, while there are changes, it saves a plain `.scripto` JSON
  snapshot and keeps 30 days of them. The admin can restore one. This guards against a bug or a
  bad merge wiping work, which matters more than usual while sync is new.

### Passwords and sessions

- **One password per script,** chosen by the admin when sharing. At least 10 characters, with
  one generated by default.
- **Hashing:** PBKDF2-SHA-256 with a per-script random salt, through WebCrypto. The iteration
  count is set by `PBKDF2_ITERATIONS` (at most 100,000, the Workers limit) and stored with each
  hash, so it can change later without breaking existing passwords. **Measured in step 2:**
  100,000 rounds took about 40 ms locally. That's likely over the free plan's 10 ms CPU limit
  per request, so on the free plan logins would probably fail at that setting. The choice is
  in §10.
- **Rate limit:** the Durable Object counts failed logins per script: 10 per 15 minutes, then
  attempts are refused until the window passes. The random id is long enough (128 bits) that
  guessing ids is pointless, so the password is the only thing to attack.
- **Session cookie:** a token signed with HMAC holding the script id, an expiry (30 days) and the
  password version. It's set as an `HttpOnly`, `Secure`, `SameSite=Strict` cookie scoped to
  `/api/s/<id>/`. Changing the password bumps the version, which invalidates every session for
  that script.
- **The admin key** is a long random secret stored as a Worker secret. The web app asks for it
  once per device, the first time you use **Share online…**, and keeps it in that browser.
  Collaborators never see it. Losing it means setting a new one with `wrangler secret put`.
- **What collaborators can and can't do:**

  | | Admin | Collaborator |
  | --- | --- | --- |
  | Edit the script, comment | ✓ | ✓ |
  | Download a copy, export PDF, Fountain, Unreal | ✓ | ✓, unless the admin turns it off for that script |
  | Create a shared script | ✓ | |
  | See the link or password in the app, or change the password | ✓ | |
  | Restore a snapshot, stop sharing, list shared scripts | ✓ | |

  Collaborators can still make **local** projects in their own browser, as anyone can with the
  web app today. Those never reach the server.
- **What the admin role can't prevent:** a collaborator knows the link and password they were
  sent, so they could pass them on. Changing the password signs everyone out and stops that. Per-
  person invites (§9) would make it possible to remove one person.
- **What this doesn't protect against:** anyone with the link and the password has full edit
  access, and edits aren't attributed beyond a display name. The script is stored unencrypted on
  Cloudflare, protected by its access controls but readable by Cloudflare. End-to-end encryption
  is possible later, but it would complicate compaction and recovery, so it's out of scope for now.

---

## 5. The web app

### Sharing (admin)

**☰ › Share online…** on an open project:

1. The first time on this device, it asks for the admin key.
2. It shows a password field, with a generated password you can change.
3. It uploads the project and opens it as the **online** copy. The local copy stays, unchanged.
4. It shows the link with **Copy** and **Share…** (the share sheet on the iPad). You send the
   password separately.

Online projects appear in **Open Project** with a cloud mark, next to local ones.

### Joining (guest)

Opening `https://<host>/s/<id>` shows a password screen, then the script. Collaborators don't
see **Share online…** or **Sharing settings…** at all. The first time, it
also asks "Your name" so others can see who's here. The name is stored in that browser and
isn't checked by the server. After that, the script is in the guest's project list.

### Working

- **Status bar:** `Live · Dana, Gus` when connected, or `Offline: changes will sync` when not.
  The save indicator shows "synced" in place of "saved".
- **Presence:** each person gets a colour. The line or field someone is editing has a thin
  outline in their colour with their name, and the sidebar shows a dot on the scene they're in.
- **Offline:** `y-indexeddb` keeps the shared document in the browser. Edits made offline are kept
  there and sent on reconnect. With the service worker already in place, the app opens offline too.
- **Export, PDF, Fountain and Unreal** work as now, from `state.project`.
- **Download a copy** saves the current state as a normal `.scripto` file at any time.

### Comments

A **Comments** panel on the right of the script, opened with a button in the episode header (or
Ctrl+Alt+M), for suggestions and discussion. Everyone in the script sees comments appear, change
and resolve as they happen. Comments are only talk: edits never wait for approval, and anyone
who wants a change makes it.

- **Comment on a line:** put the caret in a line, or select some words in it, and choose
  **Comment**. The comment is attached to the line and quotes the selected words, if any. The
  line gets a comment badge in the margin, and the quoted words are highlighted while they're
  still in the line.
- **Threads:** replies under each comment, then **Resolve**, which hides the thread from the open
  list. Resolved threads can be shown and reopened.
- **The panel** lists the threads in the current episode in script order, with the author's
  name and colour and how long ago. Clicking one jumps to its line. Filter: open or resolved.
- **Who can do what:** everyone can comment, reply and resolve. Collaborators can edit or
  delete only their own comments. The admin can delete any.

How it's stored:

- A separate top-level `doc.getMap('comments')`, next to the project, not inside it. Comments
  are never part of `state.project`, so they stay out of `.scripto` downloads and every export.
- Each thread is a `Y.Map`: `lineId`, the quoted words (`quote`, optional), author name and
  colour, created time, `resolved`, and `replies`, a list of `{ id, author, text, at }`.
- The author is the display name from the join screen, so it's a label, not proof of identity,
  as with presence.
- **A comment on a deleted line** isn't lost. It moves to an "On deleted lines" group at the end
  of the panel, where it can be resolved or deleted. Undoing the delete reattaches it.

### Admin tools

**☰ › Sharing settings…** on an online project (admin key on this device): change the password,
copy the link again, restore a daily snapshot, or stop sharing. Stopping deletes the script from
the server, after asking. Everyone keeps whatever their browser already has, as a local project.

**☰ › Shared Scripts…** lists every shared script, with who's connected; the admin opens any of
them with the admin key, no password (`POST /api/s/:id/login` with the admin key). The server's
"turn downloads off" setting has no switch in the app: a collaborator's browser holds the whole
script anyway, so it would only look like protection.

### Dependencies

The app is plain ES modules with no build step. `yjs`, `y-protocols` and `y-indexeddb` get
bundled into one pinned file, `src/vendor/yjs.mjs`, by a small `npm run vendor` (esbuild). That
file is committed and listed in `sw.js`. Loading from a CDN would break offline use and pull code
from a third party at runtime.

---

## 6. Changes by file

| File | Change |
| --- | --- |
| `src/js/collab/binding.js` (new) | `state.project` ⇄ `Y.Doc`, fractional positions, text diffs. Pure, tested in Node |
| `src/js/collab/session.js` (new) | WebSocket provider, IndexedDB, presence, connection status |
| `src/js/collab/ui.js` (new) | Share, join, password and sharing-settings dialogs; presence outlines |
| `src/js/collab/comments.js` (new) | The comments map: threads, replies, resolve. Pure, tested in Node |
| `src/js/views/comments.js` (new) | The Comments panel and line badges |
| `src/js/store.js` | `commit()`/`edit()` notify the binding. In a shared script, undo/redo go to `Y.UndoManager` and autosave is skipped |
| `src/js/app.js` | `renderAll` skips the focused field for remote changes. Opens `/s/:id` links |
| `src/js/platform-web.js` | Online projects in the project list; Share online and Sharing settings in the ☰ menu |
| `src/sw.js` | Cache `vendor/yjs.mjs` and the collab modules. Never cache `/api/` |
| `server/` (new) | Worker, Durable Object, auth, tests |
| `.github/workflows/` | Add a deploy to Cloudflare. GitHub Pages stays or goes (§10) |

---

## 7. Build order (one PR each)

1. **Binding, no server.** `binding.js` and the vendored Yjs bundle, with Node tests. The tests
   run two documents through commits to the same line (the later one wins, even offline and with
   a wrong clock), adding, moving, deleting while the other edits, and offline edits merging
   later. This is the riskiest part, and it can be proven
   without any infrastructure.
2. **Server.** Worker, ScriptRoom, admin key, password login, cookie, sync over WebSocket,
   compaction, daily snapshots, rate limit. Tested locally with `wrangler dev` and the Workers
   test pool. This PR also measures the PBKDF2 cost.
3. **Client, live.** Share and join flows, live sync, drafts and commits ("Gus changed this
   line"), per-person undo, offline copies in IndexedDB.
4. **Presence and admin tools.** Names and colours, outlines, status bar, change password,
   restore a snapshot, stop sharing, the admin's list of shared scripts.
5. **Comments.** The panel, line badges, threads, resolve, and the comments map in the
   document.
6. **Deploy.** Serve the app from the Worker, set up the Cloudflare deploy workflow and secrets,
   and decide what happens to GitHub Pages.

After step 3 it's usable by two people. Steps 4–6 make it comfortable and permanent. Step 6
can move earlier if you'd rather use it for real sooner.

---

## 8. Testing

- **Binding (step 1):** in Node, two or three documents exchange updates in different orders,
  with network partitions and a wrong clock simulated. Every test checks that all copies end with the same project
  JSON, and that no line is lost or duplicated.
- **Server (step 2):** Workers runtime tests for every route, including:
  - a wrong password, the rate limit, an expired or old-version cookie, and a missing or wrong
    admin key on every admin route;
  - a WebSocket refused without a cookie;
  - compaction and restore.
- **End to end (step 3 on):** Playwright with two browser contexts against `wrangler dev`. It
  checks that typing stays private until Enter, that the later commit to a line wins, the "changed
  this line" note while drafting, offline edits merging, and undo touching only your own edits.

---

## 9. Later

- **Desktop app joins shared scripts:** the same client modules in Electron, with the session
  cookie kept by the app.
- **Named people instead of one password:** invite links per person, so access can be revoked
  for one person and edits are attributed.
- **Version history:** browse the daily snapshots, and compare two of them.

---

## 10. Open questions

- **Free or paid Workers plan?** Free should cover a few people, but its 10 ms CPU limit per
  request caps how strong password hashing can be. 100,000 rounds took about 40 ms locally, so
  the free plan would need around 10,000 rounds. The rate limit and the 128-bit link make
  guessing online hopeless either way. The round count only matters if the stored hashes ever
  leaked, so a long generated password matters more than the count. The paid plan is $5/month
  and allows the full 100,000.
- **Domain:** a `*.workers.dev` address works with no setup. A custom domain needs one you own
  added to Cloudflare.
- **GitHub Pages:** keep it for the solo version, or have the Worker serve everything and retire
  it?
- **The admin key on more than one device?** It's per browser, so your Mac and iPad each need it
  entered once. Anyone you give it to becomes an admin and can create shared scripts on your
  account.

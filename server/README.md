# Scripto online: the server

A Cloudflare Worker that serves the web app (from `../src`) and the collaboration API. Each
shared script lives in its own Durable Object. See `docs/collaboration-design.md`, section 4, for
the design and the list of routes.

## Set up

```
cd server
npx npm@11 install
```

Use npm 11 (`npx npm@11`). npm 10 fails here with "Cannot read properties of null (reading
'edgesOut')", a bug in how it resolves Vitest 4's optional peer dependencies. npm 11 also
asks before running packages' install scripts. None are needed here: esbuild and workerd get
their binaries from platform packages.

## Run it locally

Create `server/.dev.vars` (git ignores it):

```
ADMIN_KEY=<any random string, at least 16 characters>
SESSION_SECRET=<any random string, at least 32 characters>
```

`openssl rand -hex 24` makes a good one. Then:

```
npm run dev        # http://localhost:8787
```

The app is at `/`. To share scripts from it, open `/?admin` once and enter `ADMIN_KEY`; the root
README explains sharing and joining. API calls take the admin key in an
`Authorization: Bearer …` header.

## Test

```
npm test           # Vitest inside the Workers runtime (workerd), with real Durable Objects
npm run e2e        # two real browsers against a local server; needs Playwright with Chromium
```

The tests share scripts, sign in, sync two clients over WebSockets, and check:
- presence, eviction and compaction;
- password changes, downloads turned off, stopping sharing;
- snapshots and restore;
- the rate limit;
- cross-site refusals.

The project's own tests (`npm test` in the repository root) cover the sync layer.

## Secrets in production

Never in `wrangler.jsonc`. Deploying comes in step 6:

```
npx wrangler secret put ADMIN_KEY
npx wrangler secret put SESSION_SECRET
```

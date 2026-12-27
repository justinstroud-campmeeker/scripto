import { SELF, runDurableObjectAlarm, evictDurableObject, env } from 'cloudflare:test';
import { describe, it, expect, afterEach } from 'vitest';
import * as Y from '../../src/vendor/yjs.mjs';
import { seedDoc, readProject, ProjectBinding } from '../../src/js/collab/binding.js';
import { toBase64url, hashPassword, verifyPassword } from '../src/auth.js';

const { syncProtocol, awarenessProtocol, encoding, decoding } = Y;

const BASE = 'https://scripto.example';
const ADMIN = { Authorization: 'Bearer test-admin-key-0123456789' };
const PASSWORD = 'microwave-47-minutes';

function sampleProject(title = 'The Break Room') {
  return {
    app: 'scripto',
    version: 1,
    series: { title, logline: '', background: '', notes: '', timeline: [] },
    characters: [{ id: 'dana', name: 'Dana', actor: '', description: '', traits: [], color: '#e5c07b' }],
    locations: [],
    episodes: [
      {
        id: 'ep1',
        title: 'The Microwave',
        synopsis: '',
        scenes: [
          {
            id: 's1',
            heading: 'INT. BREAK ROOM – DAY',
            locationId: null,
            lines: [
              { id: 'l1', type: 'direction', text: 'DANA stares at the microwave.' },
              { id: 'l2', type: 'dialogue', characterId: 'dana', text: 'Who puts a burrito in for forty-seven minutes?' },
            ],
          },
        ],
      },
    ],
    unreal: { fps: 24, contentPath: '/Game/Scripto', characters: {}, locations: {}, animations: [], actors: [] },
  };
}

function projectUpdate(project = sampleProject()) {
  const doc = new Y.Doc();
  seedDoc(doc, project);
  return toBase64url(Y.encodeStateAsUpdate(doc));
}

const api = (path, init = {}) => SELF.fetch(`${BASE}${path}`, init);
const post = (path, body, headers = {}) =>
  api(path, { method: 'POST', headers: { 'Content-Type': 'application/json', Origin: BASE, ...headers }, body: JSON.stringify(body) });

async function share(project = sampleProject(), password = PASSWORD) {
  const res = await post('/api/scripts', { password, update: projectUpdate(project) }, ADMIN);
  expect(res.status).toBe(201);
  return (await res.json()).id;
}

async function signIn(id, password = PASSWORD) {
  const res = await post(`/api/s/${id}/login`, { password });
  expect(res.status).toBe(200);
  return cookieFrom(res);
}

const cookieFrom = (res) => res.headers.get('Set-Cookie').split(';')[0];

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

const waitFor = async (check, what = 'condition', ms = 3000) => {
  const end = Date.now() + ms;
  while (!(await check())) {
    if (Date.now() > end) throw new Error(`Timed out waiting for ${what}`);
    await new Promise((r) => setTimeout(r, 10));
  }
};

/** A browser stand-in: a Y.Doc and a live project kept in step over the WebSocket. */
class Client {
  static async connect(id, cookie, name = 'Someone') {
    const res = await api(`/api/s/${id}/ws`, { headers: { Upgrade: 'websocket', Origin: BASE, Cookie: cookie } });
    expect(res.status).toBe(101);
    return new Client(res.webSocket, name);
  }

  constructor(ws, name) {
    this.ws = ws;
    this.doc = new Y.Doc();
    this.project = {};
    this.binding = new ProjectBinding(this.doc, this.project);
    this.awareness = new awarenessProtocol.Awareness(this.doc);
    this.others = new Map();
    this.synced = false;
    this.closed = null;
    ws.accept();
    // Messages are handled one at a time, in order. The test runtime delivers binary
    // messages to this end as Blobs, where a browser would use ArrayBuffers.
    let queue = Promise.resolve();
    ws.addEventListener('message', (e) => {
      queue = queue.then(async () => {
        const data = typeof e.data.arrayBuffer === 'function' ? await e.data.arrayBuffer() : e.data;
        this.receive(new Uint8Array(data));
      });
    });
    ws.addEventListener('close', (e) => (this.closed = e.code));
    this.doc.on('update', (update, origin) => {
      if (origin !== this) this.send(0, (enc) => syncProtocol.writeUpdate(enc, update));
    });
    this.send(0, (enc) => syncProtocol.writeSyncStep1(enc, this.doc));
    this.awareness.setLocalState({ user: { name } });
    this.send(1, (enc) => encoding.writeVarUint8Array(enc, awarenessProtocol.encodeAwarenessUpdate(this.awareness, [this.doc.clientID])));
  }

  send(type, write) {
    if (this.closed !== null) return;
    const enc = encoding.createEncoder();
    encoding.writeVarUint(enc, type);
    write(enc);
    this.ws.send(encoding.toUint8Array(enc));
  }

  receive(data) {
    const dec = decoding.createDecoder(data);
    const type = decoding.readVarUint(dec);
    if (type === 0) {
      const enc = encoding.createEncoder();
      encoding.writeVarUint(enc, 0);
      const kind = syncProtocol.readSyncMessage(dec, enc, this.doc, this);
      if (kind === syncProtocol.messageYjsSyncStep2) this.synced = true;
      if (encoding.length(enc) > 1) this.ws.send(encoding.toUint8Array(enc));
    } else if (type === 1) {
      const update = decoding.readVarUint8Array(dec);
      const other = new awarenessProtocol.Awareness(new Y.Doc());
      awarenessProtocol.applyAwarenessUpdate(other, update, 'server');
      // Read the entries directly, so removals (state null) are seen too.
      const d = decoding.createDecoder(update);
      const n = decoding.readVarUint(d);
      for (let i = 0; i < n; i++) {
        const clientID = decoding.readVarUint(d);
        decoding.readVarUint(d);
        const state = JSON.parse(decoding.readVarString(d));
        if (state === null) this.others.delete(clientID);
        else this.others.set(clientID, state);
      }
      other.destroy();
    }
  }

  commit(fn) {
    fn(this.project);
    this.binding.pushLocal();
  }

  close() {
    this.awareness.destroy();
    if (this.closed === null) this.ws.close(1000, 'done');
  }
}

const clients = [];
async function connect(...args) {
  const c = await Client.connect(...args);
  clients.push(c);
  await waitFor(() => c.synced, 'the first sync');
  return c;
}

afterEach(() => {
  for (const c of clients.splice(0)) c.close();
});

const lineText = (c, i) => c.project.episodes[0].scenes[0].lines[i].text;

// ------------------------------------------------------------------ tests --

describe('creating a shared script', () => {
  it('needs the admin key', async () => {
    const body = { password: PASSWORD, update: projectUpdate() };
    expect((await post('/api/scripts', body)).status).toBe(401);
    expect((await post('/api/scripts', body, { Authorization: 'Bearer not-the-admin-key-at-all' })).status).toBe(401);
    expect((await api('/api/scripts')).status).toBe(401);
  });

  it('checks the password and the project', async () => {
    expect((await post('/api/scripts', { password: 'short', update: projectUpdate() }, ADMIN)).status).toBe(400);
    expect((await post('/api/scripts', { password: PASSWORD, update: '' }, ADMIN)).status).toBe(400);
    const doc = new Y.Doc();
    doc.getMap('meta').set('app', 'something else');
    const notScripto = toBase64url(Y.encodeStateAsUpdate(doc));
    expect((await post('/api/scripts', { password: PASSWORD, update: notScripto }, ADMIN)).status).toBe(400);
  });

  it('returns a link, and the admin can list it', async () => {
    const res = await post('/api/scripts', { password: PASSWORD, update: projectUpdate(sampleProject('Listed Show')) }, ADMIN);
    expect(res.status).toBe(201);
    const { id, url } = await res.json();
    expect(id).toMatch(/^[A-Za-z0-9_-]{22}$/);
    expect(url).toBe(`${BASE}/s/${id}`);
    const list = await (await api('/api/scripts', { headers: ADMIN })).json();
    const entry = list.scripts.find((s) => s.id === id);
    expect(entry).toMatchObject({ title: 'Listed Show', url, connected: 0 });
  });

  it('a share link opens the app on that script', async () => {
    const id = await share();
    const res = await api(`/s/${id}`, { redirect: 'manual' });
    expect(res.status).toBe(302);
    expect(res.headers.get('Location')).toBe(`${BASE}/?s=${id}`);
  });
});

describe('signing in', () => {
  it('a wrong password is refused, the right one sets a strict session cookie', async () => {
    const id = await share();
    expect((await post(`/api/s/${id}/login`, { password: 'not the password' })).status).toBe(401);
    const res = await post(`/api/s/${id}/login`, { password: PASSWORD });
    expect(res.status).toBe(200);
    const header = res.headers.get('Set-Cookie');
    expect(header).toMatch(/^scripto_session=[^;]+/);
    for (const part of ['HttpOnly', 'Secure', 'SameSite=Strict', `Path=/api/s/${id}/`]) expect(header).toContain(part);
  });

  it('an unknown script id is not found, and leaves nothing behind', async () => {
    const res = await post('/api/s/AAAAAAAAAAAAAAAAAAAAAA/login', { password: PASSWORD });
    expect(res.status).toBe(404);
  });

  it('after 10 wrong passwords, even the right one is refused for a while', async () => {
    const id = await share();
    for (let i = 0; i < 10; i++) expect((await post(`/api/s/${id}/login`, { password: `wrong ${i}` })).status).toBe(401);
    const res = await post(`/api/s/${id}/login`, { password: PASSWORD });
    expect(res.status).toBe(429);
    expect(Number(res.headers.get('Retry-After'))).toBeGreaterThan(0);
  });

  it('a session is good only for its own script, and only unaltered', async () => {
    const id = await share();
    const other = await share();
    const cookie = await signIn(id);
    const ok = async (sid, c) => (await (await api(`/api/s/${sid}/session`, { headers: { Cookie: c } })).json()).ok;
    expect(await ok(id, cookie)).toBe(true);
    expect(await ok(other, cookie)).toBe(false);
    expect(await ok(id, '')).toBe(false);
    expect(await ok(id, cookie.slice(0, -2) + 'xx')).toBe(false);
  });

  it('the admin key signs in without the password, even after it changes', async () => {
    const id = await share();
    const res = await post(`/api/s/${id}/login`, {}, ADMIN);
    expect(res.status).toBe(200);
    const cookie = cookieFrom(res);
    expect((await (await api(`/api/s/${id}/session`, { headers: { Cookie: cookie } })).json()).ok).toBe(true);
    await post(`/api/s/${id}/password`, { password: 'a-brand-new-password' }, ADMIN);
    expect((await (await api(`/api/s/${id}/session`, { headers: { Cookie: cookie } })).json()).ok).toBe(false);
    const again = await post(`/api/s/${id}/login`, {}, ADMIN);
    expect((await (await api(`/api/s/${id}/session`, { headers: { Cookie: cookieFrom(again) } })).json()).ok).toBe(true);
    expect((await post(`/api/s/${id}/login`, {}, { Authorization: 'Bearer wrong-key-wrong-key-wrong' })).status).toBe(401);
    expect((await post('/api/s/AAAAAAAAAAAAAAAAAAAAAA/login', {}, ADMIN)).status).toBe(404);
  });

  it('refuses cross-site sign-ins', async () => {
    const id = await share();
    const res = await post(`/api/s/${id}/login`, { password: PASSWORD }, { Origin: 'https://evil.example' });
    expect(res.status).toBe(403);
  });
});

describe('the WebSocket', () => {
  it('needs a session, the same origin and an upgrade', async () => {
    const id = await share();
    const cookie = await signIn(id);
    const ws = (headers) => api(`/api/s/${id}/ws`, { headers });
    expect((await ws({ Upgrade: 'websocket', Origin: BASE })).status).toBe(401);
    expect((await ws({ Upgrade: 'websocket', Origin: 'https://evil.example', Cookie: cookie })).status).toBe(403);
    expect((await ws({ Upgrade: 'websocket', Cookie: cookie })).status).toBe(403);
    expect((await ws({ Origin: BASE, Cookie: cookie })).status).toBe(426);
  });

  it('someone joining gets the whole script', async () => {
    const id = await share();
    const a = await connect(id, await signIn(id));
    expect(a.project).toEqual(sampleProject());
  });

  it("two people see each other's commits, and the server keeps them", async () => {
    const id = await share();
    const a = await connect(id, await signIn(id), 'Dana');
    const b = await connect(id, await signIn(id), 'Gus');
    a.commit((p) => (p.episodes[0].scenes[0].lines[0].text = 'DANA glares at the microwave.'));
    b.commit((p) => p.episodes[0].scenes[0].lines.push({ id: 'l3', type: 'direction', text: 'GUS enters.' }));
    await waitFor(() => lineText(b, 0) === 'DANA glares at the microwave.', "a's commit at b");
    await waitFor(() => a.project.episodes[0].scenes[0].lines.length === 3, "b's line at a");
    expect(readProject(a.doc)).toEqual(readProject(b.doc));
    const exported = await (await api(`/api/s/${id}/export`, { headers: ADMIN })).json();
    expect(exported).toEqual(readProject(a.doc));
  });

  it('the script survives the room being evicted from memory, and compaction', async () => {
    const id = await share();
    const a = await connect(id, await signIn(id));
    for (let i = 0; i < 520; i++) a.commit((p) => (p.episodes[0].scenes[0].lines[1].text = `Take ${i}`));
    const room = env.ROOMS.get(env.ROOMS.idFromName(id));
    // Wait until the server has the last take, then throw the room out of memory.
    const exported = async () => (await (await api(`/api/s/${id}/export`, { headers: ADMIN })).json()).episodes[0].scenes[0].lines[1].text;
    for (let i = 0; i < 100 && (await exported()) !== 'Take 519'; i++) await sleep(20);
    a.close();
    await evictDurableObject(room);
    // A new connection rebuilds the room from storage, which compaction has folded into one update.
    const b = await connect(id, await signIn(id));
    await waitFor(() => lineText(b, 1) === 'Take 519', 'the last take');
  });

  it("passes on who's here, and says when they leave", async () => {
    const id = await share();
    const a = await connect(id, await signIn(id), 'Dana');
    const b = await connect(id, await signIn(id), 'Gus');
    await waitFor(() => [...b.others.values()].some((s) => s.user?.name === 'Dana'), 'Dana at b');
    await waitFor(() => [...a.others.values()].some((s) => s.user?.name === 'Gus'), 'Gus at a');
    const status = await (await api(`/api/s/${id}/status`, { headers: ADMIN })).json();
    expect(status.connected).toBe(2);
    expect(status.people.sort()).toEqual(['Dana', 'Gus']);
    a.close();
    await waitFor(() => ![...b.others.values()].some((s) => s.user?.name === 'Dana'), 'Dana gone at b');
  });
});

describe('the admin', () => {
  it('changing the password disconnects everyone and ends their sessions', async () => {
    const id = await share();
    const cookie = await signIn(id);
    const a = await connect(id, cookie);
    expect((await post(`/api/s/${id}/password`, { password: 'a-brand-new-password' })).status).toBe(401);
    expect((await post(`/api/s/${id}/password`, { password: 'a-brand-new-password' }, ADMIN)).status).toBe(200);
    await waitFor(() => a.closed !== null, 'the disconnect');
    expect(a.closed).toBe(4001);
    const session = await (await api(`/api/s/${id}/session`, { headers: { Cookie: cookie } })).json();
    expect(session.ok).toBe(false);
    expect((await post(`/api/s/${id}/login`, { password: PASSWORD })).status).toBe(401);
    await signIn(id, 'a-brand-new-password');
  });

  it('can turn downloads off for collaborators', async () => {
    const id = await share();
    const cookie = await signIn(id);
    expect((await api(`/api/s/${id}/export`, { headers: { Cookie: cookie } })).status).toBe(200);
    expect((await post(`/api/s/${id}/settings`, { allowDownload: false }, ADMIN)).status).toBe(200);
    expect((await api(`/api/s/${id}/export`, { headers: { Cookie: cookie } })).status).toBe(403);
    expect((await api(`/api/s/${id}/export`, { headers: ADMIN })).status).toBe(200);
  });

  it('stopping sharing disconnects everyone and deletes the script', async () => {
    const id = await share();
    const a = await connect(id, await signIn(id));
    expect((await api(`/api/s/${id}`, { method: 'DELETE' })).status).toBe(401);
    expect((await api(`/api/s/${id}`, { method: 'DELETE', headers: ADMIN })).status).toBe(200);
    await waitFor(() => a.closed !== null, 'the disconnect');
    expect(a.closed).toBe(4002);
    expect((await post(`/api/s/${id}/login`, { password: PASSWORD })).status).toBe(404);
    const list = await (await api('/api/scripts', { headers: ADMIN })).json();
    expect(list.scripts.some((s) => s.id === id)).toBe(false);
  });

  it('keeps a snapshot from sharing and daily ones, and can restore them live', async () => {
    const id = await share();
    const a = await connect(id, await signIn(id));
    a.commit((p) => (p.episodes[0].scenes[0].lines[0].text = 'Something regrettable.'));
    const room = env.ROOMS.get(env.ROOMS.idFromName(id));
    const serverText = async () => (await (await api(`/api/s/${id}/export`, { headers: ADMIN })).json()).episodes[0].scenes[0].lines[0].text;
    for (let i = 0; i < 100 && (await serverText()) !== 'Something regrettable.'; i++) await sleep(20);
    expect(await runDurableObjectAlarm(room)).toBe(true);
    const { snapshots } = await (await api(`/api/s/${id}/snapshots`, { headers: ADMIN })).json();
    expect(snapshots.length).toBe(2);
    const original = snapshots.at(-1);
    expect((await post(`/api/s/${id}/restore`, { snapshot: original.id }, ADMIN)).status).toBe(200);
    await waitFor(() => lineText(a, 0) === 'DANA stares at the microwave.', 'the restore at a');
    const after = await (await api(`/api/s/${id}/snapshots`, { headers: ADMIN })).json();
    expect(after.snapshots.length).toBe(3); // the state just before the restore was kept too
  });

  it('admin routes refuse requests without the key', async () => {
    const id = await share();
    for (const [method, path] of [['GET', 'status'], ['GET', 'snapshots'], ['POST', 'restore'], ['POST', 'settings']]) {
      const res = await api(`/api/s/${id}/${path}`, { method, headers: { 'Content-Type': 'application/json' }, body: method === 'POST' ? '{}' : undefined });
      expect(res.status, `${method} ${path}`).toBe(401);
    }
  });
});

describe('the activity log', () => {
  const activity = async (id) => (await (await api(`/api/s/${id}/activity`, { headers: ADMIN })).json()).activity;
  const kinds = (log) => log.map((e) => `${e.kind}${e.who ? ` ${e.who}` : ''}`).reverse();

  it('records sharing, visits with their changes, wrong passwords and admin actions', async () => {
    const id = await share();
    await post(`/api/s/${id}/login`, { password: 'not-the-password' });
    await post(`/api/s/${id}/login`, { password: 'also-not-it' }); // the same window: no second line
    const gus = await connect(id, await signIn(id), 'Gus');
    gus.commit((p) => (p.episodes[0].scenes[0].lines[0].text = 'One.'));
    gus.commit((p) => (p.episodes[0].scenes[0].lines[0].text = 'Two.'));
    await waitFor(async () => kinds(await activity(id)).includes('joined Gus'), 'Gus joined');
    gus.close();
    await waitFor(async () => kinds(await activity(id)).includes('left Gus'), 'Gus left');
    const left = (await activity(id)).find((e) => e.kind === 'left');
    expect(left.detail.changes).toBe(2);
    expect(left.detail.since).toBeLessThanOrEqual(left.at);
    await post(`/api/s/${id}/settings`, { allowDownload: false }, ADMIN);
    await post(`/api/s/${id}/password`, { password: 'a-brand-new-one' }, ADMIN);
    const { snapshots } = await (await api(`/api/s/${id}/snapshots`, { headers: ADMIN })).json();
    await post(`/api/s/${id}/restore`, { snapshot: snapshots.at(-1).id }, ADMIN);
    expect(kinds(await activity(id))).toEqual(['shared', 'wrong-password', 'joined Gus', 'left Gus', 'downloads', 'password', 'restored']);
  });

  it('a quick reconnect continues the same visit', async () => {
    const id = await share();
    const cookie = await signIn(id);
    const a = await connect(id, cookie, 'Dana');
    a.commit((p) => (p.episodes[0].scenes[0].lines[0].text = 'Before.'));
    await waitFor(async () => kinds(await activity(id)).includes('joined Dana'), 'Dana joined');
    a.close();
    await waitFor(async () => kinds(await activity(id)).includes('left Dana'), 'Dana left');
    const b = await connect(id, cookie, 'Dana');
    b.commit((p) => (p.episodes[0].scenes[0].lines[0].text = 'After.'));
    await sleep(100);
    b.close();
    await waitFor(async () => (await activity(id)).find((e) => e.kind === 'left')?.detail.changes === 2, 'one visit, two changes');
    expect(kinds(await activity(id))).toEqual(['shared', 'joined Dana', 'left Dana']);
  });

  it('is for the admin only', async () => {
    const id = await share();
    const res = await api(`/api/s/${id}/activity`, { headers: { Cookie: await signIn(id) } });
    expect(res.status).toBe(401);
  });
});

describe('nothing secret leaves the server', () => {
  it('no response carries the password, its hash, or the server secrets', async () => {
    const id = await share();
    const cookie = await signIn(id);
    const asGuest = { Cookie: cookie };
    const responses = [
      await post(`/api/s/${id}/login`, { password: PASSWORD }),
      await api(`/api/s/${id}/session`, { headers: asGuest }),
      await api(`/api/s/${id}/export`, { headers: asGuest }),
      await api(`/api/s/${id}/status`, { headers: ADMIN }),
      await api(`/api/s/${id}/snapshots`, { headers: ADMIN }),
      await api(`/api/s/${id}/activity`, { headers: ADMIN }),
      await api('/api/scripts', { headers: ADMIN }),
      await post(`/api/s/${id}/settings`, { allowDownload: true }, ADMIN),
    ];
    for (const res of responses) {
      const text = `${[...res.headers].map(([k, v]) => `${k}: ${v}`).join('\n')}\n${await res.text()}`;
      for (const secret of [PASSWORD, 'pbkdf2', '"salt"', '"hash"', 'test-admin-key-0123456789', 'test-session-secret-0123456789abcdef']) {
        expect(text, `${res.url} must not contain ${secret}`).not.toContain(secret);
      }
    }
  });

  it('a collaborator\'s session opens nothing meant for the admin', async () => {
    const id = await share();
    const asGuest = { Cookie: await signIn(id), 'Content-Type': 'application/json', Origin: BASE };
    for (const [method, path] of [['GET', '/api/scripts'], ['GET', `/api/s/${id}/status`], ['GET', `/api/s/${id}/snapshots`], ['GET', `/api/s/${id}/activity`], ['POST', `/api/s/${id}/password`], ['POST', `/api/s/${id}/restore`], ['POST', `/api/s/${id}/settings`], ['DELETE', `/api/s/${id}`]]) {
      const res = await api(path, { method, headers: asGuest, body: method === 'POST' ? JSON.stringify({ password: 'taken-over-123', snapshot: 1 }) : undefined });
      expect(res.status, `${method} ${path}`).toBe(401);
    }
  });
});

describe('details', () => {
  it('every API response carries the server time', async () => {
    const res = await api('/api/time');
    const header = Number(res.headers.get('X-Server-Time'));
    expect(Math.abs(header - Date.now())).toBeLessThan(5000);
  });

  it('passwords hash and verify; how long 100,000 rounds take here', async () => {
    const record = await hashPassword('correct horse battery', 1000);
    expect(await verifyPassword('correct horse battery', record)).toBe(true);
    expect(await verifyPassword('wrong horse battery', record)).toBe(false);
    const start = Date.now();
    await hashPassword('correct horse battery', 100_000);
    console.log(`PBKDF2-SHA-256, 100,000 rounds: ${Date.now() - start} ms (local workerd, wall clock)`);
  });
});

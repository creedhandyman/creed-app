/**
 * Photos and notes on a job with a bad signal, through the real queues, store
 * and job writer, against a small pretend phone (IndexedDB, localStorage) and
 * server. "Close the app" = load every module again on the same phone.
 */
type Row = { id: string; rooms: string };
const srv = { jobs: new Map<string, Row>(), files: new Map<string, number>(), online: true, session: true, loseReply: 0, refuse: false, writes: 0, betweenReadAndWrite: null as null | (() => void), whileUploading: null as null | (() => Promise<void>) };
const down = () => { if (!srv.online) throw new TypeError("Failed to fetch"); };
const lost = () => { if (srv.loseReply > 0) { srv.loseReply--; throw new TypeError("Failed to fetch"); } };
const tick = () => new Promise((r) => setTimeout(r, 1));

jest.mock("../lib/supabase", () => {
  const from = () => {
    let patch: { rooms: string } | null = null;
    const eq: Record<string, unknown> = {};
    const b: Record<string, unknown> = {};
    const run = async () => {
      await tick(); down();
      const row = srv.session ? srv.jobs.get(String(eq.id)) : undefined;
      if (!patch) return { data: row ? [{ ...row }] : [], error: null };
      srv.betweenReadAndWrite?.(); srv.betweenReadAndWrite = null;
      const now = srv.jobs.get(String(eq.id));
      if (!now || ("rooms" in eq && eq.rooms !== now.rooms)) return { data: [], error: null };
      now.rooms = patch.rooms; srv.writes++;
      lost();
      return { data: [{ id: now.id }], error: null };
    };
    Object.assign(b, {
      select: () => b, eq: (k: string, v: unknown) => { eq[k] = v; return b; }, is: () => b,
      update: (p: { rooms: string }) => { patch = p; return b; },
      maybeSingle: async () => { const r = await run(); return { data: r.data[0] ?? null, error: null }; },
      then: (ok: (v: unknown) => unknown, bad: (e: unknown) => unknown) => run().then(ok, bad),
    });
    return b;
  };
  return {
    reportDbError: () => {},
    db: { get: async () => [] },
    supabase: {
      auth: { getSession: async () => ({ data: { session: srv.session ? { user: { id: "u1" } } : null } }), onAuthStateChange: () => {} },
      from,
      storage: { from: () => ({
        getPublicUrl: (p: string) => ({ data: { publicUrl: "https://files/" + p } }),
        remove: async (ps: string[]) => { ps.forEach((p) => srv.files.delete(p)); },
        upload: async (p: string) => {
          await tick();
          if (!srv.online) return { error: { name: "StorageUnknownError", message: "Failed to fetch" } };
          if (srv.refuse) return { error: { statusCode: "500", message: "broken" } };
          if (srv.files.has(p)) return { error: { statusCode: "409", error: "Duplicate", message: "The resource already exists" } };
          srv.files.set(p, (srv.files.get(p) || 0) + 1);
          await srv.whileUploading?.();
          if (srv.loseReply > 0) { srv.loseReply--; return { error: { name: "StorageUnknownError", message: "Load failed" } }; }
          return { error: null };
        },
      }) },
    },
  };
});

// ── The phone ──
const ls = new Map<string, string>();
const disk = new Map<string, unknown>();
let diskOk = true;
const G = globalThis as Record<string, unknown>;
G.window = Object.assign(globalThis, { addEventListener: () => {}, dispatchEvent: () => true });
G.localStorage = { getItem: (k: string) => ls.get(k) ?? null, setItem: (k: string, v: string) => { ls.set(k, v); }, removeItem: (k: string) => { ls.delete(k); }, key: () => null, length: 0 };
Object.defineProperty(globalThis, "navigator", { value: { get onLine() { return true; } }, configurable: true }); // a dead zone still says "online"
G.indexedDB = {
  open: () => {
    const req: Record<string, unknown> = {};
    const db = {
      close: () => {}, objectStoreNames: { contains: () => true },
      transaction: () => {
        const tx: Record<string, () => void> = {};
        const op = (f: () => unknown) => {
          const r: { result?: unknown; onsuccess?: () => void } = {};
          setTimeout(() => { if (!diskOk) { tx.onabort?.(); return; } r.result = f(); r.onsuccess?.(); tx.oncomplete?.(); }, 0);
          return r;
        };
        return Object.assign(tx, { objectStore: () => ({
          getAll: () => op(() => [...disk.values()].map((x) => ({ ...(x as object) }))),
          put: (x: { id: string }) => op(() => { disk.set(x.id, x); }),
          delete: (id: string) => op(() => { disk.delete(id); }),
        }) });
      },
    };
    setTimeout(() => { req.result = db; (req.onsuccess as () => void)?.(); }, 0);
    return req;
  },
};

/** Open the app: fresh modules, same phone. */
function openApp(first = "store") {
  jest.resetModules();
  /* eslint-disable @typescript-eslint/no-require-imports */
  require("../lib/" + first);
  const m = {
    store: require("../lib/store").useStore as typeof import("../lib/store").useStore,
    up: require("../lib/offline-uploads") as typeof import("../lib/offline-uploads"),
    notes: require("../lib/note-queue") as typeof import("../lib/note-queue"),
    add: require("../lib/job-photo-upload").uploadJobPhotos as typeof import("../lib/job-photo-upload").uploadJobPhotos,
    client: require("../lib/job-write-client") as typeof import("../lib/job-write-client"),
  };
  /* eslint-enable */
  m.store.setState({ jobs: [...srv.jobs.values()].map((j) => ({ ...j })) as never, loadAll: async () => {} });
  return m;
}
const job = () => JSON.parse(srv.jobs.get("j1")!.rooms) as { jobNotes?: string; photos?: { url: string; type: string }[]; other?: number };
const setJob = (d: object) => { srv.jobs.set("j1", { id: "j1", rooms: JSON.stringify(d) }); };
const pic = (name = "a.jpg") => new File(["xx"], name, { type: "image/jpeg" });

beforeEach(() => {
  ls.clear(); disk.clear(); diskOk = true;
  ls.set("c_user", JSON.stringify({ id: "u1", org_id: "o1" }));
  srv.jobs.clear(); srv.files.clear();
  Object.assign(srv, { online: true, session: true, loseReply: 0, refuse: false, writes: 0, betweenReadAndWrite: null, whileUploading: null });
  setJob({ jobNotes: "Gate 4411", photos: [], other: 1 });
  jest.spyOn(console, "warn").mockImplementation(() => {});
});
afterEach(() => { jest.restoreAllMocks(); });

test.each(["store", "note-queue", "offline-uploads", "job-write-client"])("the app starts whichever file loads first (%s)", async (f) => {
  ls.set("c_note_queue", JSON.stringify([{ qid: "1", jobId: "j1", base: "", text: "x", ts: 1, userId: "u1" }]));
  const app = openApp(f);
  await tick();
  expect(app.store.getState().pendingNotes).toBe(1);
  expect(app.store.getState().pendingWrites).toBe(1);
});

describe("photos", () => {
  it("dead zone, app closed, signal back: on the job once, with its tag", async () => {
    srv.online = false;
    let app = openApp();
    await app.add("j1", [pic(), pic()], "before");
    expect((await app.up.waitingUploads("j1")).map((w) => w.tag)).toEqual(["before", "before"]);
    app = openApp();
    srv.online = true;
    await Promise.all([app.up.flushUploads({ now: true }), app.up.flushUploads()]);
    expect(job().photos!.map((p) => p.type)).toEqual(["before", "before"]);
    expect(new Set(job().photos!.map((p) => p.url)).size).toBe(2);
    expect(srv.files.size).toBe(2);
    expect(disk.size).toBe(0);
    expect(job().other).toBe(1);
  });
  it.each([1, 2])("the answer got lost (%i times): still only once", async (n) => {
    const app = openApp();
    srv.loseReply = n; // the upload's answer, then the job write's
    await app.add("j1", [pic()], "work");
    for (let i = 0; i < 3; i++) await app.up.flushUploads({ now: true });
    expect(srv.files.size).toBe(1);
    expect(job().photos).toHaveLength(1);
    expect(disk.size).toBe(0);
  });
  it("deleted while it's going up: not on the job, no file left behind, no 'saved'", async () => {
    const app = openApp();
    let went = 0;
    srv.whileUploading = async () => { went++; await app.up.removeUpload((await app.up.waitingUploads("j1"))[0].id); };
    await app.add("j1", [pic()], "work");
    expect(went).toBe(1);
    expect(job().photos).toEqual([]);
    expect(srv.files.size).toBe(0);
    expect(app.store.getState().toast.visible).toBe(false);
  });
  it("login expired: nothing is sent or thrown away", async () => {
    srv.session = false;
    const app = openApp();
    await app.add("j1", [pic()], "work");
    expect(disk.size).toBe(1);
    expect(srv.files.size).toBe(0);
  });
  it("a server error keeps the photo", async () => {
    srv.refuse = true;
    const app = openApp();
    await app.add("j1", [pic()], "work");
    expect(await app.up.pendingUploadCount()).toBe(1);
  });
  it("the phone can't store it: goes straight up, or says it's not saved", async () => {
    diskOk = false;
    const app = openApp();
    await app.add("j1", [pic()], "after");
    expect(job().photos).toHaveLength(1);
    srv.online = false;
    await app.add("j1", [pic()], "after");
    expect(app.store.getState().toast).toMatchObject({ type: "error", visible: true });
  });
  it("another phone adds one in the same moment: both stay", async () => {
    const app = openApp();
    srv.betweenReadAndWrite = () => setJob({ ...job(), photos: [{ url: "theirs", type: "work" }] });
    await app.add("j1", [pic()], "after");
    expect(job().photos!.map((p) => p.type)).toEqual(["work", "after"]);
  });
});

describe("notes", () => {
  it("dead zone, app closed, signal back", async () => {
    srv.online = false;
    let app = openApp();
    for (const t of ["Gate 4411\nv", "Gate 4411\nvalve is stuck"]) { app.notes.queueNote("j1", t, "Gate 4411"); await app.notes.flushNotes(); }
    app = openApp();
    const [shown] = app.notes.applyNotePending([{ id: "j1", rooms: srv.jobs.get("j1")!.rooms }]);
    expect(JSON.parse(shown.rooms).jobNotes).toBe("Gate 4411\nvalve is stuck");
    srv.online = true;
    expect(await app.notes.flushNotes()).toBe(0);
    expect(job()).toMatchObject({ jobNotes: "Gate 4411\nvalve is stuck", other: 1 });
    await app.notes.flushNotes();
    expect(srv.writes).toBe(1);
  });
  it("the other phone wrote meanwhile: both are kept", async () => {
    const app = openApp();
    app.notes.queueNote("j1", "Gate 4411\nmine", "Gate 4411");
    setJob({ ...job(), jobNotes: "Gate 4411\ntheirs" });
    await app.notes.flushNotes();
    expect(job().jobNotes).toBe("Gate 4411\nmine\ntheirs");
    // I keep typing without having seen their line.
    app.notes.queueNote("j1", "Gate 4411\nmine too", "Gate 4411\nmine");
    await app.notes.flushNotes();
    expect(job().jobNotes).toBe("Gate 4411\nmine too\ntheirs");
  });
  it("the other phone writes between our read and our write", async () => {
    const app = openApp();
    srv.betweenReadAndWrite = () => setJob({ ...job(), jobNotes: "Gate 4411\ntheirs", other: 2 });
    app.notes.queueNote("j1", "Gate 4411\nmine", "Gate 4411");
    await app.notes.flushNotes();
    expect(job()).toMatchObject({ jobNotes: "Gate 4411\nmine\ntheirs", other: 2 });
  });
  it("lost answer, then more typing: no half-typed leftovers", async () => {
    const app = openApp();
    srv.loseReply = 1;
    app.notes.queueNote("j1", "Gate 4411\nval", "Gate 4411");
    expect(await app.notes.flushNotes()).toBe(1);
    app.notes.queueNote("j1", "Gate 4411\nvalve", "Gate 4411");
    await app.notes.flushNotes();
    expect(job().jobNotes).toBe("Gate 4411\nvalve");
  });
  it("typing on while a note is being sent", async () => {
    const app = openApp();
    app.notes.queueNote("j1", "a", "Gate 4411");
    const going = app.notes.flushNotes();
    await tick();
    app.notes.queueNote("j1", "ab", "Gate 4411");
    expect(await going).toBe(1);
    await app.notes.flushNotes();
    expect(job().jobNotes).toBe("ab");
  });
  it("typed back to what it was: nothing to send. Someone else's phone login: left alone", async () => {
    const app = openApp();
    app.notes.queueNote("j1", "x", "Gate 4411");
    app.notes.queueNote("j1", "Gate 4411", "x");
    expect(app.notes.notePendingCount()).toBe(0);
    app.notes.queueNote("j1", "mine", "Gate 4411");
    ls.set("c_user", JSON.stringify({ id: "u2" }));
    expect(app.notes.notePendingCount()).toBe(0);
    await app.notes.flushNotes();
    expect(job().jobNotes).toBe("Gate 4411");
  });
  it("taken back while it was being sent: taken back on the job too", async () => {
    const app = openApp();
    app.notes.queueNote("j1", "Gate 4411\noops", "Gate 4411");
    const going = app.notes.flushNotes();
    await tick();
    app.notes.queueNote("j1", "Gate 4411", "Gate 4411");
    await going;
    await app.notes.flushNotes();
    expect(job().jobNotes).toBe("Gate 4411");
    expect(app.notes.notePendingCount()).toBe(0);
  });
  it("clearing the note clears it", async () => {
    const app = openApp();
    app.notes.queueNote("j1", "", "Gate 4411");
    await app.notes.flushNotes();
    expect(job().jobNotes).toBe("");
  });
});

test("two phones save different parts of a job at the same moment", async () => {
  const app = openApp();
  srv.betweenReadAndWrite = () => setJob({ ...job(), approval: "signed" });
  expect(await app.client.patchBlob("j1", { jobNumber: "42" })).toEqual({ ok: true, changed: true });
  expect(job()).toMatchObject({ approval: "signed", jobNumber: "42", jobNotes: "Gate 4411" });
});

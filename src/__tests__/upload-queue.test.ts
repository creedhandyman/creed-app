/** The rules of the photo / receipt queue: never lost, never sent twice. */
import { createUploadQueue, MAX_QUEUE, STUCK_AFTER, type QueuedUpload, type SendResult } from "../lib/upload-queue";

function phone() {
  const disk = new Map<string, QueuedUpload>();
  const w = {
    disk, user: "ann" as string | null, online: true, diskFull: false, now: 1000, sent: [] as string[], active: 0, maxActive: 0,
    answer: (_: QueuedUpload): SendResult | Promise<SendResult> => ({ state: "done" }),
  };
  let n = 0;
  // A new queue on the same disk = the app was closed and opened again.
  const open = () => createUploadQueue({
    store: {
      all: async () => [...disk.values()].map((r) => ({ ...r })),
      put: async (r) => { if (w.diskFull) return false; disk.set(r.id, { ...r }); return true; },
      del: async (id) => { disk.delete(id); },
    },
    send: async (item) => {
      w.active++; w.maxActive = Math.max(w.maxActive, w.active);
      await new Promise((r) => setTimeout(r, 1));
      w.sent.push(item.id);
      try { return await w.answer(item); } finally { w.active--; }
    },
    userId: () => w.user, ready: async () => w.online, lock: (task) => task(), newId: () => `p${++n}`, now: () => w.now,
  });
  return { ...w, w, open };
}
const pic = new Blob(["x"]);

test("no signal, app closed, signal back: each photo goes up once", async () => {
  const { w, open, disk } = phone();
  w.online = false;
  const q = open();
  await q.add("job-photo", pic, { jobId: "j" });
  await q.add("job-photo", pic, { jobId: "j" });
  await q.flush();
  expect(w.sent).toEqual([]);
  const again = open();
  expect(await again.list()).toHaveLength(2);
  w.online = true;
  await Promise.all([again.flush(), again.flush(), again.flush()]);
  expect(w.sent).toEqual(["p1", "p2"]);
  expect(w.maxActive).toBe(1);
  expect(disk.size).toBe(0);
});

test("a photo added while others are going up is sent too", async () => {
  const { w, open } = phone();
  const q = open();
  await q.add("job-photo", pic, {});
  const first = q.flush();
  await q.add("job-photo", pic, {});
  await q.flush(); await first;
  expect(w.sent).toEqual(["p1", "p2"]);
});

test("signal drops halfway: stop, keep everything, no blame on the photo", async () => {
  const { w, open } = phone();
  const q = open();
  await q.add("job-photo", pic, {}); await q.add("job-photo", pic, {});
  w.answer = () => ({ state: "network" });
  await q.flush();
  expect(w.sent).toEqual(["p1"]);
  expect((await q.list()).map((r) => r.tries)).toEqual([undefined, undefined]);
});

test("no signal: whoever is waiting for the answer gets one, however often others ask", async () => {
  const { w, open } = phone();
  const q = open();
  await q.add("job-photo", pic, {});
  let calls = 0;
  w.answer = () => { calls++; void q.flush(); return { state: "network" }; };
  await q.flush();
  expect(calls).toBe(1);
});

test("a refused photo is kept, the others still go, and it's retried later", async () => {
  const { w, open } = phone();
  const q = open();
  await q.add("job-photo", pic, {}); await q.add("job-photo", pic, {});
  w.answer = (r) => (r.id === "p1" ? { state: "refused" } : { state: "done" });
  await q.flush();
  expect((await q.list()).map((r) => [r.id, r.tries])).toEqual([["p1", 1]]);
  await q.flush(); // too soon
  expect(w.sent).toEqual(["p1", "p2"]);
  await q.flush({ now: true }); // "Send now"
  w.now += 3600_000;
  await q.flush();
  expect((await q.list())[0].tries).toBe(STUCK_AFTER);
  w.answer = () => ({ state: "done" });
  w.now += 3600_000;
  await q.flush();
  expect(await q.list()).toEqual([]);
});

test("a send that throws counts as refused, never as sent", async () => {
  const { w, open } = phone();
  const q = open();
  await q.add("job-photo", pic, {});
  w.answer = () => { throw new Error("boom"); };
  await q.flush();
  expect(await q.list()).toHaveLength(1);
});

test("says so when the phone can't keep it", async () => {
  const { w, open, disk } = phone();
  const q = open();
  w.diskFull = true;
  expect(await q.add("job-photo", pic, {})).toBeNull();
  w.diskFull = false;
  for (let i = 0; i < MAX_QUEUE; i++) disk.set("x" + i, { id: "x" + i, kind: "job-photo", blob: pic, meta: {}, ts: i });
  expect(await q.add("job-photo", pic, {})).toBeNull();
});

test("someone else signed in on this phone doesn't see or send them", async () => {
  const { w, open } = phone();
  const q = open();
  await q.add("job-photo", pic, {});
  w.user = "bob";
  expect(await q.list()).toEqual([]);
  await q.flush();
  expect(w.sent).toEqual([]);
  w.user = "ann";
  await q.flush();
  expect(w.sent).toEqual(["p1"]);
});

test("signing out clears that person's only", async () => {
  const { w, open } = phone();
  const q = open();
  await q.add("job-photo", pic, {});
  w.user = "bob";
  await q.add("job-photo", pic, {});
  w.user = null; // already signed out when it's called
  await q.clear("bob");
  w.user = "ann";
  expect((await q.list()).map((r) => r.id)).toEqual(["p1"]);
});

test("deleted while it was being refused: it stays deleted", async () => {
  const { w, open } = phone();
  const q = open();
  await q.add("job-photo", pic, {});
  w.answer = async () => { await q.remove("p1"); return { state: "refused" }; };
  await q.flush();
  expect(await q.list()).toEqual([]);
});

test("the extras after a receipt run once, after it has left the queue", async () => {
  const { w, open, disk } = phone();
  const q = open();
  await q.add("receipt", pic, {});
  const left: number[] = [];
  w.answer = () => ({ state: "done", after: async () => { left.push(disk.size); throw new Error("scan failed"); } });
  await q.flush(); await q.flush();
  expect(left).toEqual([0]);
});

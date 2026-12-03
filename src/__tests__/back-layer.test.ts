// The phone's back button: one step back, then Home. A fake history stands in
// for the browser (traversal fires popstate, like the real one).
type Listener = (e: any) => void;

// useBackLayer outside a component: effects run straight away.
jest.mock("react", () => ({
  useRef: (v: unknown) => ({ current: v }),
  useEffect: (fn: () => void) => { fn(); },
}));

function fakeBrowser() {
  const listeners: Record<string, Listener[]> = {};
  const entries: any[] = [{ creedPage: "dash", creedDepth: 0 }];
  let at = 0;
  let left = false;
  // One event reaches every listener before the next one starts (a real
  // traversal fires popstate later, never inside the current handler).
  const queue: [string, any][] = [];
  let busy = false;
  const emit = (type: string, e: any) => {
    queue.push([type, e]);
    if (busy) return;
    busy = true;
    while (queue.length) {
      const [name, ev] = queue.shift()!;
      (listeners[name] || []).forEach((l) => l(ev));
    }
    busy = false;
  };
  const history = {
    get state() { return entries[at]; },
    pushState(data: any) { entries.splice(at + 1); entries.push(data); at++; },
    go(delta: number) {
      if (at + delta < 0) { left = true; return; }
      at += delta;
      const e = { state: entries[at] };
      emit("popstate", e);
    },
    back() { this.go(-1); },
  };
  (global as any).window = {
    history,
    addEventListener: (type: string, l: Listener) => { (listeners[type] ||= []).push(l); },
  };
  return {
    history,
    tap: () => emit("click", {}),
    get page() { return entries[at].creedPage as string; },
    get at() { return at; },
    get left() { return left; },
  };
}

function load() {
  const browser = fakeBrowser();
  let mod!: typeof import("@/lib/back-layer");
  jest.isolateModules(() => { mod = require("@/lib/back-layer"); });
  // Stand in for AppShell: note which popstates were turned into Home.
  const stops: boolean[] = [];
  (global as any).window.addEventListener("popstate", (e: Event) => stops.push(mod.isBackStop(e)));
  const go = (page: string) => { browser.tap(); mod.resetBackCount(); mod.pushEntry({ creedPage: page }); };
  return { browser, mod, stops, go };
}

afterAll(() => { delete (global as any).window; });

describe("phone back: one step, then Home", () => {
  it("retraces one step, then the second back unwinds to Home", () => {
    const { browser, stops, go } = load();
    ["jobs", "sched", "jobs", "sched"].forEach(go);

    browser.history.back();
    expect(browser.page).toBe("jobs");
    expect(stops).toEqual([false]);

    browser.history.back();
    // [first back, the stop itself, arriving at the bottom entry]
    expect(stops).toEqual([false, true, true]);
    expect(browser.at).toBe(0);
    expect(browser.page).toBe("dash");

    browser.history.back();
    expect(browser.left).toBe(true); // nothing left to loop through
  });

  it("a tap in between starts the count over", () => {
    const { browser, stops, go } = load();
    ["jobs", "sched", "time"].forEach(go);
    browser.history.back();
    browser.tap();
    browser.history.back();
    expect(stops).toEqual([false, false]);
    expect(browser.page).toBe("jobs");
  });

  it("going somewhere new starts the count over", () => {
    const { browser, mod, stops, go } = load();
    ["jobs", "sched"].forEach(go);
    browser.history.back();
    mod.resetBackCount();
    mod.pushEntry({ creedPage: "time" });
    browser.history.back();
    expect(stops).toEqual([false, false]);
    expect(browser.page).toBe("jobs");
  });

  it("never skips a level that is holding (a quote still building)", () => {
    const { browser, mod, stops, go } = load();
    let closed = 0;
    go("qf");
    mod.useBackLayer(true, () => { closed++; }, { hold: true });
    browser.history.back();
    mod.useBackLayer(true, () => { closed++; }, { hold: true }); // re-armed
    browser.history.back();
    expect(closed).toBe(2);
    expect(stops).not.toContain(true);
    expect(browser.page).toBe("qf");
  });

  it("stamps how deep each entry sits", () => {
    const { browser, go } = load();
    go("jobs");
    go("sched");
    expect(browser.history.state).toEqual({ creedPage: "sched", creedDepth: 2 });
  });
});

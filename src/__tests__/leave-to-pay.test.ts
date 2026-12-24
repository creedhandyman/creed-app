import { leaveToPay } from "@/lib/leave-to-pay";

function fakeWindow() {
  let onShow: ((e: { persisted: boolean }) => void) | null = null;
  const reload = jest.fn();
  const win = {
    location: { href: "/status", reload },
    addEventListener: (type: string, fn: (e: { persisted: boolean }) => void) => { if (type === "pageshow") onShow = fn; },
  };
  return { win: win as unknown as Window, reload, show: (persisted: boolean) => onShow?.({ persisted }) };
}

test("goes to the payment page, and coming back with Back loads our page fresh", () => {
  const w = fakeWindow();
  leaveToPay("https://pay.test/x", w.win);
  expect(w.win.location.href).toBe("https://pay.test/x");
  w.show(false);
  expect(w.reload).not.toHaveBeenCalled();
  w.show(true);
  expect(w.reload).toHaveBeenCalledTimes(1);
});

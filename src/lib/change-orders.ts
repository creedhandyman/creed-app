/**
 * Change orders — extra work (or a credit) agreed AFTER a job's quote was
 * approved: "while we were in there we found rot behind the fascia, +$240".
 * The customer says yes before the work is done, the job's price follows, the
 * crew sees the added task, and the invoice lists it on its own line.
 *
 * PURE (tested in src/__tests__/change-orders.test.ts). Used by the Jobs
 * screen (drafts, sending), the server route /api/jobs/change-order (approve /
 * decline / cancel) and every reader (status page, invoice, timeline, Grizz).
 *
 * Where it lives: `rooms.changeOrders` on the job's blob. No table, no
 * migration.
 *
 * Rules:
 *  - Only on a job whose quote is past approval: accepted, scheduled, active,
 *    complete or invoiced (`canChangeOrder`). A quote still open is just
 *    edited; a paid job is closed.
 *  - draft → sent → approved | declined; anything not approved can be
 *    cancelled ("void"); an approved one can be cancelled by the office, which
 *    takes its price back off the job.
 *  - A draft may have no price yet (a tech writes down what they found; the
 *    office prices it). It can only be SENT or APPROVED with a price.
 *  - `amount` is what the customer pays for it, all in (tax included), and may
 *    be negative (a credit for work taken off the job).
 *  - THE ROW RULE: the job row's total / labor / materials / hours are always
 *    the quote's numbers PLUS every approved change order (`coSum`). Approving
 *    adds, cancelling an approved one subtracts, and every writer that
 *    recomputes the row from the quote adds `coSum` back (quote-save.ts,
 *    quote-totals.ts tierRowTotals). Labor's share = amount − materials.
 *  - Approving adds ONE crew task to the work order (`custom: true`, so the
 *    quote ↔ work-order sync leaves it alone; `coId` ties it back). Cancelling
 *    removes it unless the crew already ticked it.
 *  - Approval is recorded like a quote approval: when, how (online, in person,
 *    phone, paper), who signed, and who recorded it.
 */
import { tryReadBlob } from "./job-blob";

export type CoStatus = "draft" | "sent" | "approved" | "declined" | "void";
export type CoVia = "online" | "in_person" | "phone" | "paper";

export interface ChangeOrder {
  id: string;
  /** 1, 2, 3… in the order they were written on this job. */
  n: number;
  title: string;
  /** Why / details, shown to the customer. */
  note?: string;
  amount: number;
  hours?: number;
  materials?: number;
  status: CoStatus;
  created_at: string;
  created_by?: string;
  sent_at?: string;
  decided_at?: string;
  approval?: { via: CoVia; signer?: string; by?: string };
}

const CO_STATUSES: CoStatus[] = ["draft", "sent", "approved", "declined", "void"];
const OPEN_JOB = ["accepted", "scheduled", "active", "complete", "invoiced"];
export const CO_MAX_AMOUNT = 250_000;
export const CO_MAX_PER_JOB = 30;

const round2 = (n: number) => Math.round(n * 100) / 100;
const num = (v: unknown): number => { const n = Number(v); return Number.isFinite(n) ? n : 0; };
const str = (v: unknown, max: number): string => (typeof v === "string" ? v.replace(/[\u0000-\u0008\u000b-\u001f\u007f]/g, "").trim().slice(0, max) : "");

/** May this job take a change order right now? */
export const canChangeOrder = (status?: string | null): boolean => OPEN_JOB.includes(String(status || ""));

/** The job's change orders, cleaned (never throws; [] on bad data). */
export function readChangeOrders(rooms: unknown): ChangeOrder[] {
  const blob = (rooms && typeof rooms === "object" ? rooms : tryReadBlob(rooms)) as Record<string, unknown> | null;
  const list = blob?.changeOrders;
  if (!Array.isArray(list)) return [];
  const out: ChangeOrder[] = [];
  for (const raw of list) {
    if (!raw || typeof raw !== "object") continue;
    const r = raw as Record<string, unknown>;
    const id = str(r.id, 60), title = str(r.title, 140);
    const status = CO_STATUSES.includes(r.status as CoStatus) ? (r.status as CoStatus) : null;
    if (!id || !title || !status) continue;
    const ap = r.approval && typeof r.approval === "object" ? (r.approval as Record<string, unknown>) : null;
    const via = ap && ["online", "in_person", "phone", "paper"].includes(String(ap.via)) ? (ap.via as CoVia) : null;
    out.push({
      id, n: Math.max(1, Math.round(num(r.n)) || out.length + 1), title,
      ...(str(r.note, 1000) ? { note: str(r.note, 1000) } : {}),
      amount: round2(num(r.amount)),
      ...(num(r.hours) > 0 ? { hours: round2(num(r.hours)) } : {}),
      ...(num(r.materials) > 0 ? { materials: round2(num(r.materials)) } : {}),
      status,
      created_at: str(r.created_at, 40),
      ...(str(r.created_by, 80) ? { created_by: str(r.created_by, 80) } : {}),
      ...(str(r.sent_at, 40) ? { sent_at: str(r.sent_at, 40) } : {}),
      ...(str(r.decided_at, 40) ? { decided_at: str(r.decided_at, 40) } : {}),
      ...(via ? { approval: { via, ...(str(ap!.signer, 100) ? { signer: str(ap!.signer, 100) } : {}), ...(str(ap!.by, 80) ? { by: str(ap!.by, 80) } : {}) } } : {}),
    });
  }
  return out;
}

/** What approved change orders add to the job row (THE ROW RULE). */
export function coSum(rooms: unknown): { amount: number; labor: number; mat: number; hrs: number; count: number } {
  let amount = 0, mat = 0, hrs = 0, count = 0;
  for (const c of readChangeOrders(rooms)) {
    if (c.status !== "approved") continue;
    amount += c.amount; mat += c.materials || 0; hrs += c.hours || 0; count++;
  }
  return { amount: round2(amount), labor: round2(amount - mat), mat: round2(mat), hrs: round2(hrs), count };
}

/** The ones the customer is being asked about. */
export const pendingChangeOrders = (rooms: unknown): ChangeOrder[] => readChangeOrders(rooms).filter((c) => c.status === "sent");

export interface CoInput { title?: unknown; note?: unknown; amount?: unknown; hours?: unknown; materials?: unknown }

/** Check what was typed. `error` is a plain sentence for the person. */
export function cleanCoInput(input: CoInput): { ok: true; value: { title: string; note: string; amount: number; hours: number; materials: number } } | { ok: false; error: string } {
  const title = str(input.title, 140);
  if (!title) return { ok: false, error: "Say what the extra work is." };
  const amount = round2(num(input.amount)), hours = round2(Math.max(0, num(input.hours))), materials = round2(Math.max(0, num(input.materials)));
  if (Math.abs(amount) > CO_MAX_AMOUNT) return { ok: false, error: "That price is too large." };
  if (hours > 2000) return { ok: false, error: "Those hours are too large." };
  if (amount > 0 && materials > amount) return { ok: false, error: "Materials can't be more than the price." };
  return { ok: true, value: { title, note: str(input.note, 1000), amount, hours, materials } };
}

/** The list with a new draft on the end. */
export function addChangeOrder(rooms: unknown, value: { title: string; note?: string; amount: number; hours?: number; materials?: number }, meta: { id: string; nowIso: string; by?: string }): ChangeOrder[] {
  const list = readChangeOrders(rooms);
  if (list.length >= CO_MAX_PER_JOB || list.some((c) => c.id === meta.id)) return list;
  const n = list.reduce((m, c) => Math.max(m, c.n), 0) + 1;
  return [...list, {
    id: meta.id, n, title: value.title,
    ...(value.note ? { note: value.note } : {}),
    amount: round2(value.amount),
    ...(value.hours ? { hours: value.hours } : {}),
    ...(value.materials ? { materials: value.materials } : {}),
    status: "draft", created_at: meta.nowIso,
    ...(meta.by ? { created_by: meta.by.slice(0, 80) } : {}),
  }];
}

/** Edit one that the customer has not answered yet (draft or sent → back to draft
 *  when its price or wording changed, so it is sent again). null = not editable. */
export function editChangeOrder(rooms: unknown, id: string, value: { title: string; note?: string; amount: number; hours?: number; materials?: number }): ChangeOrder[] | null {
  const list = readChangeOrders(rooms);
  const i = list.findIndex((c) => c.id === id);
  if (i < 0 || (list[i].status !== "draft" && list[i].status !== "sent")) return null;
  const { sent_at: _s, note: _n, hours: _h, materials: _m, ...keep } = list[i];
  void _s; void _n; void _h; void _m;
  const next = [...list];
  next[i] = {
    ...keep, title: value.title, amount: round2(value.amount), status: "draft",
    ...(value.note ? { note: value.note } : {}),
    ...(value.hours ? { hours: value.hours } : {}),
    ...(value.materials ? { materials: value.materials } : {}),
  };
  return next;
}

/** Mark a priced draft as sent to the customer. null = can't (no price / wrong state). */
export function sendChangeOrder(rooms: unknown, id: string, nowIso: string): ChangeOrder[] | null {
  const list = readChangeOrders(rooms);
  const i = list.findIndex((c) => c.id === id);
  if (i < 0 || (list[i].status !== "draft" && list[i].status !== "sent") || list[i].amount === 0) return null;
  const next = [...list];
  next[i] = { ...list[i], status: "sent", sent_at: nowIso };
  return next;
}

type JobRow = { status?: string | null; rooms?: unknown; total?: unknown; total_labor?: unknown; total_mat?: unknown; total_hrs?: unknown; amount_paid?: unknown };
export type CoAction = "approve" | "decline" | "void";
export type CoDecision =
  | { ok: true; patch: Record<string, unknown>; blob: Record<string, unknown>; co: ChangeOrder }
  | { ok: false; code: "not_found" | "closed" | "state" | "no_price" | "below_paid"; error: string };

/**
 * Approve, decline or cancel one change order: the whole write for the job row
 * (`patch`, with `rooms` NOT yet stringified in it — the caller writes `blob`).
 * `who` = "customer" (online: only a SENT one, approve or decline) or
 * "office" (owner / manager: may approve a priced draft they were told yes to,
 * and may cancel).
 */
export function decideChangeOrder(
  job: JobRow, id: string, action: CoAction,
  opts: { who: "customer" | "office"; nowIso: string; via?: CoVia; signer?: string; by?: string },
): CoDecision {
  const blob = tryReadBlob(job.rooms) as Record<string, unknown> | null;
  const list = readChangeOrders(blob);
  const i = list.findIndex((c) => c.id === id);
  if (!blob || i < 0) return { ok: false, code: "not_found", error: "That change order was not found." };
  const co = list[i];
  const office = opts.who === "office";
  const fail = (code: "closed" | "state" | "no_price" | "below_paid", error: string): CoDecision => ({ ok: false, code, error });

  let next: ChangeOrder;
  let delta = 0;
  if (action === "approve") {
    if (!canChangeOrder(job.status)) return fail("closed", "This job is closed, so it can't take a change order.");
    if (co.status !== "sent" && !(office && co.status === "draft")) return fail("state", co.status === "approved" ? "This change order is already approved." : "This change order is no longer open.");
    if (co.amount === 0) return fail("no_price", "This change order has no price yet.");
    next = {
      ...co, status: "approved", decided_at: opts.nowIso,
      approval: { via: office ? (opts.via && opts.via !== "online" ? opts.via : "in_person") : "online", ...(opts.signer ? { signer: opts.signer.slice(0, 100) } : {}), ...(office && opts.by ? { by: opts.by.slice(0, 80) } : {}) },
    };
    delta = 1;
  } else if (action === "decline") {
    if (co.status !== "sent" && !(office && co.status === "draft")) return fail("state", "This change order is no longer open.");
    next = { ...co, status: "declined", decided_at: opts.nowIso };
  } else {
    if (!office) return fail("state", "Only the office can cancel a change order.");
    if (co.status === "void") return fail("state", "This change order is already cancelled.");
    if (co.status === "approved") {
      if (job.status === "paid") return fail("closed", "This job is paid, so its change orders are locked.");
      delta = -1;
    }
    const { approval: _a, ...rest } = co;
    void _a;
    next = { ...rest, status: "void", decided_at: opts.nowIso };
  }

  const patch: Record<string, unknown> = {};
  const out: Record<string, unknown> = { ...blob };
  if (delta !== 0) {
    const mat = co.materials || 0, hrs = co.hours || 0;
    const total = round2(num(job.total) + delta * co.amount);
    if (total < 0) return fail("below_paid", "That would take the job below $0.");
    if (total + 0.005 < num(job.amount_paid)) return fail("below_paid", "The customer has already paid more than the job would cost after this.");
    patch.total = total;
    patch.total_labor = round2(Math.max(0, num(job.total_labor) + delta * (co.amount - mat)));
    patch.total_mat = round2(Math.max(0, num(job.total_mat) + delta * mat));
    patch.total_hrs = round2(Math.max(0, num(job.total_hrs) + delta * hrs));

    // The crew's task for it (extra work only, never for a credit).
    const wo = Array.isArray(blob.workOrder) ? (blob.workOrder as Record<string, unknown>[]) : [];
    if (delta > 0 && co.amount > 0 && !wo.some((w) => w?.coId === co.id)) {
      out.workOrder = [...wo, { room: `Change order #${co.n}`, detail: co.title, action: co.note || "", done: false, custom: true, coId: co.id }];
    } else if (delta < 0) {
      out.workOrder = wo.filter((w) => !(w?.coId === co.id && w?.done !== true));
    }
  }
  const nextList = [...list];
  nextList[i] = next;
  out.changeOrders = nextList;
  return { ok: true, patch, blob: out, co: next };
}

/**
 * The job blob as a CUSTOMER may see it (status page, portal): only change
 * orders that were sent to them or decided, without the office's own numbers
 * (hours, materials cost) or who wrote it. Same shape in as out (string or
 * object); anything unreadable is returned untouched.
 */
export function customerChangeOrders<T>(raw: T): T {
  try {
    const blob = typeof raw === "string" ? JSON.parse(raw) : raw;
    if (!blob || typeof blob !== "object" || Array.isArray(blob) || !Array.isArray((blob as Record<string, unknown>).changeOrders)) return raw;
    const list = readChangeOrders(blob)
      .filter((c) => c.status === "sent" || c.status === "approved" || c.status === "declined")
      .map(({ hours: _h, materials: _m, created_by: _c, approval, ...c }) => {
        void _h; void _m; void _c;
        return { ...c, ...(approval ? { approval: { via: approval.via, ...(approval.signer ? { signer: approval.signer } : {}) } } : {}) };
      });
    const out = { ...(blob as Record<string, unknown>), changeOrders: list };
    return (typeof raw === "string" ? JSON.stringify(out) : out) as T;
  } catch {
    return raw;
  }
}

/** "+$240.00" / "−$60.00 credit". */
export function coAmountText(amount: number): string {
  const abs = `$${Math.abs(amount).toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
  return amount < 0 ? `−${abs} credit` : `+${abs}`;
}

/** How an approved one was approved, for a person to read. */
export function coApprovalText(co: ChangeOrder): string {
  if (co.status !== "approved" || !co.approval) return "";
  const how = co.approval.via === "online" ? "online" : co.approval.via === "phone" ? "by phone" : co.approval.via === "paper" ? "on paper" : "in person";
  return [`Approved ${how}`, co.approval.signer && `by ${co.approval.signer}`, co.approval.by && `recorded by ${co.approval.by}`].filter(Boolean).join(", ");
}

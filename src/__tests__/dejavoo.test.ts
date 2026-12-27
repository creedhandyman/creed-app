import type { SupabaseClient } from "@supabase/supabase-js";

jest.mock("@/lib/notify-server", () => ({ notifyJobPaid: jest.fn(async () => {}) }));

import { notifyJobPaid } from "@/lib/notify-server";
import {
  checkPaid, dejavooUrls, dollarsToCents, followUpReference, hppTokenOf, newReferenceId, payLinkBody, queryStatus, readStatus,
} from "@/lib/dejavoo";
import { decryptCred, encryptCred } from "@/lib/processor-creds";
import {
  callbackSecretOk, cancelPendingLinks, confirmDejavooAttempt, ledgerKey, refundDejavooPayment, startDejavooCheckout,
} from "@/lib/dejavoo-payments";
import { createHash } from "crypto";

process.env.PROCESSOR_CREDS_KEY = "test-processor-key-not-real";

// ── A small in-memory supabase-js stand-in (eq / neq / or-is-null-lt / select-after-update) ──
type Row = Record<string, unknown>;
function fakeDb(seed: Record<string, Row[]>) {
  const tables: Record<string, Row[]> = {};
  for (const [k, v] of Object.entries(seed)) tables[k] = v.map((r) => ({ ...r }));
  let n = 0;
  const UNIQUE: Record<string, string> = { payments: "stripe_session_id", payment_attempts: "reference_id" };
  function from(table: string) {
    let op = "select";
    let payload: Row | undefined;
    let onConflict: string | undefined;
    let returning = false;
    let mode: "many" | "one" = "many";
    const filters: ((r: Row) => boolean)[] = [];
    const rows = () => (tables[table] ||= []);
    const match = (r: Row) => filters.every((f) => f(r));
    function run() {
      if (op === "insert") {
        const key = UNIQUE[table];
        if (key && rows().some((x) => x[key] === payload![key])) {
          return { data: null, error: { code: "23505", message: "duplicate key value violates unique constraint" } };
        }
        rows().push({ id: `row${++n}`, created_at: new Date(Date.now() + n).toISOString(), ...payload });
        return { data: null, error: null };
      }
      if (op === "upsert") {
        const keys = onConflict!.split(",");
        const i = rows().findIndex((x) => keys.every((k) => x[k] === payload![k]));
        if (i >= 0) rows()[i] = { ...rows()[i], ...payload };
        else rows().push({ id: `row${++n}`, created_at: new Date(Date.now() + n).toISOString(), ...payload });
        return { data: null, error: null };
      }
      if (op === "update") {
        const hit = rows().filter(match);
        hit.forEach((r) => Object.assign(r, payload));
        return { data: returning ? hit.map((r) => ({ ...r })) : null, error: null };
      }
      const out = rows().filter(match);
      return mode === "many" ? { data: out, error: null } : { data: out[0] ?? null, error: null };
    }
    const b = {
      select() { if (op === "update") returning = true; return b; },
      insert(r: Row) { op = "insert"; payload = r; return b; },
      upsert(r: Row, o: { onConflict: string }) { op = "upsert"; payload = r; onConflict = o.onConflict; return b; },
      update(p: Row) { op = "update"; payload = p; return b; },
      eq(c: string, v: unknown) { filters.push((r) => r[c] === v); return b; },
      neq(c: string, v: unknown) { filters.push((r) => r[c] !== v); return b; },
      // Only the refund lock's "col.is.null,col.lt.<iso>" form.
      or(expr: string) {
        const [, col, iso] = /^(\w+)\.is\.null,\w+\.lt\.(.+)$/.exec(expr) || [];
        filters.push((r) => r[col] == null || String(r[col]) < iso);
        return b;
      },
      order() { return b; },
      limit() { return b; },
      maybeSingle() { mode = "one"; return b; },
      then<T>(res: (v: ReturnType<typeof run>) => T, rej?: (e: unknown) => T) {
        return Promise.resolve().then(run).then(res, rej);
      },
    };
    return b;
  }
  return { db: { from } as unknown as SupabaseClient, tables };
}

// ── A fake iPOSpays ─────────────────────────────────────────────────────────
interface FakeIpos {
  status: Record<string, Row>;             // reference → iposHPResponse
  voidApproves?: boolean;
  refundApproves?: boolean;
  calls: { url: string; headers: Record<string, string>; body: Row | null }[];
}
function fakeIpos(state: Partial<FakeIpos> = {}) {
  const s: FakeIpos = { status: {}, voidApproves: true, refundApproves: true, calls: [], ...state };
  const json = (body: unknown, status = 200) => ({ ok: status < 400, status, json: async () => body }) as unknown as Response;
  const fetchImpl = async (url: string, init?: RequestInit) => {
    const headers = (init?.headers || {}) as Record<string, string>;
    const body = init?.body ? (JSON.parse(String(init.body)) as Row) : null;
    s.calls.push({ url, headers, body });
    if (url.includes("authenticate-token")) return json({ responseCode: "00", token: "jwt-1" });
    if (url.includes("external-payment-transaction")) return json({ message: "Url generated Successful", information: "https://pay.ipospays.tech/externalPay?t=hpptok" });
    if (url.includes("queryPaymentStatus")) {
      const ref = new URL(url).searchParams.get("transactionReferenceId")!;
      return json({ iposHPResponse: s.status[ref] || { responseCode: "", transactionReferenceId: ref } });
    }
    if (url.includes("/cancel")) return json({ responseCode: "200", responseMessage: "PaymentLink cancelled." });
    if (url.includes("iposTransact")) {
      const tr = (body!.transactionRequest || {}) as Row;
      const ok = tr.transactionType === 2 ? s.voidApproves : s.refundApproves;
      return json({ iposhpresponse: { responseCode: ok ? "200" : "400", responseMessage: ok ? "Successful" : "Declined", errResponseMessage: ok ? "" : "batch closed", rrn: "999", transactionId: "t2", amount: String(tr.amount || "") } });
    }
    return json({}, 404);
  };
  return { s, fetchImpl };
}

const JOB = "11111111-1111-4111-8111-111111111111";
const ORG = "org-a";
const sha = (x: string) => createHash("sha256").update(x).digest("hex");
const processorRow = (over: Row = {}): Row => ({
  org_id: ORG, processor: "dejavoo", environment: "sandbox", tpn: "123456789012",
  api_key_enc: encryptCred("api-key-123456"), secret_key_enc: encryptCred("secret-123456"),
  ecom_token_enc: encryptCred("ecom-token-123456"), enabled: true, ...over,
});
const attempt = (over: Row = {}): Row => ({
  reference_id: "CRabc", org_id: ORG, job_id: JOB, environment: "sandbox", amount_cents: 10000, tip_cents: 0,
  kind: "payment", callback_secret_hash: sha("s3cret"), hpp_token: "hpptok", status: "pending", refunded_cents: 0, refund_count: 0, ...over,
});
const paid = (over: Row = {}): Row => ({
  responseCode: 200, responseMessage: "Successful", transactionReferenceId: "CRabc", transactionId: "T1", rrn: "219313501821",
  amount: "100.00", tips: "0.00", customFee: "0.00", localTax: "0.00", stateTax: "0.00", totalAmount: "100.00",
  cardType: "VISA", cardLast4Digit: "4242", ...over,
});
const seed = (extra: Record<string, Row[]> = {}) => fakeDb({
  jobs: [{ id: JOB, org_id: ORG, total: 100, platform_fee_cents: 0, paid_at: null, status: "invoiced", amount_paid: 0 }],
  organizations: [{ id: ORG }],
  org_payment_processors: [processorRow()],
  ...extra,
});

beforeEach(() => (notifyJobPaid as jest.Mock).mockClear());

// ── Pure pieces ─────────────────────────────────────────────────────────────

test("pay link body: no iPOSpays fee or tax on top, Creed's tip passed through, limits clipped", () => {
  const b = payLinkBody({
    env: "sandbox", token: "t", tpn: "123456789012", referenceId: "CR1", amountCents: 12525.4, tipCents: 1500,
    expiryDays: 90, postApi: "https://x/cb", authHeader: "a".repeat(60), returnUrl: "https://x/r",
    merchantName: "Creed Handyman LLC and a much longer name than allowed", logoUrl: "https://x/logo.jpg", themeColor: "#cd2425",
  });
  expect(b.transactionRequest).toMatchObject({ transactionType: 1, amount: "12525", calculateFee: false, calculateTax: false, tipsInputPrompt: false, tipAmount: "1500", expiry: 31 });
  expect(b.notificationOption.authHeader).toHaveLength(50);
  expect(b.notificationOption.failureUrl).toBe("https://x/r");
  expect(b.preferences).toMatchObject({ eReceipt: false, sendPaymentLink: false, integrationVersion: "v2" });
  expect(b.personalization.merchantName).toHaveLength(35);
  expect(b.personalization.logoUrl).toBe(""); // HPP takes PNG only
  expect(payLinkBody({ env: "sandbox", token: "t", amountCents: 100, tipCents: 0, referenceId: "x", tpn: "1", postApi: "", authHeader: "", returnUrl: "" } as Parameters<typeof payLinkBody>[0]).transactionRequest).not.toHaveProperty("tipAmount");
});

test("sandbox vs live hosts; references are alphanumeric and ≤ 42", () => {
  expect(dejavooUrls("sandbox").query).toBe("https://api.ipospays.tech/v1/queryPaymentStatus");
  expect(dejavooUrls("live").transact).toBe("https://payment.ipospays.com/api/v3/iposTransact");
  const r = newReferenceId();
  expect(r).toMatch(/^[A-Za-z0-9]{1,42}$/);
  expect(followUpReference(r, "R", 12)).toMatch(/^[A-Za-z0-9]{1,42}$/);
  expect(hppTokenOf("https://pay.ipospays.tech/externalPay?t=abc123")).toBe("abc123");
  expect(dollarsToCents("1,234.56")).toBe(123456);
  expect(dollarsToCents(null)).toBe(0);
});

test("a failed status query says why iPOSpays refused it", async () => {
  const ask = (status: number, body: unknown) => queryStatus({
    env: "sandbox", ecomToken: "tok", tpn: "123456789012", referenceId: newReferenceId(),
    fetchImpl: async () => new Response(JSON.stringify(body), { status }),
  });
  await expect(ask(400, { error: "No transaction found" })).rejects.toThrow("status query failed (400): No transaction found");
  await expect(ask(400, { detail: "odd shape" })).rejects.toThrow('status query failed (400): {"detail":"odd shape"}');
  await expect(ask(400, {})).rejects.toThrow("status query failed (400)");
  await expect(ask(401, { error: "Invalid Token" })).rejects.toThrow("the Ecom token was refused");
});

test("checkPaid trusts only a 200 for our reference and our amount; tip stays out of the job share", () => {
  const exp = { referenceId: "CRabc", amountCents: 10000 };
  expect(checkPaid(readStatus({ iposHPResponse: paid() }), exp)).toMatchObject({ ok: true, jobCents: 10000, tipCents: 0, rrn: "219313501821", last4: "4242" });
  // A $15 tip on top: total 115, amount reported either as base or base + tip.
  expect(checkPaid(readStatus({ iposHPResponse: paid({ tips: "15.00", totalAmount: "115.00" }) }), exp)).toMatchObject({ ok: true, jobCents: 10000, tipCents: 1500 });
  expect(checkPaid(readStatus({ iposHPResponse: paid({ amount: "115.00", tips: "15.00", totalAmount: "115.00" }) }), exp)).toMatchObject({ ok: true, tipCents: 1500 });
  expect(checkPaid(readStatus({ iposHPResponse: paid({ amount: "1.00", totalAmount: "1.00" }) }), exp)).toMatchObject({ ok: false, reason: "mismatch" });
  expect(checkPaid(readStatus({ iposHPResponse: paid({ transactionReferenceId: "CRother" }) }), exp)).toMatchObject({ ok: false, reason: "mismatch" });
  expect(checkPaid(readStatus({ iposHPResponse: paid({ responseCode: 400 }) }), exp)).toMatchObject({ ok: false, reason: "declined" });
  expect(checkPaid(readStatus({ iposHPResponse: paid({ responseCode: 401 }) }), exp)).toMatchObject({ ok: false, reason: "cancelled" });
  expect(checkPaid(readStatus({ iposHPResponse: { responseCode: "" } }), exp)).toMatchObject({ ok: false, reason: "pending" });
});

test("checkPaid reads the answer iPOSpays really sends: { status, data }, amounts in cents", () => {
  const data = {
    responseCode: "200", responseMessage: "Success", transactionReferenceId: "CRabc", transactionId: "507500",
    amount: "10000", tips: "", customFee: "", localTax: "0", stateTax: "0", totalAmount: "10000",
    rrn: "636101501621", cardType: "VISA", cardLast4Digit: "4242",
  };
  const exp = { referenceId: "CRabc", amountCents: 10000 };
  expect(checkPaid(readStatus({ status: "Success", data }), exp)).toMatchObject({ ok: true, jobCents: 10000, tipCents: 0, last4: "4242" });
  expect(checkPaid(readStatus({ status: "Success", data: { ...data, tips: "1500", totalAmount: "11500" } }), exp)).toMatchObject({ ok: true, tipCents: 1500 });
  expect(checkPaid(readStatus({ status: "Success", data: { ...data, amount: "100", totalAmount: "100" } }), exp)).toMatchObject({ ok: false, reason: "mismatch" });
});

test("credentials round-trip encrypted; a wrong blob reads as null; callback secret checked by hash", () => {
  const enc = encryptCred("ecom-token-xyz");
  expect(enc).not.toContain("ecom-token");
  expect(decryptCred(enc)).toBe("ecom-token-xyz");
  expect(decryptCred(enc.slice(0, -3) + "AAA")).toBeNull();
  expect(callbackSecretOk("s3cret", sha("s3cret"))).toBe(true);
  expect(callbackSecretOk("Bearer s3cret", sha("s3cret"))).toBe(true);
  expect(callbackSecretOk("nope", sha("s3cret"))).toBe(false);
  expect(callbackSecretOk(null, sha("s3cret"))).toBe(false);
});

// ── Flows ───────────────────────────────────────────────────────────────────

test("start: cancels the older link, stores a hashed secret, sends the callback + return", async () => {
  const { db, tables } = seed({ payment_attempts: [attempt({ reference_id: "CRold" })] });
  const ipos = fakeIpos();
  const { url, referenceId } = await startDejavooCheckout(db, {
    creds: (await import("@/lib/processor-creds")).credsFromRow(tables.org_payment_processors[0] as never)!,
    job: { id: JOB, org_id: ORG, client: "Pat", property: "12 Elm" }, org: { name: "Creed" },
    amountCents: 10000, tipCents: 0, kind: "payment", origin: "https://www.creedhm.com",
    cancelUrl: "https://www.creedhm.com/status?job=1", integrationType: 1, fetchImpl: ipos.fetchImpl,
  });
  expect(url).toBe("https://pay.ipospays.tech/externalPay?t=hpptok");
  const rows = tables.payment_attempts;
  expect(rows.find((r) => r.reference_id === "CRold")!.status).toBe("cancelled");
  const mine = rows.find((r) => r.reference_id === referenceId)!;
  expect(mine).toMatchObject({ status: "pending", amount_cents: 10000, hpp_token: "hpptok" });
  const hpp = ipos.s.calls.find((c) => c.url.includes("external-payment-transaction"))!;
  expect(hpp.headers.token).toBe("jwt-1");
  const note = hpp.body!.notificationOption as Row;
  expect(note.postAPI).toBe("https://www.creedhm.com/api/dejavoo/callback");
  expect(note.returnUrl).toBe(`https://www.creedhm.com/api/dejavoo/return?ref=${referenceId}&src=dv`);
  expect(note.cancelUrl).toBe("https://www.creedhm.com/status?job=1&src=dv");
  expect(callbackSecretOk(String(note.authHeader), String(mine.callback_secret_hash))).toBe(true);
  expect(mine.callback_secret_hash).not.toBe(note.authHeader);
  // The auth token is cached on the row, encrypted.
  expect(decryptCred(String(tables.org_payment_processors[0].jwt_enc))).toBe("jwt-1");
});

test("confirm: records once through the shared path (callback + return + retry = one ledger row, one alert)", async () => {
  const { db, tables } = seed({ payment_attempts: [attempt()] });
  const ipos = fakeIpos({ status: { CRabc: paid() } });
  const a = await confirmDejavooAttempt(db, "CRabc", { source: "t", fetchImpl: ipos.fetchImpl });
  expect(a).toMatchObject({ state: "paid", paidNow: 100 });
  const b = await confirmDejavooAttempt(db, "CRabc", { source: "t", fetchImpl: ipos.fetchImpl });
  expect(b.state).toBe("paid");
  expect(tables.payments).toHaveLength(1);
  expect(tables.payments[0]).toMatchObject({ stripe_session_id: ledgerKey("CRabc"), amount: 100, platform_fee_cents: 0, stripe_payment_intent_id: null });
  expect(tables.jobs[0]).toMatchObject({ amount_paid: 100, status: "paid" });
  expect(tables.payment_attempts[0]).toMatchObject({ status: "paid", processor_rrn: "219313501821", card_last4: "4242" });
  expect(notifyJobPaid).toHaveBeenCalledTimes(1);
  // The second call didn't even ask iPOSpays again.
  expect(ipos.s.calls.filter((c) => c.url.includes("queryPaymentStatus"))).toHaveLength(1);
});

test("confirm: a tip is stored but never pays down the balance", async () => {
  const { db, tables } = seed({ payment_attempts: [attempt()] });
  const ipos = fakeIpos({ status: { CRabc: paid({ tips: "20.00", totalAmount: "120.00" }) } });
  await confirmDejavooAttempt(db, "CRabc", { source: "t", fetchImpl: ipos.fetchImpl });
  expect(tables.payments[0]).toMatchObject({ amount: 100, tip_cents: 2000 });
  expect(tables.jobs[0].amount_paid).toBe(100);
});

test("confirm: declined / wrong amount / not yet paid record nothing", async () => {
  for (const [status, state, attemptStatus] of [
    [paid({ responseCode: 400, errResponseMessage: "Insufficient funds" }), "declined", "failed"],
    [paid({ amount: "1.00", totalAmount: "1.00" }), "mismatch", "failed"],
    [{ responseCode: "" }, "pending", "pending"],
  ] as const) {
    const { db, tables } = seed({ payment_attempts: [attempt()] });
    const ipos = fakeIpos({ status: { CRabc: status as Row } });
    const r = await confirmDejavooAttempt(db, "CRabc", { source: "t", fetchImpl: ipos.fetchImpl });
    expect(r.state).toBe(state);
    expect(tables.payments ?? []).toHaveLength(0);
    expect(tables.jobs[0].amount_paid).toBe(0);
    expect(tables.payment_attempts[0].status).toBe(attemptStatus);
  }
  expect(notifyJobPaid).not.toHaveBeenCalled();
});

test("cancel: a link iPOSpays won't cancel is confirmed (paid meanwhile → recorded)", async () => {
  const { db, tables } = seed({ payment_attempts: [attempt()] });
  const ipos = fakeIpos({ status: { CRabc: paid() } });
  const f = ipos.fetchImpl;
  const refusing = (async (url: string, init?: RequestInit) => (url.includes("/cancel")
    ? ({ ok: false, status: 400, json: async () => ({ responseCode: "DEJ_ERR_77" }) } as unknown as Response)
    : f(url, init))) as typeof f;
  await cancelPendingLinks(db, JOB, { fetchImpl: refusing });
  expect(tables.payment_attempts[0].status).toBe("paid");
  expect(tables.payments).toHaveLength(1);
});

test("refund: full same-day = void; void declined → refund; recorded as a negative ledger row; job back to invoiced", async () => {
  const { db, tables } = seed({ payment_attempts: [attempt()] });
  const ipos = fakeIpos({ status: { CRabc: paid() } });
  await confirmDejavooAttempt(db, "CRabc", { source: "t", fetchImpl: ipos.fetchImpl });

  const v = await refundDejavooPayment(db, { orgId: ORG, referenceId: "CRabc", fetchImpl: ipos.fetchImpl });
  expect(v).toMatchObject({ ok: true, method: "void", refundedCents: 10000, reverted: true });
  const tx = ipos.s.calls.filter((c) => c.url.includes("iposTransact"));
  expect(tx).toHaveLength(1);
  expect(tx[0].body).toMatchObject({ transactionRequest: { transactionType: 2, rrn: "219313501821", amount: "" } });
  expect(tables.payments.find((p) => p.kind === "refund")).toMatchObject({ amount: -100, stripe_session_id: `refund_${ledgerKey("CRabc")}` });
  expect(tables.jobs[0]).toMatchObject({ amount_paid: 0, status: "invoiced" });
  // Nothing left: a second refund is refused without calling iPOSpays.
  expect(await refundDejavooPayment(db, { orgId: ORG, referenceId: "CRabc", fetchImpl: ipos.fetchImpl })).toMatchObject({ ok: false, status: 400 });

  const s2 = seed({ payment_attempts: [attempt()] });
  const ipos2 = fakeIpos({ status: { CRabc: paid() }, voidApproves: false });
  await confirmDejavooAttempt(s2.db, "CRabc", { source: "t", fetchImpl: ipos2.fetchImpl });
  const r = await refundDejavooPayment(s2.db, { orgId: ORG, referenceId: "CRabc", fetchImpl: ipos2.fetchImpl });
  expect(r).toMatchObject({ ok: true, method: "refund" });
  const types = ipos2.s.calls.filter((c) => c.url.includes("iposTransact")).map((c) => (c.body!.transactionRequest as Row).transactionType);
  expect(types).toEqual([2, 3]);
  // Each follow-up has its own reference.
  const refs = ipos2.s.calls.filter((c) => c.url.includes("iposTransact")).map((c) => (c.body!.merchantAuthentication as Row).transactionReferenceId);
  expect(new Set(refs).size).toBe(2);
});

test("refund: partial goes straight to refund with the amount; over the remainder / other org / in progress refused", async () => {
  const { db, tables } = seed({ payment_attempts: [attempt()] });
  const ipos = fakeIpos({ status: { CRabc: paid() } });
  await confirmDejavooAttempt(db, "CRabc", { source: "t", fetchImpl: ipos.fetchImpl });

  expect(await refundDejavooPayment(db, { orgId: "org-b", referenceId: "CRabc", fetchImpl: ipos.fetchImpl })).toMatchObject({ ok: false, status: 404 });
  expect(await refundDejavooPayment(db, { orgId: ORG, referenceId: "CRabc", amountCents: 20000, fetchImpl: ipos.fetchImpl })).toMatchObject({ ok: false, status: 400 });

  const p = await refundDejavooPayment(db, { orgId: ORG, referenceId: "CRabc", amountCents: 2500, fetchImpl: ipos.fetchImpl });
  expect(p).toMatchObject({ ok: true, method: "refund", totalRefundedCents: 2500 });
  const last = ipos.s.calls.filter((c) => c.url.includes("iposTransact")).pop()!;
  expect(last.body).toMatchObject({ transactionRequest: { transactionType: 3, amount: "2500" } });
  expect(tables.jobs[0].amount_paid).toBe(75);

  // Someone else is mid-refund: refused, iPOSpays not called.
  tables.payment_attempts[0].refund_lock_until = new Date(Date.now() + 60_000).toISOString();
  const before = ipos.s.calls.length;
  expect(await refundDejavooPayment(db, { orgId: ORG, referenceId: "CRabc", amountCents: 100, fetchImpl: ipos.fetchImpl })).toMatchObject({ ok: false, status: 409 });
  expect(ipos.s.calls.length).toBe(before);
});

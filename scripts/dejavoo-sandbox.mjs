#!/usr/bin/env node
/**
 * Dejavoo / iPOSpays SANDBOX check, run on your own computer (no Creed
 * database involved, moves no real money):
 *
 *   1. mints an auth token from your API + Secret key,
 *   2. makes a $1.00 Hosted Payment Page link and prints it,
 *   3. you open it and pay with a Dejavoo TEST card,
 *   4. it polls Query Payment Status (Ecom token) until paid / declined / 10 min.
 *
 * Put the sandbox credentials in .env.dejavoo.local at the repo root
 * (gitignored by .env*.local). Never paste them into a chat:
 *
 *   DEJAVOO_TPN=123456789012
 *   DEJAVOO_API_KEY=...
 *   DEJAVOO_SECRET_KEY=...
 *   DEJAVOO_ECOM_TOKEN=...
 *
 * Run:  DEJAVOO_SANDBOX=1 node scripts/dejavoo-sandbox.mjs [amountCents]
 * Prints only the link, the reference and the final status: never the keys.
 */
import { readFileSync } from "node:fs";
import { randomBytes } from "node:crypto";

if (process.env.DEJAVOO_SANDBOX !== "1") {
  console.error("Set DEJAVOO_SANDBOX=1 to run (sandbox only).");
  process.exit(1);
}
const env = {};
try {
  for (const line of readFileSync(new URL("../.env.dejavoo.local", import.meta.url), "utf8").split(/\r?\n/)) {
    const m = /^\s*([A-Z_]+)\s*=\s*(.*?)\s*$/.exec(line);
    if (m) env[m[1]] = m[2].replace(/^["']|["']$/g, "");
  }
} catch {
  console.error("Missing .env.dejavoo.local at the repo root (see the top of this file).");
  process.exit(1);
}
for (const k of ["DEJAVOO_TPN", "DEJAVOO_API_KEY", "DEJAVOO_SECRET_KEY", "DEJAVOO_ECOM_TOKEN"]) {
  if (!env[k]) { console.error(`.env.dejavoo.local is missing ${k}`); process.exit(1); }
}

const amount = Math.max(1, parseInt(process.argv[2] || "100", 10));
const ref = `CRtest${randomBytes(8).toString("hex")}`;

const auth = await fetch("https://auth.ipospays.tech/v1/authenticate-token", {
  method: "POST",
  headers: { apiKey: env.DEJAVOO_API_KEY, secretKey: env.DEJAVOO_SECRET_KEY, jwtTokenExpiryMinutes: "30" },
});
const authBody = await auth.json().catch(() => ({}));
if (!authBody.token) {
  console.error("1. Auth token: FAILED", auth.status, authBody.errorCode || "", authBody.errorMessage || "");
  process.exit(1);
}
console.log("1. Auth token: ok");

const hpp = await fetch("https://payment.ipospays.tech/api/v3/external-payment-transaction", {
  method: "POST",
  headers: { "Content-Type": "application/json", token: authBody.token },
  body: JSON.stringify({
    merchantAuthentication: { merchantId: env.DEJAVOO_TPN, transactionReferenceId: ref },
    transactionRequest: { transactionType: 1, amount: String(amount), calculateFee: false, calculateTax: false, tipsInputPrompt: false, expiry: 1 },
    notificationOption: { notifyByRedirect: true, returnUrl: "https://www.creedhm.com/payment/cancel", failureUrl: "", cancelUrl: "", notifyByPOST: false },
    preferences: { integrationType: 1, avsVerification: false, eReceipt: false, eReceiptInputPrompt: false, sendPaymentLink: false, requestCardToken: false, shortenURL: false, integrationVersion: "v2" },
    personalization: { merchantName: "Creed sandbox test" },
  }),
});
const hppBody = await hpp.json().catch(() => ({}));
if (!hppBody.information) {
  console.error("2. Pay link: FAILED", hpp.status, JSON.stringify(hppBody.errors || hppBody).slice(0, 300));
  process.exit(1);
}
console.log(`2. Pay link ($${(amount / 100).toFixed(2)}), reference ${ref}:\n\n   ${hppBody.information}\n`);
console.log("3. Open it and pay with a Dejavoo test card. Waiting (up to 10 min)…");

const deadline = Date.now() + 10 * 60_000;
let last = "";
while (Date.now() < deadline) {
  await new Promise((r) => setTimeout(r, 5000));
  const q = await fetch(`https://api.ipospays.tech/v1/queryPaymentStatus?tpn=${env.DEJAVOO_TPN}&transactionReferenceId=${ref}`, {
    headers: { Authorization: env.DEJAVOO_ECOM_TOKEN },
  });
  if (q.status === 401 || q.status === 403) { console.error("4. Status query: the Ecom token was REFUSED", q.status); process.exit(1); }
  const body = await q.json().catch(() => ({}));
  const r = body.iposHPResponse || {};
  const code = String(r.responseCode ?? "");
  if (code !== last) { console.log(`   status ${code || "(none yet)"} ${r.responseMessage || ""}`); last = code; }
  if (code === "200") {
    console.log("4. PAID:", JSON.stringify({ amount: r.amount, tips: r.tips, totalAmount: r.totalAmount, rrn: r.rrn, transactionId: r.transactionId, cardType: r.cardType, last4: r.cardLast4Digit }));
    console.log("   Send this line (it holds no keys) back to Claude so the amount fields can be checked.");
    process.exit(0);
  }
  if (["400", "401", "402"].includes(code)) { console.log("4. Not paid:", code, r.errResponseMessage || r.responseMessage || ""); process.exit(2); }
}
console.log("4. Timed out waiting for a payment.");
process.exit(3);

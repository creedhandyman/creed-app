/**
 * 2.0 sweep: create-checkout-session saves stripe_customer_id BEFORE Stripe
 * Checkout opens. An owner who backed out of Checkout then had a customer
 * but no subscription, and Settings hid "Subscribe Now" forever (only
 * "Manage Subscription", whose portal has no plan to manage). The button
 * keys on the subscription now. Source guard: the screen is not unit-rendered.
 */
import { readFileSync } from "fs";
import { join } from "path";

const src = readFileSync(join(__dirname, "..", "components", "BillingSettings.tsx"), "utf8");

describe("Billing settings Subscribe button", () => {
  it("shows while there is no subscription, even with a Stripe customer on file", () => {
    expect(src).toContain('{!org?.stripe_subscription_id && status !== "active" && (');
    expect(src).not.toContain('{!org?.stripe_customer_id && status !== "active" && (');
  });
  it("keeps the plan picker until a subscription exists", () => {
    expect(src).toContain('(status === "trial" || status === "trialing") && !org?.stripe_subscription_id && (');
  });
});

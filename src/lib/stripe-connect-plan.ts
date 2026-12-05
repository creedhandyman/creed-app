/**
 * What "Connect Stripe" does for an org (2.0 sweep, 2026-12-05). It used to
 * create a brand-new account and overwrite organizations.stripe_account_id on
 * every tap, so a second tap (or a manager) could silently replace a working
 * payout account.
 *  - no account saved, or the saved one isn't ours / is gone → create one
 *  - saved, ours, not taking charges yet → resume its onboarding
 *  - saved, ours, taking charges → refuse (it's connected)
 */
export type ConnectPlan =
  | { action: "create" }
  | { action: "resume"; accountId: string }
  | { action: "refuse" };

export function connectPlan(
  orgId: string,
  existing: { id: string; charges_enabled?: boolean | null; metadata?: Record<string, string> | null } | null,
): ConnectPlan {
  if (!existing?.id) return { action: "create" };
  if (existing.metadata?.org_id !== orgId) return { action: "create" };
  if (existing.charges_enabled) return { action: "refuse" };
  return { action: "resume", accountId: existing.id };
}

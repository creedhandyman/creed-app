/**
 * Which processor takes a business's card payments, as the app sees it.
 * `organizations.card_processor` ('stripe' default | 'dejavoo') is set by the
 * server when the owner switches Dejavoo on / off in Ops → Settings → Payments
 * (it holds no secret). The server decides for real at checkout
 * (lib/processor-creds.ts activeDejavoo); this only says whether to SHOW the
 * online-pay buttons and which extras (bank transfer, saved cards: Stripe only)
 * apply.
 */
export interface CardOrg {
  stripe_connected?: boolean | null;
  card_processor?: string | null;
}

export const usesDejavoo = (org: CardOrg | null | undefined) => org?.card_processor === "dejavoo";

/** Can customers pay this business online by card? */
export const cardsOnline = (org: CardOrg | null | undefined) => !!org && (usesDejavoo(org) || org.stripe_connected === true);

/** Stripe-only extras (saved card, bank transfer) apply. */
export const stripeExtras = (org: CardOrg | null | undefined) => !!org && !usesDejavoo(org) && org.stripe_connected === true;

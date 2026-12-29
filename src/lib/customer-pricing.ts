/**
 * Rates set on a customer's record (table customer_rates): what that customer
 * is CHARGED when it differs from the business rates. Each blank field falls
 * back to the business's own setting. Never used for pay (lib/pay.ts).
 *
 * The rule is an overlay on the org's pricing settings: `orgForCustomer`
 * returns the org as it should be read for this customer, and everything that
 * already prices from an org (pricingInputs, draftTotals, …) works unchanged.
 *
 * ONLY for quotes that aren't priced yet (a new quote, a lead's first draft).
 * A saved quote keeps the rates it was priced with (`pricedRates`, see
 * quote-blob.ts readPricedRates) and never takes these.
 *
 * Not the same thing as lib/customer-rate.ts, which GUESSES a labor rate from
 * a customer's past quotes. A labor rate set here beats that guess.
 */
import type { SupabaseClient } from "@supabase/supabase-js";
import type { PricingOrg } from "./pricing";
import { readAll } from "./big-reads";

/** A customer's own rates; null = use the business rate. */
export interface CustomerPricing {
  laborRate: number | null;
  tripFee: number | null;
  minLaborHours: number | null;
  markupPct: number | null;
}

/** A customer_rates row. */
export interface CustomerRatesRow {
  id?: string;
  org_id?: string;
  customer_id: string;
  labor_rate?: number | string | null;
  trip_fee?: number | string | null;
  min_labor_hours?: number | string | null;
  markup_pct?: number | string | null;
}

export type CustomerRateField = keyof CustomerPricing;

/** A stored or typed value → a usable number, else null (= blank). A labor
 *  rate must be above 0 (never bill labor at $0 by accident); 0 is a real
 *  choice for the others ("no trip fee for this customer"). */
export function readRateValue(field: CustomerRateField, raw: unknown): number | null {
  if (raw === null || raw === undefined || (typeof raw === "string" && !raw.trim())) return null;
  const n = typeof raw === "number" || typeof raw === "string" ? Number(raw) : NaN;
  if (!Number.isFinite(n) || n < 0) return null;
  if (field === "laborRate" && n === 0) return null;
  return n;
}

/** The row's rates, or null when nothing is set. */
export function readCustomerPricing(row: CustomerRatesRow | null | undefined): CustomerPricing | null {
  if (!row) return null;
  const p: CustomerPricing = {
    laborRate: readRateValue("laborRate", row.labor_rate),
    tripFee: readRateValue("tripFee", row.trip_fee),
    minLaborHours: readRateValue("minLaborHours", row.min_labor_hours),
    markupPct: readRateValue("markupPct", row.markup_pct),
  };
  return Object.values(p).some((v) => v !== null) ? p : null;
}

export function customerPricingFrom(rows: CustomerRatesRow[], customerId: string | null | undefined): CustomerPricing | null {
  if (!customerId) return null;
  return readCustomerPricing(rows.find((r) => r.customer_id === customerId));
}

/**
 * The org as it prices for this customer. A customer labor rate is the rate
 * for every trade: it replaces the business's default AND its per-trade rates.
 */
export function orgForCustomer<T extends PricingOrg>(org: T, c: CustomerPricing | null): T {
  if (!c) return org;
  return {
    ...org,
    ...(c.laborRate !== null ? { default_rate: c.laborRate, trade_rates: "" } : {}),
    ...(c.tripFee !== null ? { trip_fee: c.tripFee } : {}),
    ...(c.minLaborHours !== null ? { min_labor_hours: c.minLaborHours } : {}),
    ...(c.markupPct !== null ? { markup_pct: c.markupPct } : {}),
  };
}

/** Server routes (service role, so org AND customer are filtered here).
 *  Never throws: no customer, no row or no table = null (business rates). */
export async function loadCustomerPricing(
  supabase: SupabaseClient, orgId: string, customerId: string | null | undefined,
): Promise<CustomerPricing | null> {
  if (!customerId) return null;
  try {
    const { data, error } = await supabase.from("customer_rates").select("*")
      .eq("org_id", orgId).eq("customer_id", customerId).maybeSingle();
    return error ? null : readCustomerPricing(data as CustomerRatesRow | null);
  } catch {
    return null;
  }
}

/** Every customer's rates for one business (the app keeps them in the store).
 *  null = couldn't read (offline, or the table isn't there yet), so the caller
 *  keeps what it had. */
export async function listCustomerRates(supabase: SupabaseClient, orgId: string): Promise<CustomerRatesRow[] | null> {
  try {
    const { data, error } = await readAll<CustomerRatesRow>((a, b) =>
      supabase.from("customer_rates").select("*").eq("org_id", orgId).order("id").range(a, b));
    return error ? null : data;
  } catch {
    return null;
  }
}

/** Write one customer's rates; all blank removes the row. RLS lets only
 *  owners and managers write. */
export async function writeCustomerRates(
  supabase: SupabaseClient, orgId: string, customerId: string, p: CustomerPricing, userId?: string,
): Promise<{ ok: true; row: CustomerRatesRow | null } | { ok: false; error: string }> {
  if (Object.values(p).every((v) => v === null)) {
    const { error } = await supabase.from("customer_rates").delete().eq("org_id", orgId).eq("customer_id", customerId);
    return error ? { ok: false, error: error.message } : { ok: true, row: null };
  }
  const { data, error } = await supabase.from("customer_rates").upsert({
    org_id: orgId,
    customer_id: customerId,
    labor_rate: p.laborRate,
    trip_fee: p.tripFee,
    min_labor_hours: p.minLaborHours,
    markup_pct: p.markupPct,
    updated_by: userId || null,
    updated_at: new Date().toISOString(),
  }, { onConflict: "customer_id" }).select().maybeSingle();
  if (error || !data) return { ok: false, error: error?.message || "not saved" };
  return { ok: true, row: data as CustomerRatesRow };
}

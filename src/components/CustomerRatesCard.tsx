"use client";
/**
 * "Their rates" on the customer page: what this customer is charged on new
 * quotes when it differs from the business rates (lib/customer-pricing.ts).
 * Owner/manager only, like the business's own pricing settings; hidden for
 * everyone else (their quotes still use the rates).
 */
import { useEffect, useState } from "react";
import { useStore } from "@/lib/store";
import { supabase } from "@/lib/supabase";
import { t } from "@/lib/i18n";
import { Icon } from "./Icon";
import {
  customerPricingFrom, readRateValue, type CustomerPricing, type CustomerRateField,
} from "@/lib/customer-pricing";
import type { Customer } from "@/lib/types";
import { usd } from "@/lib/money";

const FIELDS: { key: CustomerRateField; label: string; step: string }[] = [
  { key: "laborRate", label: "custRates.labor", step: "1" },
  { key: "tripFee", label: "custRates.trip", step: "5" },
  { key: "minLaborHours", label: "custRates.minHours", step: "0.5" },
  { key: "markupPct", label: "custRates.markup", step: "1" },
];

export default function CustomerRatesCard({ customer }: { customer: Customer }) {
  const user = useStore((s) => s.user);
  const org = useStore((s) => s.org);
  const rows = useStore((s) => s.customerRates);
  const saveCustomerRates = useStore((s) => s.saveCustomerRates);
  const showToast = useStore((s) => s.showToast);
  const canEdit = user?.role === "owner" || user?.role === "manager";

  const saved = customerPricingFrom(rows, customer.id);
  const asText = (p: CustomerPricing | null): Record<CustomerRateField, string> => ({
    laborRate: p?.laborRate?.toString() ?? "",
    tripFee: p?.tripFee?.toString() ?? "",
    minLaborHours: p?.minLaborHours?.toString() ?? "",
    markupPct: p?.markupPct?.toString() ?? "",
  });
  // null = untouched (shows what's saved, so a later load fills the boxes).
  const [draft, setDraft] = useState<Record<CustomerRateField, string> | null>(null);
  const [saving, setSaving] = useState(false);
  const [missing, setMissing] = useState(false);

  useEffect(() => {
    if (!canEdit) return;
    let live = true;
    void supabase.from("customer_rates").select("id").limit(1).then(({ error }) => {
      if (live && error && (error.code === "42P01" || error.code === "PGRST205")) setMissing(true);
    });
    return () => { live = false; };
  }, [canEdit]);

  if (!canEdit) return null;

  const values = draft ?? asText(saved);
  const dirty = !!draft && FIELDS.some((f) => draft[f.key] !== asText(saved)[f.key]);
  const normal: Record<CustomerRateField, string> = {
    laborRate: usd(org?.default_rate || 55),
    tripFee: usd(org?.trip_fee || 0),
    minLaborHours: String(org?.min_labor_hours ?? 1),
    markupPct: `${org?.markup_pct || 0}%`,
  };

  const save = async () => {
    if (!draft) return;
    if (draft.laborRate.trim() && readRateValue("laborRate", draft.laborRate) === null) {
      showToast(t("custRates.laborZero"), "warning");
      return;
    }
    const next: CustomerPricing = {
      laborRate: readRateValue("laborRate", draft.laborRate),
      tripFee: readRateValue("tripFee", draft.tripFee),
      minLaborHours: readRateValue("minLaborHours", draft.minLaborHours),
      markupPct: readRateValue("markupPct", draft.markupPct),
    };
    setSaving(true);
    const ok = await saveCustomerRates(customer.id, next);
    setSaving(false);
    if (!ok) return;
    setDraft(null);
    const any = Object.values(next).some((v) => v !== null);
    showToast(t(any ? "custRates.saved" : "custRates.cleared"), "success");
  };

  return (
    <div className="cd mb">
      <h4 style={{ fontSize: 15, margin: "0 0 6px", display: "flex", alignItems: "center", gap: 6 }}>
        <Icon name="money" size={15} color="var(--color-primary)" /> {t("custRates.title")}
      </h4>
      {missing ? (
        <p className="dim" style={{ fontSize: 13, margin: 0 }}>{t("custRates.notSetUp")}</p>
      ) : (
        <>
          <p className="dim" style={{ fontSize: 13.5, margin: "0 0 10px", lineHeight: 1.45 }}>
            {t("custRates.explain").replace("{name}", () => customer.name)}
            {org?.trade_rates ? ` ${t("custRates.laborNote")}` : ""}
          </p>
          <div className="g2">
            {FIELDS.map((f) => (
              <label key={f.key} style={{ display: "block", minWidth: 0 }}>
                <span className="sl">{t(f.label)}</span>
                <input
                  type="number"
                  inputMode="decimal"
                  min="0"
                  step={f.step}
                  value={values[f.key]}
                  placeholder={t("custRates.normal").replace("{v}", () => normal[f.key])}
                  onChange={(e) => setDraft({ ...values, [f.key]: e.target.value })}
                  style={{ width: "100%", marginTop: 4, fontSize: 15 }}
                />
              </label>
            ))}
          </div>
          {dirty && (
            <button className="bb mt" onClick={() => void save()} disabled={saving} style={{ width: "100%" }}>
              {t("custRates.save")}
            </button>
          )}
        </>
      )}
    </div>
  );
}

"use client";
import { apiFetch } from "@/lib/api";
import { smsHref } from "@/lib/job-send";
/**
 * CustomerDetail — full edit + address management + related work.
 *
 * Sections:
 *  1. Header (back, name, type badge, delete).
 *  2. Customer info (inline edit toggle: name, type, primary_contact,
 *     phone, email, notes).
 *  3. Addresses (list with edit/delete + "+ Add" form). Property-manager
 *     customers get optional metadata fields (unit_count, owner,
 *     occupancy_status).
 *  4. Related work — jobs grouped by status, pulled by customer_id link
 *     OR by name match against legacy j.client for unlinked jobs.
 */
import { useMemo, useState } from "react";
import { useStore } from "@/lib/store";
import { Icon } from "../Icon";
import { t } from "@/lib/i18n";
import type { CustomerType, Address, Job } from "@/lib/types";
import { statusColor } from "@/lib/status";
import { INTERVAL_LABEL } from "@/lib/memberships";
import EquipmentSection from "./EquipmentSection";
import TextsCard from "../TextsCard";
import CustomerMarketingCard from "../CustomerMarketingCard";
import TextConsentCard from "../TextConsentCard";
import MaterialSpecCard from "../MaterialSpecCard";
import CustomerRatesCard from "../CustomerRatesCard";
import { usd } from "@/lib/money";

interface Props {
  customerId: string;
  onBack: () => void;
  /** Rendered under the Ops back header — hide this screen's own ← button. */
  embedded?: boolean;
  /** Opens a related job's detail (Ops wires it to Jobs). */
  onOpenJob?: (id: string) => void;
  /** Opens one of the customer's conversations on the Texts screen. */
  onOpenTexts?: (target: { phone: string }) => void;
}

const TYPE_LABEL: Record<CustomerType, string> = {
  individual: "Individual",
  business: "Business",
  property_manager: "Property Manager",
};

const TYPE_COLOR: Record<CustomerType, string> = {
  individual: "var(--color-primary)",
  business: "var(--color-success)",
  property_manager: "var(--color-warning)",
};

const formatAddressLine = (a: Address) => {
  const line = [a.street, a.city, a.state, a.zip].filter(Boolean).join(", ");
  return line || "(no street info)";
};

const fmtDate = (s: string | undefined) => {
  if (!s) return "";
  const d = s.split("T")[0];
  return d || "";
};

export default function CustomerDetail({ customerId, onBack, embedded, onOpenJob, onOpenTexts }: Props) {
  const customer = useStore((s) => s.customers.find((c) => c.id === customerId));
  const allAddresses = useStore((s) => s.addresses);
  const jobs = useStore((s) => s.jobs);
  const org = useStore((s) => s.org);
  const upsertCustomer = useStore((s) => s.upsertCustomer);
  const deleteCustomer = useStore((s) => s.deleteCustomer);
  const upsertAddress = useStore((s) => s.upsertAddress);
  const deleteAddress = useStore((s) => s.deleteAddress);
  const showConfirm = useStore((s) => s.showConfirm);
  const showToast = useStore((s) => s.showToast);
  const darkMode = useStore((s) => s.darkMode);
  const membershipPlans = useStore((s) => s.membershipPlans) ?? [];
  const customerMemberships = useStore((s) => s.customerMemberships) ?? [];
  const loadAll = useStore((s) => s.loadAll);

  // Memberships — this customer's active/past_due/paused plans + enroll flow.
  const myMemberships = customerMemberships.filter((m) => m.customer_id === customerId && m.status !== "cancelled");
  const activePlans = membershipPlans.filter((p) => p.is_active);
  const [enrollOpen, setEnrollOpen] = useState(false);
  const [membershipBusy, setMembershipBusy] = useState(false);

  const enroll = async (planId: string) => {
    setMembershipBusy(true);
    try {
      const res = await apiFetch("/api/memberships/checkout", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ customerId, planId }),
      });
      const data = await res.json().catch(() => ({}));
      if (res.ok && data?.url) {
        setEnrollOpen(false);
        window.open(data.url, "_blank");
        showToast("Checkout opened — the membership activates once the customer pays.", "info");
      } else {
        showToast(data?.error || "Couldn't start enrollment", "error");
      }
    } catch (e) {
      console.error("[CustomerDetail] enroll failed", e);
      showToast(t("cust.actionFailed"), "error");
    }
    setMembershipBusy(false);
  };

  const manageMembership = async (membershipId: string, action: "pause" | "resume" | "cancel") => {
    if (action === "cancel" && !(await showConfirm("Cancel membership", "Cancel this membership? Billing stops and no more visits are scheduled."))) return;
    setMembershipBusy(true);
    try {
      const res = await apiFetch("/api/memberships/manage", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ membershipId, action }),
      });
      const data = await res.json().catch(() => ({}));
      if (res.ok) { await loadAll(); showToast("Membership updated", "success"); }
      else showToast(data?.error || "Couldn't update membership", "error");
    } catch (e) {
      console.error("[CustomerDetail] membership update failed", e);
      showToast(t("cust.actionFailed"), "error");
    }
    setMembershipBusy(false);
  };

  // Portal magic-link generation. We hold the most recent link in
  // local state so the user can text/email/copy it without a fresh
  // round-trip — useful when they hit "Text" but their phone's SMS
  // app fails to open and they want to fall back to email or copy.
  const [portalLink, setPortalLink] = useState<string>("");
  const [portalBusy, setPortalBusy] = useState(false);

  const generatePortalLink = async (): Promise<string | null> => {
    if (!customer || !org?.id) {
      showToast("Missing customer or org context", "error");
      return null;
    }
    setPortalBusy(true);
    try {
      const res = await apiFetch("/api/portal/send-link", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ customerId: customer.id }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        showToast(data?.error || "Couldn't generate portal link", "error");
        return null;
      }
      const link = (data as { link?: string }).link || "";
      setPortalLink(link);
      return link;
    } catch (e) {
      console.error("[CustomerDetail] portal link failed", e);
      showToast(t("cust.actionFailed"), "error");
      return null;
    } finally {
      setPortalBusy(false);
    }
  };

  const sendPortalSms = async () => {
    if (!customer?.phone) {
      showToast("No phone on file for this customer", "warning");
      return;
    }
    const link = portalLink || (await generatePortalLink());
    if (!link) return;
    const orgName = org?.name || "us";
    const message = `Your customer portal link from ${orgName}: ${link} (expires in 14 days)`;
    // Sent by hand, so it goes from the owner's own phone: open Messages with
    // the number and the link filled in (never Twilio).
    window.location.href = smsHref(customer.phone, message);
  };

  const sendPortalEmail = async () => {
    if (!customer?.email) {
      showToast("No email on file for this customer", "warning");
      return;
    }
    const link = portalLink || (await generatePortalLink());
    if (!link) return;
    const orgName = org?.name || "us";
    const subject = encodeURIComponent(`Your portal link from ${orgName}`);
    const body = encodeURIComponent(
      `Hi ${customer.primary_contact || customer.name},\n\n` +
      `Here's your customer portal link — quotes, scheduled jobs, and history all in one place:\n\n${link}\n\n` +
      `(This single-use link expires in 14 days. Tap it from any phone or computer.)\n\n` +
      `— ${orgName}`,
    );
    window.location.href = `mailto:${customer.email}?subject=${subject}&body=${body}`;
  };

  const copyPortalLink = async () => {
    const link = portalLink || (await generatePortalLink());
    if (!link) return;
    try {
      await navigator.clipboard.writeText(link);
      showToast("Portal link copied", "success");
    } catch {
      showToast("Couldn't copy — long-press the link below to copy manually", "warning");
    }
  };

  const addresses = useMemo(
    () => allAddresses
      .filter((a) => a.customer_id === customerId)
      .sort((a, b) => Number(b.is_primary ?? false) - Number(a.is_primary ?? false)),
    [allAddresses, customerId],
  );

  // Customer edit state — pre-fill from current customer values.
  const [editing, setEditing] = useState(false);
  const [editName, setEditName] = useState(customer?.name ?? "");
  const [editType, setEditType] = useState<CustomerType>(customer?.type ?? "individual");
  const [editPrimary, setEditPrimary] = useState(customer?.primary_contact ?? "");
  const [editPhone, setEditPhone] = useState(customer?.phone ?? "");
  const [editEmail, setEditEmail] = useState(customer?.email ?? "");
  const [editNotes, setEditNotes] = useState(customer?.notes ?? "");

  const startEdit = () => {
    if (!customer) return;
    setEditName(customer.name);
    setEditType(customer.type);
    setEditPrimary(customer.primary_contact ?? "");
    setEditPhone(customer.phone ?? "");
    setEditEmail(customer.email ?? "");
    setEditNotes(customer.notes ?? "");
    setEditing(true);
  };

  const saveEdit = async () => {
    if (!customer) return;
    if (!editName.trim()) {
      showToast("Name is required", "warning");
      return;
    }
    await upsertCustomer({
      id: customer.id,
      name: editName.trim(),
      type: editType,
      primary_contact: editPrimary.trim() || undefined,
      phone: editPhone.trim() || undefined,
      email: editEmail.trim() || undefined,
      notes: editNotes.trim() || undefined,
    });
    setEditing(false);
    showToast("Customer updated", "success");
  };

  const removeCustomer = async () => {
    if (!customer) return;
    const confirmed = await showConfirm(
      "Delete Customer",
      t("cust.deleteBody").replace("{name}", customer.name),
    );
    if (!confirmed) return;
    await deleteCustomer(customer.id);
    showToast(`Deleted ${customer.name}`, "success");
    onBack();
  };

  // Address add/edit state — single form, addressBeingEdited drives
  // whether it's an insert (null) or update (an address id).
  const [addrFormOpen, setAddrFormOpen] = useState(false);
  const [editingAddrId, setEditingAddrId] = useState<string | null>(null);
  const [aLabel, setALabel] = useState("");
  const [aStreet, setAStreet] = useState("");
  const [aCity, setACity] = useState("");
  const [aState, setAState] = useState("");
  const [aZip, setAZip] = useState("");
  const [aIsPrimary, setAIsPrimary] = useState(false);
  const [aUnitCount, setAUnitCount] = useState("");
  const [aOwner, setAOwner] = useState("");
  const [aOccupancy, setAOccupancy] = useState("");

  const resetAddrForm = () => {
    setALabel(""); setAStreet(""); setACity(""); setAState(""); setAZip("");
    setAIsPrimary(false);
    setAUnitCount(""); setAOwner(""); setAOccupancy("");
    setEditingAddrId(null);
  };

  const openAddrAdd = () => {
    resetAddrForm();
    // Default to primary if this would be the first address.
    if (addresses.length === 0) setAIsPrimary(true);
    setAddrFormOpen(true);
  };

  const openAddrEdit = (a: Address) => {
    setALabel(a.label ?? "");
    setAStreet(a.street ?? "");
    setACity(a.city ?? "");
    setAState(a.state ?? "");
    setAZip(a.zip ?? "");
    setAIsPrimary(!!a.is_primary);
    const meta = (a.metadata ?? {}) as Record<string, unknown>;
    setAUnitCount(meta.unit_count != null ? String(meta.unit_count) : "");
    setAOwner(typeof meta.owner === "string" ? meta.owner : "");
    setAOccupancy(typeof meta.occupancy_status === "string" ? meta.occupancy_status : "");
    setEditingAddrId(a.id);
    setAddrFormOpen(true);
  };

  const saveAddress = async () => {
    if (!customer) return;
    if (!aStreet.trim() && !aLabel.trim()) {
      showToast("Need at least a label or street", "warning");
      return;
    }
    const meta: Record<string, unknown> = {};
    if (customer.type === "property_manager") {
      if (aUnitCount.trim()) meta.unit_count = Number(aUnitCount) || aUnitCount.trim();
      if (aOwner.trim()) meta.owner = aOwner.trim();
      if (aOccupancy.trim()) meta.occupancy_status = aOccupancy.trim();
    }
    const payload: Partial<Address> & { customer_id: string } = {
      customer_id: customer.id,
      label: aLabel.trim() || undefined,
      street: aStreet.trim() || undefined,
      city: aCity.trim() || undefined,
      state: aState.trim() || undefined,
      zip: aZip.trim() || undefined,
      is_primary: aIsPrimary,
      metadata: Object.keys(meta).length ? meta : undefined,
    };
    if (editingAddrId) payload.id = editingAddrId;

    // Only one address per customer can be primary — clear the flag on
    // any other address before saving this one as primary.
    if (aIsPrimary) {
      const others = addresses.filter((x) => x.id !== editingAddrId && x.is_primary);
      for (const o of others) {
        await upsertAddress({ id: o.id, customer_id: customer.id, is_primary: false });
      }
    }

    await upsertAddress(payload);
    showToast(editingAddrId ? "Address updated" : "Address added", "success");
    resetAddrForm();
    setAddrFormOpen(false);
  };

  const removeAddress = async (a: Address) => {
    const confirmed = await showConfirm(
      "Delete Address",
      t("cust.removeAddressBody").replace("{label}", a.label || a.street || "this address"),
    );
    if (!confirmed) return;
    await deleteAddress(a.id);
    showToast("Address removed", "success");
  };

  // Related work — jobs linked by customer_id win; legacy name-matched
  // jobs come through too so the user can see history before backfill.
  const relatedJobs = useMemo(() => {
    if (!customer) return { linked: [] as Job[], fuzzy: [] as Job[] };
    const linked = jobs.filter((j) => j.customer_id === customer.id);
    const fuzzy = linked.length === 0
      ? jobs.filter((j) => j.client && j.client.toLowerCase() === customer.name.toLowerCase())
      : [];
    return { linked, fuzzy };
  }, [jobs, customer]);

  const allRelated = [...relatedJobs.linked, ...relatedJobs.fuzzy];
  const totalRevenue = allRelated.reduce((s, j) => s + (j.total || 0), 0);
  const paidRevenue = allRelated
    .filter((j) => j.status === "paid")
    .reduce((s, j) => s + (j.total || 0), 0);

  const groupedByStatus = useMemo(() => {
    const order = ["quoted", "accepted", "scheduled", "active", "complete", "invoiced", "paid", "inspection"];
    const buckets: Record<string, Job[]> = {};
    for (const j of allRelated) {
      const k = j.status || "other";
      if (!buckets[k]) buckets[k] = [];
      buckets[k].push(j);
    }
    return order
      .filter((s) => buckets[s])
      .map((s) => ({ status: s, jobs: buckets[s] }));
  }, [allRelated]);

  if (!customer) {
    return (
      <div className="fi">
        <div className="row mb">
          {!embedded && <button className="bo" onClick={onBack} style={{ fontSize: 14, padding: "4px 8px" }}>← Back</button>}
          <h2 style={{ fontSize: 20, color: "var(--color-warning)" }}>Customer not found</h2>
        </div>
        <p className="dim" style={{ fontSize: 15 }}>
          The customer record may have been deleted.
        </p>
      </div>
    );
  }

  const typeColor = TYPE_COLOR[customer.type];
  const border = darkMode ? "#1e1e2e" : "#eee";

  return (
    <div className="fi">
      {/* Header */}
      <div className="row mb" style={{ justifyContent: "space-between" }}>
        <div className="row" style={{ minWidth: 0 }}>
          {!embedded && <button className="bo" onClick={onBack} style={{ fontSize: 14, padding: "4px 8px" }}>←</button>}
          <h2 style={{
            fontSize: 20, color: typeColor,
            display: "inline-flex", alignItems: "center", gap: 6,
            overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap",
          }}>
            <Icon name="clients" size={18} color={typeColor} />
            {customer.name}
          </h2>
        </div>
        <span style={{
          fontSize: 13, fontFamily: "Oswald", letterSpacing: ".04em",
          padding: "3px 8px", borderRadius: 10, flexShrink: 0,
          background: `${typeColor}22`, color: typeColor,
        }}>
          {TYPE_LABEL[customer.type]}
        </span>
      </div>

      {/* Customer info card — view or edit */}
      <div className="cd mb">
        <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", marginBottom: 8 }}>
          <h4 style={{ fontSize: 15, margin: 0 }}>Info</h4>
          {!editing ? (
            <button className="bo" onClick={startEdit} style={{ fontSize: 13, padding: "3px 10px" }}>
              <Icon name="edit" size={12} /> Edit
            </button>
          ) : (
            <div style={{ display: "flex", gap: 4 }}>
              <button className="bo" onClick={() => setEditing(false)} style={{ fontSize: 13, padding: "3px 10px" }}>
                Cancel
              </button>
              <button className="bb" onClick={saveEdit} style={{ fontSize: 13, padding: "3px 10px" }}>
                Save
              </button>
            </div>
          )}
        </div>

        {!editing ? (
          <>
            {customer.primary_contact && (
              <div style={{ fontSize: 15, marginBottom: 4 }}>
                <span className="dim" style={{ fontSize: 13 }}>Primary contact</span>
                <div>👤 {customer.primary_contact}</div>
              </div>
            )}
            {customer.phone && (
              <div style={{ fontSize: 15, marginBottom: 4 }}>
                ☎ {customer.phone}
              </div>
            )}
            {customer.email && (
              <div style={{ fontSize: 15, marginBottom: 4 }}>
                ✉ {customer.email}
              </div>
            )}
            {customer.notes && (
              <div style={{ fontSize: 15, marginTop: 6, padding: 8, background: darkMode ? "#0f0f18" : "#f7f7fa", borderRadius: 6, whiteSpace: "pre-wrap" }}>
                {customer.notes}
              </div>
            )}
            {!customer.primary_contact && !customer.phone && !customer.email && !customer.notes && (
              <p className="dim" style={{ fontSize: 14, fontStyle: "italic" }}>No contact info on file.</p>
            )}
          </>
        ) : (
          <>
            <div className="g2" style={{ marginBottom: 6 }}>
              <input value={editName} onChange={(e) => setEditName(e.target.value)} placeholder="Name *" />
              <select value={editType} onChange={(e) => setEditType(e.target.value as CustomerType)} style={{ fontSize: 15 }}>
                <option value="individual">Individual</option>
                <option value="business">Business</option>
                <option value="property_manager">Property Manager</option>
              </select>
            </div>
            {(editType === "business" || editType === "property_manager") && (
              <input
                value={editPrimary}
                onChange={(e) => setEditPrimary(e.target.value)}
                placeholder="Primary contact"
                style={{ marginBottom: 6 }}
              />
            )}
            <div className="g2" style={{ marginBottom: 6 }}>
              <input value={editPhone} onChange={(e) => setEditPhone(e.target.value)} placeholder="Phone" />
              <input value={editEmail} onChange={(e) => setEditEmail(e.target.value)} placeholder="Email" />
            </div>
            <textarea
              value={editNotes}
              onChange={(e) => setEditNotes(e.target.value)}
              placeholder="Notes (gate codes, preferences, history...)"
              style={{ width: "100%", minHeight: 60, fontSize: 15 }}
            />
          </>
        )}
      </div>

      {/* Automatic texts — may Creed's number text this customer (consent on file) */}
      <TextConsentCard customer={customer} jobs={allRelated} />

      {/* Their rates: what this customer is charged when it differs from the business rates (owner/manager) */}
      <CustomerRatesCard key={customer.id} customer={customer} />

      {/* Material spec: this client's required products, used first when quoting (owner/manager) */}
      <MaterialSpecCard customer={customer} />

      {/* Portal */}
      <div className="cd mb">
        <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", marginBottom: 8 }}>
          <h4 style={{ fontSize: 15, margin: 0 }}>🔗 Portal Link</h4>
          {portalBusy && <span className="dim" style={{ fontSize: 13 }}>Generating…</span>}
        </div>
        <p className="dim" style={{ fontSize: 14, margin: "0 0 10px" }}>
          Single-use magic link (14-day expiry). Customer can view their quotes, scheduled jobs, completed work, and request new work — all under your branding.
        </p>
        <div style={{ display: "flex", gap: 6, flexWrap: "wrap" }}>
          <button
            className="bb"
            onClick={sendPortalSms}
            disabled={portalBusy || !customer.phone}
            style={{ fontSize: 14, padding: "5px 10px", opacity: customer.phone ? 1 : 0.4 }}
            title={customer.phone ? `Text ${customer.phone}` : "No phone on file"}
          >
            📱 Text {customer.phone ? `(${customer.phone})` : ""}
          </button>
          <button
            className="bo"
            onClick={sendPortalEmail}
            disabled={portalBusy || !customer.email}
            style={{ fontSize: 14, padding: "5px 10px", opacity: customer.email ? 1 : 0.4 }}
            title={customer.email ? `Email ${customer.email}` : "No email on file"}
          >
            ✉ Email
          </button>
          <button
            className="bo"
            onClick={copyPortalLink}
            disabled={portalBusy}
            style={{ fontSize: 14, padding: "5px 10px" }}
          >
            📋 Copy
          </button>
        </div>
        {portalLink && (
          <div
            style={{
              marginTop: 10, padding: 8, borderRadius: 6,
              background: darkMode ? "#0f0f18" : "#f7f7fa",
              border: `1px solid ${border}`,
              fontSize: 13, wordBreak: "break-all",
              fontFamily: "monospace",
            }}
          >
            {portalLink}
          </div>
        )}
      </div>

      {/* Addresses */}
      <div className="cd mb">
        <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", marginBottom: 8 }}>
          <h4 style={{ fontSize: 15, margin: 0 }}>📍 Addresses ({addresses.length})</h4>
          {!addrFormOpen && (
            <button className="bo" onClick={openAddrAdd} style={{ fontSize: 13, padding: "3px 10px" }}>
              + Add
            </button>
          )}
        </div>

        {addresses.length === 0 && !addrFormOpen && (
          <p className="dim" style={{ fontSize: 14, fontStyle: "italic" }}>
            No addresses yet — tap + Add.
          </p>
        )}

        {addresses.map((a) => (
          <div
            key={a.id}
            style={{
              padding: 10, borderRadius: 6,
              border: `1px solid ${a.is_primary ? "var(--color-primary)" : border}`,
              background: a.is_primary ? "var(--color-primary)11" : undefined,
              marginBottom: 6,
            }}
          >
            <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center" }}>
              <div style={{ minWidth: 0, flex: 1 }}>
                <div style={{ display: "flex", alignItems: "center", gap: 6, flexWrap: "wrap" }}>
                  <b style={{ fontSize: 15 }}>{a.label || a.street || "(unlabeled)"}</b>
                  {a.is_primary && (
                    <span style={{ fontSize: 11, color: "var(--color-primary)", fontFamily: "Oswald", letterSpacing: ".04em" }}>PRIMARY</span>
                  )}
                </div>
                <div className="dim" style={{ fontSize: 14 }}>{formatAddressLine(a)}</div>
                {a.metadata && Object.keys(a.metadata).length > 0 && (
                  <div className="dim" style={{ fontSize: 13, marginTop: 2 }}>
                    {Object.entries(a.metadata).map(([k, v]) => `${k}: ${String(v)}`).join(" · ")}
                  </div>
                )}
              </div>
              <div style={{ display: "flex", gap: 4, flexShrink: 0 }}>
                <button className="bo" onClick={() => openAddrEdit(a)} style={{ fontSize: 13, padding: "3px 8px" }}>
                  Edit
                </button>
                <button onClick={() => removeAddress(a)} style={{ fontSize: 13, padding: "3px 8px", color: "var(--color-accent-red)", background: "transparent", border: `1px solid ${border}`, borderRadius: 6 }}>
                  ×
                </button>
              </div>
            </div>
          </div>
        ))}

        {addrFormOpen && (
          <div style={{ marginTop: 6, padding: 10, borderRadius: 6, border: "1px dashed var(--color-primary)" }}>
            <div className="g2" style={{ marginBottom: 6 }}>
              <input value={aLabel} onChange={(e) => setALabel(e.target.value)} placeholder='Label (e.g. "Main")' />
              <input value={aStreet} onChange={(e) => setAStreet(e.target.value)} placeholder="Street" />
            </div>
            <div className="g2" style={{ marginBottom: 6 }}>
              <input value={aCity} onChange={(e) => setACity(e.target.value)} placeholder="City" />
              <div style={{ display: "grid", gridTemplateColumns: "1fr 2fr", gap: 4 }}>
                <input value={aState} onChange={(e) => setAState(e.target.value)} placeholder="ST" maxLength={2} />
                <input value={aZip} onChange={(e) => setAZip(e.target.value)} placeholder="ZIP" />
              </div>
            </div>

            {customer.type === "property_manager" && (
              <div style={{ marginBottom: 6 }}>
                <div className="dim" style={{ fontSize: 13, marginBottom: 4 }}>Property-manager metadata (optional)</div>
                <div className="g2" style={{ marginBottom: 4 }}>
                  <input value={aUnitCount} onChange={(e) => setAUnitCount(e.target.value)} placeholder="Unit count" />
                  <input value={aOwner} onChange={(e) => setAOwner(e.target.value)} placeholder="Owner" />
                </div>
                <input
                  value={aOccupancy}
                  onChange={(e) => setAOccupancy(e.target.value)}
                  placeholder='Occupancy status (e.g. "vacant", "tenant move-out")'
                />
              </div>
            )}

            <label style={{ display: "flex", alignItems: "center", gap: 6, fontSize: 14, marginBottom: 8 }}>
              <input
                type="checkbox"
                checked={aIsPrimary}
                onChange={(e) => setAIsPrimary(e.target.checked)}
              />
              Primary address (only one per customer)
            </label>
            <div style={{ display: "flex", gap: 6 }}>
              <button
                className="bo"
                onClick={() => { resetAddrForm(); setAddrFormOpen(false); }}
                style={{ flex: 1, fontSize: 14, padding: 6 }}
              >
                Cancel
              </button>
              <button
                className="bb"
                onClick={saveAddress}
                style={{ flex: 1, fontSize: 14, padding: 6 }}
              >
                {editingAddrId ? "Update" : "Add"}
              </button>
            </div>
          </div>
        )}
      </div>

      {/* Equipment / asset history */}
      <EquipmentSection customerId={customerId} addresses={addresses} />

      {/* Memberships */}
      <div className="cd mb">
        <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", marginBottom: 8, gap: 8 }}>
          <h4 style={{ fontSize: 15, margin: 0 }}>⭐ Memberships{myMemberships.length ? ` (${myMemberships.length})` : ""}</h4>
          {activePlans.length > 0 && !enrollOpen && (
            <button className="bo" style={{ fontSize: 12.5, padding: "4px 10px", width: "auto", flexShrink: 0 }} onClick={() => setEnrollOpen(true)} disabled={membershipBusy}>
              <Icon name="add" size={13} /> Enroll
            </button>
          )}
        </div>

        {myMemberships.length === 0 && !enrollOpen && (
          <div className="dim" style={{ fontSize: 13 }}>
            {activePlans.length === 0 ? "No plans yet — create one in Operations → Memberships." : "Not enrolled."}
          </div>
        )}

        {myMemberships.map((m) => {
          const plan = membershipPlans.find((p) => p.id === m.plan_id);
          const sColor = m.status === "active" ? "var(--color-money)" : m.status === "past_due" ? "var(--color-accent-red)" : "var(--color-warning)";
          return (
            <div key={m.id} style={{ borderTop: "1px solid var(--color-border-dark)", paddingTop: 9, marginTop: 9 }}>
              <div className="row" style={{ justifyContent: "space-between", alignItems: "flex-start", gap: 8 }}>
                <div style={{ minWidth: 0 }}>
                  <div style={{ fontWeight: 600, fontSize: 14 }}>{plan?.name || "Service plan"}</div>
                  <div className="dim" style={{ fontSize: 12, marginTop: 2 }}>{plan ? `${usd(Number(plan.price))} · ${INTERVAL_LABEL[plan.interval]}` : ""}</div>
                  <div style={{ fontSize: 11.5, marginTop: 3, display: "flex", gap: 10, flexWrap: "wrap", color: "var(--color-dim)" }}>
                    {m.next_bill_at && <span>Next bill {fmtDate(m.next_bill_at)}</span>}
                    {m.next_visit_at && <span>Next visit {fmtDate(m.next_visit_at)}</span>}
                  </div>
                </div>
                <span style={{ fontSize: 10.5, fontWeight: 700, textTransform: "uppercase", color: sColor, border: `1px solid ${sColor}`, borderRadius: 99, padding: "2px 8px", flexShrink: 0 }}>{m.status === "past_due" ? "Past due" : m.status}</span>
              </div>
              <div className="row" style={{ gap: 6, marginTop: 8 }}>
                {m.status === "paused"
                  ? <button className="bo" style={{ fontSize: 12, padding: "3px 10px", width: "auto" }} disabled={membershipBusy} onClick={() => manageMembership(m.id, "resume")}>Resume</button>
                  : <button className="bo" style={{ fontSize: 12, padding: "3px 10px", width: "auto" }} disabled={membershipBusy} onClick={() => manageMembership(m.id, "pause")}>Pause</button>}
                <button className="br" style={{ fontSize: 12, padding: "3px 10px", width: "auto" }} disabled={membershipBusy} onClick={() => manageMembership(m.id, "cancel")}>Cancel</button>
              </div>
            </div>
          );
        })}

        {enrollOpen && (
          <div style={{ borderTop: "1px solid var(--color-border-dark)", paddingTop: 9, marginTop: 9 }}>
            <div className="dim" style={{ fontSize: 12.5, marginBottom: 8 }}>Pick a plan — the customer enters their card on Stripe&apos;s secure page.</div>
            {activePlans.map((p) => (
              <button key={p.id} className="bo" style={{ width: "100%", display: "flex", justifyContent: "space-between", marginBottom: 6, padding: "9px 12px" }} disabled={membershipBusy} onClick={() => enroll(p.id)}>
                <span>{p.name}</span>
                <span style={{ fontFamily: "Oswald" }}>{usd(Number(p.price))}</span>
              </button>
            ))}
            <button className="bo" style={{ fontSize: 12.5, padding: "4px 10px", width: "auto" }} onClick={() => setEnrollOpen(false)}>Close</button>
          </div>
        )}
      </div>

      {/* Texts on the business number with this customer (none = nothing shown) */}
      {onOpenTexts && <TextsCard customerId={customer.id} variant="card" onOpen={onOpenTexts} />}

      {/* Email campaigns + referrals (nothing shown while both are off) */}
      <CustomerMarketingCard customerId={customer.id} hasEmail={!!(customer.email || "").includes("@")} />

      {/* Related work */}
      <div className="cd mb">
        <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", marginBottom: 8 }}>
          <h4 style={{ fontSize: 15, margin: 0, display: "inline-flex", alignItems: "center", gap: 6 }}>
            <Icon name="doc" size={15} color="var(--color-primary)" />
            {t("cust.relatedWork").replace("{n}", String(allRelated.length))}
          </h4>
          {totalRevenue > 0 && (
            <span className="dim" style={{ fontSize: 13 }}>
              {usd(paidRevenue)} paid · {usd(totalRevenue)} total
            </span>
          )}
        </div>

        {relatedJobs.fuzzy.length > 0 && (
          <div className="statusstrip" style={{
            fontSize: 13, padding: "6px 10px",
            ["--c" as any]: "var(--color-warning)",
            background: "var(--color-warning)11",
            borderRadius: 4, marginBottom: 8,
          }}>
            {t("cust.nameMatched").replace("{n}", String(relatedJobs.fuzzy.length))}
          </div>
        )}

        {allRelated.length === 0 ? (
          <p className="dim" style={{ fontSize: 14, fontStyle: "italic" }}>
            No jobs yet for this customer.
          </p>
        ) : (
          groupedByStatus.map(({ status, jobs: statusJobs }) => (
            <div key={status} style={{ marginBottom: 8 }}>
              <div className="dim" style={{
                fontSize: 12, fontFamily: "Oswald", letterSpacing: ".06em",
                textTransform: "uppercase", marginBottom: 4,
                color: statusColor(status),
              }}>
                {status} ({statusJobs.length})
              </div>
              {statusJobs.map((j) => (
                <div
                  key={j.id}
                  // Tap a row → that job's detail (only when the parent wires it).
                  onClick={onOpenJob ? () => onOpenJob(j.id) : undefined}
                  role={onOpenJob ? "button" : undefined}
                  style={{
                    display: "flex", justifyContent: "space-between", alignItems: "center",
                    fontSize: 14, padding: onOpenJob ? "8px 0" : "4px 0",
                    borderBottom: `1px solid ${border}`,
                    cursor: onOpenJob ? "pointer" : undefined,
                  }}
                >
                  <span style={{ minWidth: 0, flex: 1, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>
                    {j.property || "(no address)"}
                  </span>
                  <span className="dim" style={{ marginLeft: 8 }}>{fmtDate(j.job_date) || fmtDate(j.created_at)}</span>
                  {j.total > 0 && (
                    <span style={{ marginLeft: 8, color: "var(--color-success)", fontFamily: "Oswald" }}>
                      {usd(j.total)}
                    </span>
                  )}
                  {onOpenJob && (
                    <span style={{ marginLeft: 6, display: "inline-flex", flexShrink: 0, color: "var(--color-dim)" }}>
                      <Icon name="next" size={14} />
                    </span>
                  )}
                </div>
              ))}
            </div>
          ))
        )}
      </div>

      {/* Danger zone */}
      <button
        onClick={removeCustomer}
        style={{
          width: "100%", padding: 10, fontSize: 14,
          background: "transparent",
          border: `1px solid var(--color-accent-red)`,
          color: "var(--color-accent-red)",
          borderRadius: 6, fontFamily: "Oswald", letterSpacing: ".04em",
        }}
      >
        Delete Customer
      </button>
    </div>
  );
}

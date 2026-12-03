import { readBlob } from "./job-blob";
import { extractContacts } from "./contact-extract";
/**
 * Resident (tenant) contact for a job — the person LIVING at the property,
 * distinct from the paying client (often a property manager). Stored on the
 * job's rooms JSON blob, no schema change:
 *   - residentName / residentPhone / residentEmail — set by hand on the
 *     Jobs detail screen.
 *   - tenantName / tenantPhone / tenantEmail — stamped automatically by the
 *     AppFolio work-order import.
 * Manual fields win; import fields are the fallback.
 *
 * Review requests (both the automated cron and the manual modal) send to
 * the resident when one is on file — otherwise a PM client would be asked
 * to review their own work order after every job at every property.
 */
export function residentContact(roomsBlob: unknown): { name: string; phone: string; email: string } {
  try {
    const d: Record<string, unknown> = readBlob(roomsBlob);
    const s = (v: unknown) => (typeof v === "string" ? v.trim() : "");
    return {
      name: s(d.residentName) || s(d.tenantName),
      phone: s(d.residentPhone) || s(d.tenantPhone),
      email: s(d.residentEmail) || s(d.tenantEmail),
    };
  } catch {
    return { name: "", phone: "", email: "" };
  }
}

/**
 * The resident for SHOWING a job and for messages a person sends by hand: the
 * saved fields above, and for any field never saved, the tenant written into
 * the work-order text ("Tenant: Mary Jones, (316) 555-0142, mary@x.com" in the
 * request or the job notes). Most property-manager work orders arrive with the
 * tenant only in that text (an assistant or a paste wrote it), so the saved
 * fields were empty on nearly every job (4 of 210, 2026-12-02).
 *
 * Rules:
 *  - Only a LABELED tenant / resident / occupant / renter counts, and a phone
 *    or email only close to that label. An unlabeled number is never taken.
 *  - Per field: a saved value wins; a field saved EMPTY stays empty (that is
 *    how the owner clears a wrong read); only a field never saved is read
 *    from the text.
 *  - `fromText` says something shown came from the text, not the saved fields.
 *
 * AUTOMATIC messages (the review-request cron, automatic texts, matching an
 * incoming text to a job) keep using `residentContact`: nobody is contacted
 * on the strength of a number read out of free text until a person has saved
 * it (editing or confirming it on the job screen saves it).
 */
export function residentOnJob(roomsBlob: unknown): { name: string; phone: string; email: string; fromText: boolean } {
  const saved = residentContact(roomsBlob);
  try {
    const d: Record<string, unknown> = readBlob(roomsBlob);
    const has = (...keys: string[]) => keys.some((k) => typeof d[k] === "string");
    const need = { name: !has("residentName", "tenantName"), phone: !has("residentPhone", "tenantPhone"), email: !has("residentEmail", "tenantEmail") };
    if (!need.name && !need.phone && !need.email) return { ...saved, fromText: false };
    const text = [d.leadDescription, d.jobNotes].filter((v): v is string => typeof v === "string" && !!v.trim()).join("\n");
    if (!text) return { ...saved, fromText: false };
    const found = extractContacts(text, { near: 90 }).resident;
    const out = {
      name: need.name ? found.name : saved.name,
      phone: need.phone ? found.phone : saved.phone,
      email: need.email ? found.email : saved.email,
    };
    return { ...out, fromText: (need.name && !!found.name) || (need.phone && !!found.phone) || (need.email && !!found.email) };
  } catch {
    return { ...saved, fromText: false };
  }
}

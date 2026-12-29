/**
 * What an inspection found, in one place (Inspector's Finish button, the
 * finish sheet, Saved Inspections, tests).
 *
 * A clean walk, where every item passes, is a real result: it can be saved
 * and sent like any other. It just has nothing to QUOTE. "Work" is the same
 * rule the printed report and the AI quote use: an item rated below OK, or an
 * OK item that carries a note ("OK, needs cleaning").
 */
interface Item { condition?: string; notes?: string; comment?: string }
interface Area { items?: Item[] }

/** Items rated Fair, Poor or Damaged (what the Findings count shows). */
export function findingsIn(rooms: Area[] | null | undefined): number {
  return (rooms || []).reduce((s, r) => s + (r.items || []).filter((it) => String(it.condition || "S").toUpperCase() !== "S").length, 0);
}

/** True if there is anything to quote: a finding, or an OK item with a note. */
export function hasQuotableWork(rooms: Area[] | null | undefined): boolean {
  return (rooms || []).some((r) => (r.items || []).some((it) =>
    String(it.condition || "S").toUpperCase() !== "S" || !!String(it.notes ?? it.comment ?? "").trim()));
}

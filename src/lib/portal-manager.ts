/**
 * Property-manager view of the customer portal (2.0 roadmap). A manager
 * (Keyrenter, GRID) is one customer with dozens of properties and a hundred-
 * plus jobs; the regular portal listed every property with every job, so
 * "what's open right now?" meant scrolling the whole history. This module
 * decides when the portal switches to the manager layout and builds its
 * "Open work" list and property search. Pure.
 */
import { readBlob } from "./job-blob";

/** A customer with this many properties gets the manager layout. */
export const MANAGER_MIN_PROPERTIES = 4;

export const isManagerAccount = (propertyCount: number) => propertyCount >= MANAGER_MIN_PROPERTIES;

export interface PortalJobLike {
  id: string;
  status: string;
  property?: string | null;
  trade?: string | null;
  job_date?: string | null;
  created_at?: string | null;
  client_signature?: string | null;
  approved_at?: string | null;
  archived?: boolean | null;
  rooms?: unknown;
}

export type OpenStage = "active" | "scheduled" | "approved" | "requested" | "done";

/** Where a job stands for the manager, or null when it is not open work.
 *  An unsigned quote and an invoice are left out: the portal's "Needs your
 *  attention" already lists those. */
export function openStage(j: PortalJobLike): OpenStage | null {
  if (j.archived) return null;
  switch (j.status) {
    case "active": return "active";
    case "scheduled": return "scheduled";
    case "accepted": return "approved";
    case "quoted": return j.client_signature || j.approved_at ? "approved" : null;
    case "lead": return "requested";
    case "complete": return "done";
    default: return null;
  }
}

const STAGE_RANK: Record<OpenStage, number> = { active: 0, scheduled: 1, approved: 2, requested: 3, done: 4 };

export const STAGE_LABEL: Record<OpenStage, string> = {
  active: "In progress",
  scheduled: "Scheduled",
  approved: "Approved, not scheduled yet",
  requested: "Requested, quote coming",
  done: "Done, invoice coming",
};

/** The manager's work-order number for a job, when Creed knows it. */
export function workOrderNumber(j: PortalJobLike): string {
  const n = readBlob(j.rooms).appfolioWorkOrderNumber;
  return typeof n === "string" ? n.trim() : "";
}

export interface OpenWorkRow<J> { job: J; stage: OpenStage }

/** Open work, most active first; within a stage, scheduled by date (soonest
 *  first), the rest newest first. */
export function openWork<J extends PortalJobLike>(jobs: J[]): OpenWorkRow<J>[] {
  const rows: OpenWorkRow<J>[] = [];
  for (const job of jobs) {
    const stage = openStage(job);
    if (stage) rows.push({ job, stage });
  }
  return rows.sort((a, b) => {
    const r = STAGE_RANK[a.stage] - STAGE_RANK[b.stage];
    if (r) return r;
    if (a.stage === "scheduled") return (a.job.job_date || "").localeCompare(b.job.job_date || "");
    return (b.job.created_at || "").localeCompare(a.job.created_at || "");
  });
}

const words = (s: string) => s.toLowerCase().replace(/[^a-z0-9]+/g, " ").trim();

/** Properties whose address (or a job's WO number there) contains every
 *  word typed. An empty search keeps them all. */
export function searchProperties<G extends { display: string; jobs: PortalJobLike[] }>(groups: G[], q: string): G[] {
  const terms = words(q).split(" ").filter(Boolean);
  if (!terms.length) return groups;
  return groups.filter((g) => {
    const hay = words([g.display, ...g.jobs.map(workOrderNumber)].join(" "));
    return terms.every((t) => hay.includes(t));
  });
}

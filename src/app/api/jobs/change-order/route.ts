import { NextRequest, NextResponse } from "next/server";
import { requireOwner, serviceClient } from "@/lib/api-auth";
import { verifyJobToken } from "@/lib/job-token";
import { verifySession, PORTAL_COOKIE_NAME } from "@/lib/portal-session";
import { decideChangeOrder, coAmountText, type CoAction, type CoVia } from "@/lib/change-orders";
import { notifyQuoteApproved } from "@/lib/notify-server";

export const dynamic = "force-dynamic";

/**
 * Approve, decline or cancel ONE change order on a job (lib/change-orders.ts
 * holds every rule; this only authorizes, loads, writes and notifies).
 *
 * Two callers, told apart by `token`:
 *  - the CUSTOMER on the /status page: the job's signed link token (or a
 *    portal session that owns the job), may approve or decline one that was
 *    sent to them. Approving needs their typed name.
 *  - the OFFICE (owner / manager, signed in): records a yes they were given in
 *    person / by phone / on paper, records a no, or cancels one.
 *
 * Drafting, editing and sending are plain blob writes from the app
 * (patchBlob); they never touch money, so they don't come through here.
 * Approving and cancelling change the job's price, so they are server-side,
 * read-then-write on the server's current row.
 */
interface Body {
  jobId?: string;
  coId?: string;
  action?: CoAction;
  /** Customer: the /status link token. Absent = an office request. */
  token?: string;
  /** Who said yes (customer: typed name; office: the customer's name). */
  name?: string;
  via?: CoVia;
  /** Customer: the price their page showed (refused if it changed since). */
  shownAmount?: number;
}

const trim = (v: unknown): string => (typeof v === "string" ? v.trim() : "");

export async function POST(req: NextRequest) {
  try {
    const body = (await req.json()) as Body;
    const jobId = trim(body.jobId), coId = trim(body.coId);
    const action = body.action === "approve" || body.action === "decline" || body.action === "void" ? body.action : null;
    if (!jobId || !coId || !action) return NextResponse.json({ error: "Missing job, change order or action" }, { status: 400 });
    const name = trim(body.name);
    if (name.length > 100 || /[\u0000-\u001f\u007f]/.test(name) || /^data:/i.test(name)) {
      return NextResponse.json({ error: "Please type a name (up to 100 characters)." }, { status: 400 });
    }

    const token = trim(body.token);
    const portalSession = verifySession(req.cookies.get(PORTAL_COOKIE_NAME)?.value);
    const asCustomer = !!token || (!!portalSession && !req.headers.get("authorization"));

    let office: { orgId: string; userId: string; email?: string | null } | null = null;
    if (!asCustomer) {
      const auth = await requireOwner(req);
      if (auth instanceof NextResponse) return auth;
      office = { orgId: auth.orgId as string, userId: auth.userId, email: auth.email };
    }

    const supabase = serviceClient();
    const { data: jobs, error: getErr } = await supabase
      .from("jobs")
      .select("id, status, org_id, customer_id, rooms, total, total_labor, total_mat, total_hrs, amount_paid, property, client")
      .eq("id", jobId)
      .limit(1);
    if (getErr) return NextResponse.json({ error: getErr.message }, { status: 500 });
    const job = jobs?.[0];
    if (!job || (office && job.org_id !== office.orgId)) return NextResponse.json({ error: "Job not found" }, { status: 404 });

    if (asCustomer) {
      const portalOwnsJob = !!portalSession && !!job.customer_id && portalSession.customer_id === job.customer_id && portalSession.org_id === job.org_id;
      if (!verifyJobToken(jobId, token) && !portalOwnsJob) {
        return NextResponse.json({ error: "This link is invalid or expired. Please ask for a new link." }, { status: 403 });
      }
      if (action === "void") return NextResponse.json({ error: "Not allowed" }, { status: 403 });
      if (action === "approve" && !name) return NextResponse.json({ error: "Please type your full name to approve." }, { status: 400 });
    }

    let by = "";
    if (office) {
      by = office.email || "";
      try {
        const { data: prof } = await supabase.from("profiles").select("name").eq("id", office.userId).limit(1);
        if (prof?.[0]?.name) by = String(prof[0].name);
      } catch { /* email fallback */ }
    }

    const nowIso = new Date().toISOString();
    const result = decideChangeOrder(job, coId, action, {
      who: office ? "office" : "customer",
      nowIso,
      via: office ? (body.via === "phone" || body.via === "paper" ? body.via : "in_person") : "online",
      signer: name || (office ? trim(job.client) : ""),
      by,
    });
    if (!result.ok) {
      return NextResponse.json({ error: result.error, code: result.code, stale: result.code === "state" }, { status: result.code === "not_found" ? 404 : 409 });
    }
    // The customer approves the price THEIR page showed.
    if (asCustomer && action === "approve" && typeof body.shownAmount === "number" && Math.abs(body.shownAmount - result.co.amount) > 0.005) {
      return NextResponse.json({ error: "This change order was updated after you opened it. Reloading so you can see the latest.", stale: true }, { status: 409 });
    }

    const { error: updErr } = await supabase
      .from("jobs")
      .update({ ...result.patch, rooms: JSON.stringify(result.blob) })
      .eq("id", jobId)
      .eq("org_id", job.org_id);
    if (updErr) return NextResponse.json({ error: updErr.message }, { status: 500 });

    // Tell the office when the CUSTOMER answered (never for the office's own entry).
    if (asCustomer) {
      const co = result.co;
      await notifyQuoteApproved(supabase, {
        jobId,
        orgId: job.org_id,
        total: Number(result.patch.total ?? job.total) || 0,
        property: job.property,
        client: job.client,
        changeOrder: { n: co.n, title: co.title, amount: coAmountText(co.amount), declined: action === "decline" },
      });
    }

    return NextResponse.json({ ok: true, changeOrder: result.co, total: result.patch.total ?? job.total });
  } catch (error: unknown) {
    const message = error instanceof Error ? error.message : "Unknown error";
    // eslint-disable-next-line no-console
    console.error("change-order error:", message);
    return NextResponse.json({ error: message }, { status: 500 });
  }
}

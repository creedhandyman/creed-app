// What the review card shows about a business, read from the public view with
// the anon key (the same columns a signed-out visitor can see).

import { createClient } from "@supabase/supabase-js";

export interface ReviewCardOrg {
  name: string | null;
  logo_url: string | null;
  google_review_url: string | null;
}

export async function loadReviewCardOrg(orgId: string | null | undefined): Promise<ReviewCardOrg | null> {
  if (!orgId || !/^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i.test(orgId)) return null;
  const url = process.env.NEXT_PUBLIC_SUPABASE_URL;
  const key = process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY;
  if (!url || !key) return null;
  try {
    const { data } = await createClient(url, key, { auth: { persistSession: false } })
      .from("org_public")
      .select("name, logo_url, google_review_url")
      .eq("id", orgId)
      .maybeSingle();
    return (data as ReviewCardOrg | null) || null;
  } catch {
    return null;
  }
}

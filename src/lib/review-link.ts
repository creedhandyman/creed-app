// The ONE home for the review request a customer receives: the link to the
// business's review card (/review), and the default wording around it.

import { withOptOut } from "./sms-consent";

export const DEFAULT_REVIEW_MESSAGE =
  "Hi {customer_name}, thanks for choosing {business_name} for your {job_property} project. If we earned it, we'd love a quick review.\n{review_link}";

/** The business's review card. It carries their Google button when they've
 *  saved a Google link, and collects an in-app review either way. */
export function reviewCardUrl(origin: string, orgId: string, jobId?: string): string {
  const job = jobId ? `&job=${encodeURIComponent(jobId)}` : "";
  return `${origin}/review?org=${encodeURIComponent(orgId)}${job}`;
}

/** The owner's saved Google review link, or "". Owners often paste it without
 *  "https://", which a page would treat as a path on our own site. */
export function googleReviewLink(raw?: string | null): string {
  const v = (raw || "").trim();
  if (!v || /\s/.test(v)) return "";
  if (/^https?:\/\//i.test(v)) return v;
  return /^[\w-]+(\.[\w-]+)+(\/|$)/.test(v) ? `https://${v}` : "";
}

export interface ReviewMessageVars {
  customer_name: string;
  business_name: string;
  job_property: string;
  review_link: string;
}

/** The message to send. An owner's own template that leaves out {review_link}
 *  still gets the link: a review request without it asks for nothing. */
export function reviewMessage(custom: string | null | undefined, vars: ReviewMessageVars): string {
  let template = custom?.trim() ? custom.trim() : DEFAULT_REVIEW_MESSAGE;
  if (!template.includes("{review_link}")) template += "\n{review_link}";
  return template
    .replace(/\{customer_name\}/g, () => vars.customer_name)
    .replace(/\{business_name\}/g, () => vars.business_name)
    .replace(/\{job_property\}/g, () => vars.job_property)
    .replace(/\{review_link\}/g, () => vars.review_link);
}

/** For a text: put the STOP line ahead of a closing link, so the link stays
 *  last and phones draw it as a card. */
export function reviewSmsBody(message: string, link: string): string {
  if (!link || !message.endsWith(link)) return message;
  return `${withOptOut(message.slice(0, -link.length))}\n${link}`;
}

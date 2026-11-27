// Server-side clarifying questions (agent API draft_quote). Same prompt and
// reader as the app (quote-questions.ts), through callClaude so it is logged
// in ai_usage as "questions".

import { callClaude } from "./anthropic-server";
import { parseQuestions, questionsRequestBody, type QuoteQuestion } from "./quote-questions";

/** null = the call failed (the caller drafts without questions, as before);
 *  [] = nothing worth asking. */
export async function askQuoteQuestions(orgId: string, description: string, photos: string[]): Promise<QuoteQuestion[] | null> {
  try {
    const { status, data } = await callClaude(
      questionsRequestBody(description, photos.filter((p) => /^https:\/\//.test(p))),
      { orgId, callType: "questions" },
      { deadlineMs: 60_000 },
    );
    if (status !== 200 || !data || data.error || data.stop_reason === "refusal") return null;
    const text = Array.isArray(data.content)
      ? (data.content as { type?: string; text?: string }[]).filter((b) => b?.type === "text").map((b) => b.text || "").join("\n")
      : "";
    if (!text.includes("{")) return null;
    return parseQuestions(text);
  } catch {
    return null;
  }
}

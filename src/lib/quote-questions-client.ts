// The app's clarifying-questions call (see quote-questions.ts for what it asks
// and how the reply is read). Logged in ai_usage as "questions".

import { apiFetch } from "./api";
import { aiText } from "./parser";
import { parseQuestions, questionsRequestBody, type QuoteQuestion } from "./quote-questions";

/** null = the call failed (network / refusal / unreadable) — the caller goes
 *  straight to pricing, exactly as before this step existed. [] = the AI had
 *  nothing worth asking. */
export async function aiClarifyQuestions(description: string, photos: string[]): Promise<QuoteQuestion[] | null> {
  try {
    const res = await apiFetch("/api/ai", {
      method: "POST",
      headers: { "Content-Type": "application/json", "x-creed-call-type": "questions" },
      body: JSON.stringify(questionsRequestBody(description, photos)),
    });
    if (!res.ok) return null;
    const data = await res.json();
    if (data?.error || data?.stop_reason === "refusal") return null;
    const text = aiText(data.content);
    if (!text.includes("{")) return null;
    return parseQuestions(text);
  } catch {
    return null;
  }
}

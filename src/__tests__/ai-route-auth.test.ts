/**
 * /api/ai (2.0 sweep): only members of a business, and usage is always logged
 * against the caller's own business, never the x-creed-org header.
 */
let prof: { userId: string; orgId: string | null; role: string | null } | null = null;
const callClaude = jest.fn(async () => ({ status: 200, data: { ok: true } }));
jest.mock("@/lib/api-auth", () => ({ getAuthedProfile: async () => prof }));
jest.mock("@/lib/anthropic-server", () => ({ callClaude: (...a: unknown[]) => (callClaude as unknown as (...x: unknown[]) => unknown)(...a) }));
import { POST } from "@/app/api/ai/route";

const req = (headers: Record<string, string> = {}) => ({
  headers: { get: (k: string) => headers[k.toLowerCase()] ?? null },
  text: async () => JSON.stringify({ model: "claude-sonnet-5-5", max_tokens: 10, messages: [] }),
}) as never;

beforeEach(() => { process.env.ANTHROPIC_API_KEY = "k"; callClaude.mockClear(); });

test("no business → 403, Claude never called", async () => {
  prof = { userId: "u1", orgId: null, role: null };
  const r = await POST(req());
  expect(r.status).toBe(403);
  expect(callClaude).not.toHaveBeenCalled();
});

test("usage goes to the caller's own business, whatever x-creed-org says", async () => {
  prof = { userId: "u1", orgId: "mine", role: "owner" };
  await POST(req({ "x-creed-org": "someone-else" }));
  expect(callClaude).toHaveBeenCalledWith(expect.anything(), expect.objectContaining({ orgId: "mine" }));
});

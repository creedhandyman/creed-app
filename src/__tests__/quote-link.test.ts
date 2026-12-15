/**
 * get_quote_link (lib/agent/quote-link.ts): a quote's approve-and-sign link
 * for the Agent API, so an assistant or another app can send it its own way.
 */
import { approvalLink, parseQuoteRef, quoteNumber } from "@/lib/agent/quote-link";
import { verifyJobToken } from "@/lib/job-token";
import { TOOLS, toolByName } from "@/lib/agent/server";

jest.mock("@/lib/supabase", () => ({ db: {}, supabase: {} }));
jest.mock("@/lib/api", () => ({ apiFetch: jest.fn() }));
jest.mock("@/lib/api-auth", () => ({ serviceClient: () => { throw new Error("no db in tests"); } }));
jest.mock("@/lib/notify-server", () => ({ dispatchNotifications: jest.fn(), resolveRecipients: jest.fn(async () => []) }));
jest.mock("@/lib/anthropic-server", () => ({ callClaude: jest.fn() }));

const ID = "a034eebb-0000-4000-8000-000000000001";
const OTHER = "e923a18d-0000-4000-8000-000000000002";

beforeAll(() => {
  process.env.PORTAL_SESSION_SECRET = "test-secret";
  process.env.NEXT_PUBLIC_SITE_URL = "https://www.creedhm.com";
});

describe("parseQuoteRef", () => {
  it("takes a job id", () => {
    expect(parseQuoteRef(ID)).toEqual({ kind: "id", id: ID });
    expect(parseQuoteRef(ID.toUpperCase())).toEqual({ kind: "id", id: ID });
  });
  it.each(["QT-A034EE", "qt-a034ee", "QT A034EE", "QT#a034ee", "a034ee", " QT-A034EE "])("takes the quote number %p", (s) => {
    expect(parseQuoteRef(s)).toEqual({
      kind: "prefix", prefix: "a034ee",
      lo: "a034ee00-0000-0000-0000-000000000000", hi: "a034eeff-ffff-ffff-ffff-ffffffffffff",
    });
  });
  it("the range holds the real id", () => {
    const r = parseQuoteRef("QT-A034EE");
    if (!r || r.kind !== "prefix") throw new Error("expected a prefix");
    expect(ID >= r.lo && ID <= r.hi).toBe(true);
  });
  it.each(["", "QT-", "QT-A034E", "QT-A034EEB", "QT-ZZZZZZ", "1539 S Emporia", null, 42])("refuses %p", (s) => {
    expect(parseQuoteRef(s)).toBeNull();
  });
});

describe("approvalLink", () => {
  it("is the same signed /status link Creed's Send uses", () => {
    const url = new URL(approvalLink(ID));
    expect(url.origin + url.pathname).toBe("https://www.creedhm.com/status");
    expect(url.searchParams.get("job")).toBe(ID);
    expect(verifyJobToken(ID, url.searchParams.get("t"))).toBe(true);
    expect(verifyJobToken(OTHER, url.searchParams.get("t"))).toBe(false);
  });
  it("prints the quote number like the quote does", () => {
    expect(quoteNumber(ID)).toBe("QT-A034EE");
  });
});

describe("the tool", () => {
  it("is offered on the quotes:draft scope, for REST and MCP alike", () => {
    expect(toolByName("get_quote_link")).toMatchObject({ scope: "quotes:draft" });
    expect(TOOLS.filter((t) => t.scope === "quotes:draft").map((t) => t.name)).toEqual(["get_quote_link", "draft_quote"]);
  });
});

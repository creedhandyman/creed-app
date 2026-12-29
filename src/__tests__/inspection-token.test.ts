

beforeAll(() => { process.env.PORTAL_SESSION_SECRET = "test-secret"; });

test("an inspection token opens only that job's inspection", async () => {
  const { signInspectionToken, verifyInspectionToken } = await import("@/lib/job-token");
  const t = signInspectionToken("job-1");
  expect(verifyInspectionToken("job-1", t)).toBe(true);
  expect(verifyInspectionToken("job-2", t)).toBe(false);
  expect(verifyInspectionToken("job-1", "")).toBe(false);
  expect(verifyInspectionToken("job-1", null)).toBe(false);
});

test("a quote-approval token can't open an inspection, nor the reverse", async () => {
  const { signJobToken, signInspectionToken, verifyInspectionToken, verifyJobToken } = await import("@/lib/job-token");
  expect(verifyInspectionToken("job-1", signJobToken("job-1"))).toBe(false);
  expect(verifyJobToken("job-1", signInspectionToken("job-1"))).toBe(false);
});

/**
 * Ask Grizz phase 4 — what is read aloud, the "open the chat from anywhere"
 * state, and the brief's place in the prompt.
 */
import { GRIZZ_PITCH, GRIZZ_PITCH_MALE, GRIZZ_RATE, MAX_SPOKEN_CHARS, isMaleVoice, isSmoothVoice, pickVoice, speakable, spokenChunks, turnText } from "@/lib/grizz/speak";
import { useGrizzUi } from "@/lib/grizz/ui";
import { systemPrompt } from "@/lib/grizz/turn";

const JOB = "11111111-2222-4333-8444-555555555555";

describe("speakable: what the voice reads", () => {
  it("reads a link's label, never its id or markup", () => {
    const out = speakable(`Dana is on [[job:${JOB}|the Birch Ln job]] today. See [[open:jobs:unpaid|unpaid invoices]].`);
    expect(out).toBe("Dana is on the Birch Ln job today. See unpaid invoices.");
    expect(out).not.toContain(JOB);
    expect(speakable("Odd [[thing]] here")).toBe("Odd here.");
  });
  it("drops bold marks and turns list lines into sentences", () => {
    expect(speakable("**3 visits** today:\n- 9:00 AM Dana White\n- 1:30 PM Pat Hall\n2. Send the Miller quote"))
      .toBe("3 visits today: 9:00 AM Dana White. 1:30 PM Pat Hall. Send the Miller quote.");
  });
  it("stops a long answer at a sentence end", () => {
    const long = Array.from({ length: 60 }, (_, i) => `Line number ${i} is here.`).join(" ");
    const out = speakable(long);
    expect(out.length).toBeLessThanOrEqual(MAX_SPOKEN_CHARS);
    expect(out.endsWith("here.")).toBe(true);
  });
  it("has nothing to say for nothing", () => {
    expect(speakable("")).toBe("");
    expect(speakable("  \n ")).toBe("");
  });
  it("turnText takes the words of a turn, not its tool calls", () => {
    expect(turnText([{ type: "text", text: "Moved it." }, { type: "tool_use", id: "a", name: "move_visit", input: {} }, { type: "text", text: "Anything else?" }])).toBe("Moved it.\nAnything else?");
    expect(turnText("plain")).toBe("");
    expect(turnText([{ type: "tool_use", id: "a", name: "x", input: {} }])).toBe("");
  });
});

describe("Grizz's voice is a deep man's voice", () => {
  const v = (name: string, lang: string, voiceURI = name) => ({ name, lang, voiceURI });
  it("picks a man's voice in the right language, home region first", () => {
    const voices = [v("Microsoft Zira - English (United States)", "en-US"), v("Google UK English Male", "en-GB"), v("Microsoft David - English (United States)", "en-US"), v("Jorge", "es-ES")];
    expect(pickVoice(voices, "en")?.name).toMatch(/David/);
    expect(pickVoice(voices, "es")?.name).toBe("Jorge");
    expect(pickVoice([v("Google UK English Male", "en-GB"), v("Samantha", "en-US")], "en")?.name).toBe("Google UK English Male");
  });
  it("knows Android's unnamed voices by their code, and never takes a woman's", () => {
    expect(isMaleVoice(v("English United States", "en_US", "en-us-x-iom-local"))).toBe(true);
    expect(isMaleVoice(v("English United States", "en_US", "en-us-x-sfg-local"))).toBe(false);
    expect(isMaleVoice(v("Google UK English Female", "en-GB"))).toBe(false);
    expect(isMaleVoice(v("Samantha", "en-US"))).toBe(false);
    expect(pickVoice([v("English United States", "en_US", "en-us-x-sfg-local"), v("English United States", "en_US", "en-us-x-iom-local")], "en")?.voiceURI).toBe("en-us-x-iom-local");
  });
  it("prefers the smoother kind of voice, and only eases the pitch down", () => {
    const voices = [v("Microsoft David - English (United States)", "en-US"), v("Microsoft Guy Online (Natural) - English (United States)", "en-US"), v("Microsoft Aria Online (Natural) - English (United States)", "en-US")];
    expect(pickVoice(voices, "en")?.name).toMatch(/Guy Online/);
    expect(isSmoothVoice(voices[1])).toBe(true);
    expect(isSmoothVoice(voices[0])).toBe(false);
    // A smooth man's voice abroad still beats a plain one at home.
    expect(pickVoice([v("Microsoft David", "en-US"), v("Daniel (Enhanced)", "en-GB")], "en")?.name).toBe("Daniel (Enhanced)");
    // No man's voice: a smooth unnamed voice beats the default, a woman's never does.
    expect(pickVoice([v("Samantha (Enhanced)", "en-US"), v("Voice 3 (Premium)", "en-US")], "en")?.name).toBe("Voice 3 (Premium)");
    expect(pickVoice([v("Samantha (Enhanced)", "en-US")], "en")).toBeNull();
    // Far-down pitch is what sounds like a robot.
    expect(GRIZZ_PITCH).toBeGreaterThanOrEqual(0.75);
    expect(GRIZZ_PITCH_MALE).toBeGreaterThanOrEqual(0.9);
  });
  it("cuts an answer into whole sentences, a short one first", () => {
    const words = "Two visits today. Dana White at 8:30 AM with Alex. Lotus Dr at 1:00 PM. Alex is on the clock. Two new leads are waiting, start there.";
    const chunks = spokenChunks(words);
    expect(chunks.join(" ")).toBe(words);
    expect(chunks[0].length).toBeLessThanOrEqual(50);
    expect(chunks.every((c) => /[.!?]$/.test(c))).toBe(true);
    expect(spokenChunks("No full stop here")).toEqual(["No full stop here"]);
    expect(spokenChunks("")).toEqual([]);
    expect(spokenChunks("It costs $1,250.50 in all. Done.")).toEqual(["It costs $1,250.50 in all. Done."]);
  });
  it("with no man's voice on the phone, uses the default and pitches it lower", () => {
    expect(pickVoice([v("Samantha", "en-US"), v("Jorge", "es-ES")], "en")).toBeNull();
    expect(pickVoice([], "en")).toBeNull();
    expect(GRIZZ_PITCH).toBeLessThan(GRIZZ_PITCH_MALE);
    expect(GRIZZ_PITCH_MALE).toBeLessThan(1);
    expect(GRIZZ_RATE).toBeLessThan(1);
  });
});

describe("the chat can be opened from anywhere", () => {
  beforeEach(() => useGrizzUi.getState().setHosted(true));
  it("a question handed in is taken once", () => {
    const ui = useGrizzUi.getState();
    ui.openChat("  Give me today's brief. ");
    expect(useGrizzUi.getState().open).toBe(true);
    expect(ui.takeAsk()).toBe("Give me today's brief.");
    expect(ui.takeAsk()).toBe("");
  });
  it("opening plain carries no question; closing clears one that was never taken", () => {
    const ui = useGrizzUi.getState();
    ui.openChat("brief");
    ui.closeChat();
    ui.openChat();
    expect(ui.takeAsk()).toBe("");
  });
  it("the guide and the chat are never open together", () => {
    const ui = useGrizzUi.getState();
    ui.openChat();
    ui.openGuide();
    expect([useGrizzUi.getState().open, useGrizzUi.getState().guide]).toEqual([false, true]);
    ui.openChat();
    expect([useGrizzUi.getState().open, useGrizzUi.getState().guide]).toEqual([true, false]);
  });
  it("with no host on screen nothing stays open", () => {
    const ui = useGrizzUi.getState();
    ui.openChat("brief");
    ui.setHosted(false);
    const s = useGrizzUi.getState();
    expect([s.hosted, s.open, s.guide, s.ask]).toEqual([false, false, false, ""]);
  });
});

describe("the brief", () => {
  it("is described in the prompt: lookups to run, short, no actions", () => {
    const p = systemPrompt({ bizName: "Ridgeline", userName: "Sam", today: "2026-12-01", weekday: "Tuesday", tz: "America/Chicago", lang: "en" });
    expect(p).toMatch(/today's brief/);
    expect(p).toMatch(/business_summary, list_schedule for today and whos_on_clock/);
    expect(p).toMatch(/at most six short lines/);
    expect(p).toMatch(/Do not offer actions in a brief/);
  });
});

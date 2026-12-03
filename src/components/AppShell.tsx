"use client";
import { useState, useEffect, useRef } from "react";
import { useStore } from "@/lib/store";
import VerticalNav from "./VerticalNav";
import Settings from "./Settings";
import Dashboard from "./screens/Dashboard";
import QuoteForge from "./screens/QuoteForge";
import Jobs from "./screens/Jobs";
import Schedule from "./screens/Schedule";
import TimerScreen from "./screens/Timer";
import Payroll from "./screens/Payroll";
import Quests from "./screens/Quests";
import Mileage from "./screens/Mileage";
import CrewMap from "./screens/CrewMap";
import Troubleshoot from "./screens/Troubleshoot";
import Financials from "./screens/Financials";
import Operations from "./screens/Operations";
import WorkVision from "./screens/WorkVision";
import MoreHub from "./screens/MoreHub";
import FlipAnalyzer from "./screens/FlipAnalyzer";
import Texts from "./screens/Texts";
import Coachmark from "./Coachmark";
import OfflineBanner from "./OfflineBanner";
import GrizzHost from "./GrizzHost";
import { isBackStop, pushEntry, resetBackCount } from "@/lib/back-layer";
import { useGrizzUi } from "@/lib/grizz/ui";
import { t } from "@/lib/i18n";
import { setNavIntent } from "@/lib/nav-intent";
import { useCrewHeartbeat } from "@/lib/crew-heartbeat";
import { installGcalKick } from "@/lib/gcal-kick";
import { useTextsUnreadPoll, TEXTS_TAB_VISIBLE } from "@/lib/texts-client";

export default function AppShell() {
  const [page, setPage] = useState("dash");
  const [showSettings, setShowSettings] = useState(false);
  const [editJobId, setEditJobId] = useState<string | null>(null);
  const [scheduleJobName, setScheduleJobName] = useState<string | null>(null);
  const [scheduleJobId, setScheduleJobId] = useState<string | null>(null);
  // Deep-link target for the Jobs detail screen (tapping a notification on
  // the dashboard opens that job). Jobs seeds its detail state from this on
  // mount, then clears it so a later plain nav to Jobs opens the list.
  const [jobDetailId, setJobDetailId] = useState<string | null>(null);
  // Deep-link target sub-tab for Operations (the More hub's Customers tile
  // opens Operations on its customers sub-tab).
  const [opsInitialTab, setOpsInitialTab] = useState<string | null>(null);
  // Deep-link target for Texts: a push opens a phone number's conversation,
  // a bell row opens its job's conversation.
  const [textsTarget, setTextsTarget] = useState<{ phone?: string; jobId?: string; at?: string; onJob?: string } | null>(null);
  const user = useStore((s) => s.user)!;
  const textingOn = useStore((s) => s.org?.auto_sms_enroute === true);
  const darkMode = useStore((s) => s.darkMode);
  // Bumped when the CURRENT tab is tapped again → the screen remounts at its
  // top level (job list, Ops hub…), the way phone apps behave. Not for the
  // quote editor, where a remount would throw away unsaved edits.
  const [resetKey, setResetKey] = useState(0);

  const isAdmin = user.role === "owner" || user.role === "manager";

  // Live crew location: a fix every few minutes while THIS phone is on the
  // clock with the app open (never off the clock / in the background).
  useCrewHeartbeat(!!user.org_id);
  // Schedule writes → sync Google Calendar soon (no-op when not connected).
  useEffect(() => installGcalKick(), []);
  // Unread customer texts on the More tab (only businesses that text).
  useTextsUnreadPoll(textingOn && TEXTS_TAB_VISIBLE);

  // ── Hardware/gesture back = in-app back (Android PWA) ──────────────
  // The app navigates by state, not URLs, so the system back button saw an
  // empty browser history and CLOSED the app. Every in-app navigation now
  // pushes a same-URL history entry ({ creedPage } / { creedSettings });
  // popstate restores that entry's screen instead of exiting. Backing past
  // the dashboard's seed entry still exits — the expected Android behavior.
  const fromPop = useRef(false);
  useEffect(() => {
    // Seed the first entry so the earliest back has state to land on.
    // Deferred a tick: Next's app router sets up its history state in a
    // PARENT effect, which runs after this child effect. Seeding first left
    // the entry without Next's internal state, and Next hard-RELOADS the page
    // when back lands on such an entry (back to the dashboard reloaded the
    // app). Merging into Next's state keeps its markers.
    const seed = setTimeout(() => {
      const cur = window.history.state && typeof window.history.state === "object" ? window.history.state : {};
      // creedDepth: a reload keeps the entries underneath, so keep the count.
      window.history.replaceState({ ...cur, creedPage: "dash", creedDepth: cur.creedDepth ?? 0 }, "");
      // Onboarding can ask to land on the quote screen first (one-shot,
      // sessionStorage). It goes ON TOP of the dashboard entry, so back
      // returns Home. Only "qf" is honoured.
      let sp: string | null = null;
      try { sp = sessionStorage.getItem("c_start_page"); if (sp) sessionStorage.removeItem("c_start_page"); } catch { /* storage blocked */ }
      if (sp === "qf") { pushEntry({ ...cur, creedPage: "qf" }); setPage("qf"); }
      // A text-reply push opens "/?texts=<phone>": land on that conversation
      // (on top of Home, so back returns there) and tidy the address.
      const qs = new URLSearchParams(window.location.search);
      const tp = qs.get("texts");
      // An agent's quote link opens "/?job=<id>": land on that job (Jobs tab,
      // on top of Home) and tidy the address.
      const jp = qs.get("job");
      if (!tp && jp && /^[0-9a-f-]{36}$/i.test(jp)) {
        window.history.replaceState({ ...cur, creedPage: "dash", creedDepth: cur.creedDepth ?? 0 }, "", "/");
        pushEntry({ ...cur, creedPage: "jobs" });
        setNavIntent({ page: "jobs", jobId: jp });
        setPage("jobs");
      }
      if (tp) {
        window.history.replaceState({ ...cur, creedPage: "dash", creedDepth: cur.creedDepth ?? 0 }, "", "/");
        pushEntry({ ...cur, creedPage: "texts" });
        setTextsTarget({ phone: tp });
        setPage("texts");
      }
    }, 0);
    const onPop = (e: PopStateEvent) => {
      // Second back in a row: Home, with every sheet and level closed.
      if (isBackStop(e)) {
        setShowSettings(false);
        setPage("dash");
        setResetKey((k) => k + 1);
        setEditJobId(null);
        setJobDetailId(null);
        useGrizzUi.getState().closeChat();
        useGrizzUi.getState().closeGuide();
        window.scrollTo(0, 0);
        return;
      }
      const st = (e.state || {}) as { creedPage?: string; creedSettings?: boolean };
      fromPop.current = true;
      if (st.creedSettings) {
        setShowSettings(true);
      } else {
        setShowSettings(false);
        setPage(st.creedPage || "dash");
        window.scrollTo(0, 0);
      }
      fromPop.current = false;
    };
    window.addEventListener("popstate", onPop);
    return () => { clearTimeout(seed); window.removeEventListener("popstate", onPop); };
  }, []);

  // Settings is an overlay, not a page — it gets its own history entry so
  // hardware back closes it; the X button walks the same path (history.back)
  // so the entry is always consumed either way.
  const openSettingsNav = () => {
    resetBackCount();
    pushEntry({ creedSettings: true });
    setShowSettings(true);
  };

  const goToEditJob = (jobId: string) => {
    setEditJobId(jobId);
    setPage("qf");
  };

  const goToPage = (p: string) => {
    // Block restricted pages for techs/apprentices. Ops is NOT in this
    // list anymore — it's the home of the HR sub-tab, which is open to
    // everyone (per-sub-tab admin gating lives inside Operations.tsx).
    if (!isAdmin && ["payroll", "financials"].includes(p)) {
      setPage("dash");
      return;
    }
    if (p === page && !fromPop.current && p !== "qf") {
      setResetKey((k) => k + 1);
      setJobDetailId(null);
      window.scrollTo(0, 0);
      return;
    }
    if (p !== "qf") setEditJobId(null);
    // Record the navigation in browser history (unless we're HANDLING a
    // back/forward right now) so the system back button retraces screens.
    if (!fromPop.current && p !== page) { resetBackCount(); pushEntry({ creedPage: p }); }
    // Scroll to top when switching screens
    window.scrollTo(0, 0);
    if (p !== "sched") setScheduleJobName(null);
    setPage(p);
  };

  // Open Operations, optionally deep-linked to a sub-tab (More hub -> Customers).
  const goToOps = (tab?: string) => {
    setOpsInitialTab(tab ?? null);
    goToPage("ops");
  };

  // Open Texts, optionally on one conversation (notification / push).
  const goToTexts = (target?: { phone?: string; jobId?: string; at?: string; onJob?: string }) => {
    setTextsTarget(target || null);
    goToPage("texts");
  };

  // Open a specific job's detail screen (from a notification).
  const goToJob = (jobId: string) => {
    setJobDetailId(jobId);
    goToPage("jobs");
  };

  if (showSettings) {
    return (
      <div style={{ minHeight: "100vh", background: darkMode ? "#0a0a0f" : "#f0f2f5" }}>
        <Settings onClose={() => window.history.back()} />
      </div>
    );
  }

  const renderPage = () => {
    switch (page) {
      case "dash":
        return <Dashboard setPage={goToPage} openSettings={openSettingsNav} openJob={goToJob} openOps={goToOps} openTexts={goToTexts} />;
      case "qf":
        return <QuoteForge setPage={goToPage} editJobId={editJobId} clearEditJob={() => setEditJobId(null)} />;
      case "jobs":
        return <Jobs setPage={goToPage} onEditJob={isAdmin ? goToEditJob : undefined} onScheduleJob={(name: string, id?: string) => { setScheduleJobName(name); setScheduleJobId(id || null); goToPage("sched"); }} initialDetailJobId={jobDetailId} clearInitialDetail={() => setJobDetailId(null)} openOps={goToOps} openTexts={goToTexts} />;
      case "sched":
        return <Schedule setPage={goToPage} preSelectJob={scheduleJobName} preSelectJobId={scheduleJobId} />;
      case "time":
        return <TimerScreen setPage={goToPage} />;
      case "payroll":
        return isAdmin ? <Payroll /> : <Dashboard setPage={goToPage} openSettings={openSettingsNav} openJob={goToJob} openOps={goToOps} />;
      case "ops":
        // Open to everyone — Operations.tsx filters its sub-tabs by role
        // so non-admins only see HR (the consolidated time-off home).
        return <Operations setPage={goToPage} initialTab={opsInitialTab ?? undefined} openTexts={goToTexts} />;
      case "workvision":
        return <WorkVision setPage={goToPage} />;
      case "quests":
        return <Quests openOps={goToOps} />;
      case "mileage":
        return <Mileage setPage={goToPage} />;
      case "map":
        // Everyone's clock-in locations — owners/managers only.
        return isAdmin ? <CrewMap setPage={goToPage} /> : <Dashboard setPage={goToPage} openSettings={openSettingsNav} openJob={goToJob} openOps={goToOps} />;
      case "troubleshoot":
        return <Troubleshoot setPage={goToPage} />;
      case "financials":
        return isAdmin ? <Financials setPage={goToPage} /> : <Dashboard setPage={goToPage} openSettings={openSettingsNav} openJob={goToJob} openOps={goToOps} />;
      case "flip":
        // Flip Mode deals are investor money — owners/managers only.
        return isAdmin ? <FlipAnalyzer setPage={goToPage} /> : <Dashboard setPage={goToPage} openSettings={openSettingsNav} openJob={goToJob} openOps={goToOps} />;
      case "texts":
        return <Texts openJob={goToJob} initial={textsTarget} clearInitial={() => setTextsTarget(null)} />;
      case "more":
        return <MoreHub setPage={goToPage} openSettings={openSettingsNav} openOps={goToOps} />;
      default:
        return <Dashboard setPage={goToPage} openSettings={openSettingsNav} openJob={goToJob} openOps={goToOps} />;
    }
  };

  return (
    <div style={{ minHeight: "100vh", background: darkMode ? "#0a0a0f" : "#f0f2f5" }}>
      <OfflineBanner />
      <VerticalNav page={page} setPage={goToPage} isAdmin={isAdmin} opsTab={opsInitialTab} openOps={goToOps} openSettings={openSettingsNav} />
      <div className="mc" key={`${page}:${resetKey}`}>{renderPage()}</div>
      {/* Ask Grizz: one chat over every screen (owner / manager). */}
      {isAdmin && <GrizzHost setPage={goToPage} page={page} opsTab={opsInitialTab} />}
      {/* The "quote" tip is mounted inside QuoteForge's hub (not here) so it
          doesn't float over the editor / inspection / Voice Walk sub-screens. */}
      {/* Crew can't dispatch, so they get their own schedule tip (own id). */}
      {page === "sched" && (isAdmin
        ? <Coachmark id="schedule_v3" text={t("tip.scheduleAdmin")} />
        : <Coachmark id="schedule_crew" text={t("tip.scheduleCrew")} />)}
      {page === "time" && <Coachmark id="workmode" text={t("tip.workmode")} />}
    </div>
  );
}

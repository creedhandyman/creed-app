"use client";
import { useEffect } from "react";
import { useBackLayer } from "@/lib/back-layer";
import { useGrizzUi } from "@/lib/grizz/ui";
import GrizzChat from "./GrizzChat";
import UserGuideModal from "./UserGuideModal";

/**
 * The ONE Ask Grizz chat (and the "How Creed works" guide it links to), drawn
 * over whatever screen is showing. AppShell mounts it for owners / managers;
 * the header button, the More tile and Home's brief row open it through
 * lib/grizz/ui.ts.
 */
export default function GrizzHost({ setPage, page, opsTab }: {
  setPage: (p: string) => void;
  /** The screen the chat is opened over: its ready-made questions follow it. */
  page?: string;
  opsTab?: string | null;
}) {
  const { open, guide, setHosted, closeChat, openGuide, closeGuide } = useGrizzUi();
  useEffect(() => { setHosted(true); return () => setHosted(false); }, [setHosted]);
  // Android back closes the chat / guide instead of leaving the screen.
  useBackLayer(open, closeChat);
  useBackLayer(guide, closeGuide);

  // A link in the chat goes to another screen. Closing the chat hands its
  // history entry back a moment later (useBackLayer); going to the new screen
  // before that lands would have the new screen's entry handed back instead.
  // So: close, wait for that step back, then go.
  const go = (p: string) => {
    closeChat();
    let done = false;
    const run = () => {
      if (done) return;
      done = true;
      window.removeEventListener("popstate", run);
      setPage(p);
    };
    window.addEventListener("popstate", run);
    setTimeout(run, 400);
  };

  return (
    <>
      {open && <GrizzChat onClose={closeChat} setPage={go} openGuide={openGuide} page={page} opsTab={opsTab} />}
      {guide && <UserGuideModal onClose={closeGuide} />}
    </>
  );
}

"use client";
import { useEffect, useState } from "react";

/**
 * The loading screen of the customer pages. On a weak signal a request can
 * hang for minutes, so after a while it says so and offers a fresh start
 * instead of a word that never changes (or a blank page).
 */
const SLOW_MS = 10_000;

export default function PublicLoading() {
  const [slow, setSlow] = useState(false);
  useEffect(() => {
    const id = setTimeout(() => setSlow(true), SLOW_MS);
    return () => clearTimeout(id);
  }, []);
  return (
    <div className="pub" style={{ display: "flex", alignItems: "center", justifyContent: "center" }}>
      <div role="status" style={{ textAlign: "center", maxWidth: 340 }}>
        <div style={{ color: "#7fb6ff", fontFamily: "Oswald, sans-serif", fontSize: 20 }}>{slow ? "Still loading…" : "Loading…"}</div>
        {slow && (
          <>
            <p style={{ color: "#b6b6c4", fontSize: 16, lineHeight: 1.5, margin: "8px 0 18px" }}>Your signal may be weak.</p>
            <button className="btn glow-blue" onClick={() => window.location.reload()}>Try again</button>
          </>
        )}
      </div>
    </div>
  );
}

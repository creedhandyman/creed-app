"use client";
/**
 * "This page didn't load" for the customer pages. A dropped connection or a
 * server hiccup is not a bad link, so never say "not found" for it: say it
 * didn't load and give a button that tries again.
 */
export default function PublicLoadError({ children }: { children?: React.ReactNode }) {
  return (
    <div className="pub" style={{ display: "flex", alignItems: "center", justifyContent: "center" }}>
      <div role="alert" style={{ textAlign: "center", maxWidth: 340 }}>
        <div aria-hidden="true" style={{ fontSize: 48, marginBottom: 12 }}>📶</div>
        <h1 style={{ fontFamily: "Oswald, sans-serif", fontSize: 24, color: "#ffb86b", textTransform: "uppercase" }}>This page didn&apos;t load</h1>
        <p style={{ color: "#b6b6c4", fontSize: 16, lineHeight: 1.5, margin: "8px 0 18px" }}>
          Your link is fine. Check your signal, then try again.
        </p>
        <button className="btn glow-blue" onClick={() => window.location.reload()}>Try again</button>
        {children}
      </div>
    </div>
  );
}

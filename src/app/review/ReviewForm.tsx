"use client";
import { useState, useEffect, useRef } from "react";
import { useSearchParams } from "next/navigation";
import { db, supabase } from "@/lib/supabase";
import type { Profile, Organization } from "@/lib/types";
import { Suspense } from "react";
import { Icon } from "@/components/Icon";
import { googleReviewLink } from "@/lib/review-link";

function ReviewContent() {
  const params = useSearchParams();
  const orgId = params.get("org");

  const [name, setName] = useState("");
  const [rating, setRating] = useState(0);
  const [text, setText] = useState("");
  const [selectedEmployees, setSelectedEmployees] = useState<string[]>([]);
  const [employees, setEmployees] = useState<Profile[]>([]);
  const [orgData, setOrgData] = useState<Organization | null>(null);
  const [submitted, setSubmitted] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [failed, setFailed] = useState(false);
  const sending = useRef(false);

  useEffect(() => {
    if (orgId) {
      db.get<Organization>("org_public", { id: orgId }).then((orgs) => {
        if (orgs.length) setOrgData(orgs[0]);
      });
      // Public page (signed-out customers): the anon role may only read a
      // few profile columns, so ask for exactly those — select * is denied.
      supabase.from("profiles").select("id, name").eq("org_id", orgId).then(({ data }) => {
        setEmployees(((data || []) as Profile[]).filter((p) => p.name?.trim()));
      });
    } else {
      // No org specified — don't load any employees to prevent cross-org data leak
      setEmployees([]);
    }
  }, [orgId]);

  const toggleEmployee = (empName: string) => {
    setSelectedEmployees((prev) =>
      prev.includes(empName)
        ? prev.filter((n) => n !== empName)
        : [...prev, empName]
    );
  };

  const submit = async () => {
    if (!name || !rating || !text || sending.current) return;
    sending.current = true;
    setFailed(false);
    setSubmitting(true);
    // null = it didn't save. Keep what they wrote and say so.
    const saved = await db.post("reviews", {
      client_name: name,
      review_text: text,
      rating,
      employee_names: selectedEmployees.join(", "),
      ...(orgId ? { org_id: orgId } : {}),
    });
    sending.current = false;
    setSubmitting(false);
    if (saved) setSubmitted(true);
    else setFailed(true);
  };

  // Optional public Google review link (set per-org in Ops → Settings).
  const googleUrl = googleReviewLink(orgData?.google_review_url);

  return (
    <div className="pub">
      <div className="pub-wrap">
        {/* Brand header */}
        <div className="bh">
          <div className="logo">
            {orgData?.logo_url
              ? <img src={orgData.logo_url} alt="" onError={(e) => ((e.target as HTMLImageElement).style.display = "none")} />
              : (orgData?.name?.[0]?.toUpperCase() || "C")}
          </div>
          <div className="nm">{orgData?.name || "Leave a Review"}</div>
          {orgData?.phone && <div className="ph">{orgData.phone}</div>}
        </div>

        {submitted ? (
          <div className="card" style={{ textAlign: "center", padding: 28 }}>
            <div style={{ fontSize: 48, marginBottom: 12 }}>🎉</div>
            <h2 style={{ fontFamily: "Oswald, sans-serif", fontSize: 22, color: "#3ee08f", textTransform: "uppercase", marginBottom: 8 }}>Thank You!</h2>
            <p className="muted" style={{ fontSize: 15, lineHeight: 1.5 }}>
              Your review means a lot to us. We appreciate your business and look forward to serving you again.
            </p>
            {googleUrl && (
              <a href={googleUrl} target="_blank" rel="noopener noreferrer" className="btn ghost" style={{ marginTop: 16, textDecoration: "none" }}>
                <Icon name="link" size={16} /> Also review us on Google
              </a>
            )}
          </div>
        ) : (
          <>
            {/* The review card. With a Google link saved, Google comes first. */}
            <div className="hero" style={{ background: "linear-gradient(135deg, rgba(245,180,0,.2), rgba(245,180,0,.04))", border: "1px solid rgba(245,180,0,.4)" }}>
              <div className="ic" style={{ background: "rgba(245,180,0,.2)" }}>🎉</div>
              <div className="st" style={{ color: "#ffd76b" }}>{googleUrl ? "How did we do?" : "All done!"}</div>
              <div className="ds">{googleUrl ? "A Google review helps us more than anything." : "How did we do? Tell us below."}</div>
              {googleUrl && (
                <>
                  <div aria-hidden="true" style={{ color: "#f5b400", fontSize: 30, letterSpacing: 4, margin: "6px 0 10px" }}>★★★★★</div>
                  <a href={googleUrl} target="_blank" rel="noopener noreferrer" className="btn glow-gold" style={{ textDecoration: "none" }}>
                    <Icon name="external" size={16} /> Review us on Google
                  </a>
                </>
              )}
            </div>
            {googleUrl && <p className="muted" style={{ textAlign: "center", margin: "0 0 10px" }}>Or leave a review right here:</p>}

            <div className="card">
              {/* Name */}
              <div className="lbl">Your name</div>
              <input className="in" value={name} onChange={(e) => setName(e.target.value)} placeholder="Enter your name" aria-label="Your name" autoComplete="name" />

              {/* Employee selection */}
              {employees.length > 0 && (
                <>
                  <div className="lbl">Who worked on your property?</div>
                  <div style={{ display: "flex", flexWrap: "wrap", gap: 6, marginBottom: 11 }}>
                    {employees.map((emp) => {
                      const selected = selectedEmployees.includes(emp.name);
                      return (
                        <button
                          key={emp.id}
                          onClick={() => toggleEmployee(emp.name)}
                          aria-pressed={selected}
                          style={{
                            padding: "6px 13px", borderRadius: 99, fontSize: 14.5,
                            fontFamily: "Source Sans 3, sans-serif",
                            background: selected ? "rgba(46,117,182,.16)" : "transparent",
                            color: selected ? "#acd2ff" : "#8a8a99",
                            border: `1px solid ${selected ? "rgba(46,117,182,.9)" : "#2a2a3a"}`,
                            cursor: "pointer",
                          }}
                        >
                          {selected ? "✓ " : ""}{emp.name.trim()}
                        </button>
                      );
                    })}
                  </div>
                </>
              )}

              {/* Star rating */}
              <div className="lbl">Rating</div>
              <div className="stars">
                {[1, 2, 3, 4, 5].map((star) => (
                  <button
                    type="button"
                    key={star}
                    aria-label={`${star} star${star === 1 ? "" : "s"}`}
                    aria-pressed={star === rating}
                    onClick={() => setRating(star)}
                    style={{
                      color: star <= rating ? "#f5b400" : "#6b6b7a",
                      transform: star <= rating ? "scale(1.06)" : "scale(1)",
                      transition: "color .15s, transform .15s",
                    }}
                  >
                    ★
                  </button>
                ))}
              </div>

              {/* Comment */}
              <div className="lbl">How was your experience?</div>
              <textarea
                className="in"
                value={text}
                onChange={(e) => setText(e.target.value)}
                placeholder="Tell us what went well…"
                aria-label="How was your experience?"
                style={{ height: 100, resize: "vertical" }}
              />

              {failed && (
                <div role="alert" style={{ background: "#3a0d0d", border: "1px solid #C00000", borderRadius: 8, padding: "8px 10px", marginBottom: 11, fontSize: 15, color: "#ff9c9c" }}>
                  Your review didn&apos;t save. Check your signal and tap Submit again.
                </div>
              )}

              <button className={googleUrl ? "btn ghost" : "btn glow-gold"} onClick={submit} disabled={!name || !rating || !text || submitting} style={{ marginBottom: 0 }}>
                <Icon name="send" size={16} /> {submitting ? "Submitting…" : "Submit Review"}
              </button>
            </div>
          </>
        )}

        <div style={{ textAlign: "center", marginTop: 16, color: "#8f8f9e", fontSize: 13 }}>Powered by Creed HM</div>
      </div>
    </div>
  );
}

export default function ReviewForm() {
  return (
    <Suspense fallback={<div className="pub" />}>
      <ReviewContent />
    </Suspense>
  );
}

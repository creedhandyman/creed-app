export default function PaymentCancel() {
  return (
    <div
      style={{
        minHeight: "100vh",
        background: "linear-gradient(135deg, #0a0a0f, #0d1530)",
        display: "flex",
        alignItems: "center",
        justifyContent: "center",
        padding: 20,
      }}
    >
      <div style={{ textAlign: "center", maxWidth: 400 }}>
        <div aria-hidden="true" style={{ fontSize: 56, marginBottom: 16 }}>↩️</div>
        <h1
          style={{
            fontFamily: "Oswald, sans-serif",
            fontSize: 24,
            color: "#ffb86b",
            textTransform: "uppercase",
            marginBottom: 8,
          }}
        >
          Payment Cancelled
        </h1>
        <p style={{ color: "#b6b6c4", fontSize: 16, fontFamily: "Source Sans 3, sans-serif", marginBottom: 24 }}>
          You haven&apos;t been charged.
        </p>
        <p style={{ color: "#b6b6c4", fontSize: 16, fontFamily: "Source Sans 3, sans-serif" }}>
          You can close this page, or open the link the business texted you to try again.
        </p>
      </div>
    </div>
  );
}

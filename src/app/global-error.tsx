"use client";

export default function GlobalError({
  error,
  reset,
}: {
  error: Error & { digest?: string };
  reset: () => void;
}) {
  return (
    <html lang="zh-Hant">
      <body style={{ fontFamily: "sans-serif", padding: 24, textAlign: "center" }}>
        <h1 style={{ fontSize: 20 }}>系統暫時無法顯示</h1>
        <p style={{ color: "#666", marginTop: 8 }}>
          {error.message || "請重新整理後再試。"}
        </p>
        <button
          type="button"
          onClick={reset}
          style={{
            marginTop: 16,
            padding: "10px 18px",
            borderRadius: 8,
            border: "1px solid #ccc",
            cursor: "pointer",
          }}
        >
          再試一次
        </button>
      </body>
    </html>
  );
}

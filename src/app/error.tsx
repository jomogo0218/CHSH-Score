"use client";

import { useEffect } from "react";

export default function Error({
  error,
  reset,
}: {
  error: Error & { digest?: string };
  reset: () => void;
}) {
  useEffect(() => {
    console.error("[page-error]", error);
  }, [error]);

  return (
    <div className="site-shell flex min-h-[50vh] flex-col items-center justify-center gap-3 py-10 text-center">
      <h1 className="font-[family-name:var(--font-display)] text-xl font-bold text-ink">
        畫面暫時無法顯示
      </h1>
      <p className="max-w-sm text-sm text-muted">
        請再試一次；若持續出現，請重新整理或稍後再開。
      </p>
      <button
        type="button"
        onClick={reset}
        className="btn-block btn-primary px-5 py-2.5"
      >
        再試一次
      </button>
    </div>
  );
}

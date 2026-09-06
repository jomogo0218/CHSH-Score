"use client";

import { Loader2 } from "lucide-react";

type WaitOverlayProps = {
  open: boolean;
  /** 主訊息，預設請稍候 */
  message?: string;
  /** 次要說明 */
  detail?: string;
  /**
   * 0～100：顯示進度條。
   * 未傳則維持轉圈（無法估算進度時）。
   */
  progress?: number;
};

/**
 * 全螢幕等待提示：送出／上傳等需要時間時告知使用者勿關閉頁面。
 */
export function WaitOverlay({
  open,
  message = "請稍候，系統處理中…",
  detail = "請勿關閉或重新整理頁面",
  progress,
}: WaitOverlayProps) {
  if (!open) return null;

  const pct =
    typeof progress === "number" && Number.isFinite(progress)
      ? Math.max(0, Math.min(100, Math.round(progress)))
      : null;

  return (
    <div
      className="fixed inset-0 z-[200] flex items-center justify-center bg-ink/45 px-6 backdrop-blur-[2px]"
      role="alertdialog"
      aria-modal="true"
      aria-busy="true"
      aria-live="assertive"
      aria-label={message}
    >
      <div className="flex w-full max-w-xs flex-col items-center gap-3 rounded-2xl border border-line bg-paper px-6 py-5 text-center shadow-lg">
        <Loader2 className="h-8 w-8 animate-spin text-mint" aria-hidden />
        <p className="text-base font-semibold text-ink">{message}</p>
        {pct !== null ? (
          <div className="w-full space-y-1.5">
            <div
              className="h-2.5 w-full overflow-hidden rounded-full bg-line/70"
              role="progressbar"
              aria-valuemin={0}
              aria-valuemax={100}
              aria-valuenow={pct}
              aria-label={`進度 ${pct}%`}
            >
              <div
                className="h-full rounded-full bg-mint transition-[width] duration-300 ease-out"
                style={{ width: `${pct}%` }}
              />
            </div>
            <p className="text-sm font-medium tabular-nums text-mint">{pct}%</p>
          </div>
        ) : null}
        {detail ? (
          <p className="text-xs leading-relaxed text-muted">{detail}</p>
        ) : null}
      </div>
    </div>
  );
}

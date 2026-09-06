"use client";

/** 選班／記住本班前的二次確認 */
export function ConfirmPinClassDialog({
  className,
  teacher,
  onConfirm,
  onCancel,
}: {
  className: string;
  teacher: string;
  onConfirm: () => void;
  onCancel: () => void;
}) {
  const teacherLabel = teacher.trim() || "—";

  return (
    <div className="fixed inset-0 z-50 flex items-end justify-center sm:items-center">
      <button
        type="button"
        className="absolute inset-0 bg-black/45"
        aria-label="取消"
        onClick={onCancel}
      />
      <div
        role="dialog"
        aria-modal="true"
        aria-labelledby="pin-class-confirm-title"
        className="relative z-10 w-full max-w-sm rounded-t-[1.75rem] bg-paper p-4 shadow-2xl sm:mx-4 sm:rounded-3xl sm:p-5"
      >
        <div className="mx-auto mb-3 h-1 w-10 rounded-full bg-line sm:hidden" />
        <p
          id="pin-class-confirm-title"
          className="text-center text-base font-bold leading-snug text-ink"
        >
          確認是 {className}導師 {teacherLabel}？
        </p>
        <p className="mt-2 text-center text-xs text-muted">
          之後午餐回報、領用與提醒通知都會以本班為準。
        </p>
        <div className="mt-4 grid grid-cols-2 gap-2">
          <button type="button" onClick={onCancel} className="btn-block py-2.5 text-sm">
            取消
          </button>
          <button
            type="button"
            onClick={onConfirm}
            className="btn-block btn-primary py-2.5 text-sm"
          >
            確認記住
          </button>
        </div>
      </div>
    </div>
  );
}

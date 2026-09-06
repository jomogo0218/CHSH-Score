"use client";

import { useMemo } from "react";
import { CLASS_ROSTER } from "@/lib/constants";
import { usePinnedClass } from "@/lib/class-pin/use-pinned-class";
import { sameClass } from "@/lib/class-pin/storage";
import { ensureNotifyPermission } from "@/lib/notify/class-alert";

export function PinClassBar({ classId }: { classId: string }) {
  const { classId: pinned, notify, unpin, setNotify } = usePinnedClass();
  const mine = sameClass(classId, pinned);
  const roster = useMemo(
    () => CLASS_ROSTER.find((c) => c.class_id === classId),
    [classId],
  );

  async function toggleNotify() {
    if (!mine) return;
    if (notify) {
      setNotify(false);
      return;
    }
    const ok = await ensureNotifyPermission();
    setNotify(ok);
  }

  if (!mine) {
    return (
      <p className="px-0.5 text-[11px] leading-snug text-muted">
        記住的是其他班；換班請按「選班」
        {roster ? `（此頁 ${roster.class_name}）` : ""}
      </p>
    );
  }

  return (
    <div className="flex flex-wrap items-center gap-1.5">
      <span className="text-xs font-semibold text-mint">✓ 本班</span>
      <button
        type="button"
        onClick={() => void toggleNotify()}
        className={`btn-block px-2 py-1 text-xs ${notify ? "btn-primary" : ""}`}
      >
        {notify ? "通知已開" : "開通知"}
      </button>
      <button
        type="button"
        onClick={() => unpin()}
        className="btn-block px-2 py-1 text-[11px] text-muted"
      >
        取消記住
      </button>
    </div>
  );
}

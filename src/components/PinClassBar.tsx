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

  return (
    <div className="flex flex-wrap items-center gap-2">
      {mine ? (
        <>
          <span className="text-sm font-semibold text-mint">✓ 本班</span>
          <button
            type="button"
            onClick={() => void toggleNotify()}
            className={`btn-block px-3 py-2 text-sm ${notify ? "btn-primary" : ""}`}
          >
            {notify ? "通知已開" : "本班缺失通知"}
          </button>
          <button
            type="button"
            onClick={() => unpin()}
            className="btn-block px-3 py-2 text-xs text-muted"
          >
            取消記住
          </button>
        </>
      ) : (
        <p className="text-xs text-muted">
          目前記住的是其他班級；要換班請按右上角「選班」
          {roster ? `（此頁為 ${roster.class_name}）` : ""}。
        </p>
      )}
    </div>
  );
}

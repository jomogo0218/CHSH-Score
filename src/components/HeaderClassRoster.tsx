"use client";

import { useState } from "react";
import { useRouter } from "next/navigation";
import { ClassRosterPicker } from "@/components/ClassRosterPicker";
import { ConfirmPinClassDialog } from "@/components/ConfirmPinClassDialog";
import { CLASS_ROSTER } from "@/lib/constants";

export function inspectRouteFromPath(pathname: string): {
  onInspect: boolean;
  classId?: string;
} {
  const m = /^\/inspect(?:\/([^/]+))?\/?$/.exec(pathname);
  if (!m) return { onInspect: false };
  return {
    onInspect: true,
    classId: m[1] ? decodeURIComponent(m[1]) : undefined,
  };
}

export type RosterContext = {
  selectedId?: string;
  /** 綁定後額外導向（例如巡察頁） */
  afterPinPath?: (classId: string) => string;
};

type PendingPin = {
  class_id: string;
  class_name: string;
  homeroom_teacher: string;
};

/** 右上角名冊：全站統一綁定本班 */
export function HeaderClassRoster({
  open,
  onClose,
  context,
  onPinClass,
  skipConfirm = false,
}: {
  open: boolean;
  onClose: () => void;
  context: RosterContext;
  onPinClass: (classId: string) => void;
  /** 組長巡察換班不需二次確認 */
  skipConfirm?: boolean;
}) {
  const router = useRouter();
  const [pending, setPending] = useState<PendingPin | null>(null);

  if (!open) return null;

  const selected = context.selectedId
    ? CLASS_ROSTER.find((c) => c.class_id === context.selectedId)
    : undefined;

  function applyPin(classId: string) {
    onPinClass(classId);
    setPending(null);
    onClose();
    const next = context.afterPinPath?.(classId);
    if (next) router.push(next);
  }

  function onSelectClass(classId: string) {
    const row = CLASS_ROSTER.find((c) => c.class_id === classId);
    if (!row) return;
    if (skipConfirm) {
      applyPin(row.class_id);
      return;
    }
    setPending({
      class_id: row.class_id,
      class_name: row.class_name,
      homeroom_teacher: row.homeroom_teacher,
    });
  }

  return (
    <>
      <div className="border-b border-line/70 bg-paper/95 shadow-sm backdrop-blur-md">
        <div className="site-shell py-3">
          <div className="mb-2 flex items-center justify-between gap-2">
            <div className="min-w-0">
              <p className="text-sm font-semibold text-ink">
                {skipConfirm ? "選擇巡察班級" : "選擇班級（全站共用）"}
              </p>
              <p className="text-[11px] text-muted">
                {skipConfirm
                  ? selected
                    ? `目前：${selected.class_name}（點班即可換）`
                    : "點班級即可進入巡察，無需確認。"
                  : selected
                    ? `目前：${selected.class_name}（${selected.class_id}）`
                    : "選一次即可，環境／午餐／領用／巡察都會帶入。"}
              </p>
            </div>
            <button
              type="button"
              onClick={onClose}
              className="btn-block btn-nav shrink-0 px-2.5"
              aria-label="收合名冊"
            >
              收合
            </button>
          </div>
          <div className="max-h-[min(70dvh,28rem)] overflow-y-auto overscroll-contain pr-0.5">
            <ClassRosterPicker
              selectedId={context.selectedId}
              onSelect={onSelectClass}
            />
          </div>
        </div>
      </div>

      {pending && !skipConfirm ? (
        <ConfirmPinClassDialog
          className={pending.class_name}
          teacher={pending.homeroom_teacher}
          onCancel={() => setPending(null)}
          onConfirm={() => applyPin(pending.class_id)}
        />
      ) : null}
    </>
  );
}

"use client";

import { CLASS_ROSTER, GRADE_LABELS, GRADE_ORDER } from "@/lib/constants";
import { rosterChipLabel } from "@/lib/roster/labels";

type Props = {
  selectedId?: string;
  onSelect: (classId: string) => void;
};

/**
 * 全校名冊選班：國中／高中分年段，顯示導師姓名。
 */
export function ClassRosterPicker({ selectedId, onSelect }: Props) {
  return (
    <div className="grid grid-cols-1 gap-2.5 sm:grid-cols-2 lg:grid-cols-3">
      {GRADE_ORDER.map((grade) => {
        const classes = CLASS_ROSTER.filter((c) => c.grade === grade);
        return (
          <div
            key={grade}
            className="rounded-lg border border-line/80 bg-paper/70 p-2.5"
          >
            <p className="mb-1.5 text-xs font-semibold text-muted">
              {GRADE_LABELS[grade]}
              <span className="ml-1 font-normal text-muted/80">
                （{classes.length}）
              </span>
            </p>
            <div className="grid grid-cols-2 gap-2 sm:grid-cols-3">
              {classes.map((c) => {
                const selected = c.class_id === selectedId;
                return (
                  <button
                    key={c.class_id}
                    type="button"
                    title={`${c.class_name}｜導師 ${c.homeroom_teacher || "—"}`}
                    aria-label={`${c.class_name}，導師 ${c.homeroom_teacher || "未設定"}`}
                    aria-current={selected ? "true" : undefined}
                    onClick={() => onSelect(c.class_id)}
                    className={`btn-block btn-chip flex min-h-[3.25rem] w-full flex-col items-center justify-center gap-0.5 px-1.5 py-2 text-center ${
                      selected ? "btn-primary" : ""
                    }`}
                  >
                    <span
                      className={`font-[family-name:var(--font-noto)] text-sm font-bold leading-tight tracking-normal subpixel-antialiased [text-rendering:optimizeLegibility] ${
                        selected ? "text-white" : "text-ink"
                      }`}
                    >
                      {rosterChipLabel(c.class_name, grade)}
                    </span>
                    <span
                      className={`font-[family-name:var(--font-noto)] text-[13px] font-semibold leading-snug tracking-normal subpixel-antialiased [text-rendering:optimizeLegibility] ${
                        selected ? "text-white" : "text-ink"
                      }`}
                    >
                      {c.homeroom_teacher || "—"}
                    </span>
                  </button>
                );
              })}
            </div>
          </div>
        );
      })}
    </div>
  );
}

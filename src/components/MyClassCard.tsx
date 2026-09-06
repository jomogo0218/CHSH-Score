"use client";

import Link from "next/link";
import { displayClassName, resolveClassId } from "@/lib/classes/resolve-id";
import { sameClass } from "@/lib/class-pin/storage";
import {
  deficiencyCountOf,
  formatDeficiency,
} from "@/lib/scoring/deficiency";
import {
  formatFixDeadlineLabel,
  isFixOverdue,
} from "@/lib/time/taiwan";
import type { InspectionDoc } from "@/lib/types";

/** 單列捷徑：有釘班才顯示，不佔首屏大塊 */
export function MyClassCard({
  classId,
  inspections,
}: {
  classId: string;
  inspections: InspectionDoc[];
}) {
  const href = `/classes/${resolveClassId(classId) ?? classId}`;
  const mine = inspections.filter((i) => sameClass(i.class_id, classId));
  const pending = mine.find((i) => i.status === "pending_fix");
  const overdue = pending
    ? isFixOverdue(pending.date, pending.status)
    : false;
  const count = pending ? deficiencyCountOf(pending) : 0;

  return (
    <Link
      href={href}
      className={`panel animate-rise flex items-center justify-between gap-2 px-3 py-2 ${
        pending ? "alert-box" : "mine-box"
      }`}
    >
      <div className="min-w-0">
        <p className="text-[10px] font-bold tracking-wide text-mint">本班捷徑</p>
        <p className="truncate text-sm font-bold text-ink">
          {displayClassName(classId)}
          {pending ? (
            <span className={`ml-1.5 font-semibold ${overdue ? "text-coral" : "text-muted"}`}>
              · {overdue ? "已逾時 · " : ""}
              {formatDeficiency(count)}
              {` · ${formatFixDeadlineLabel(pending.date)}前`}
            </span>
          ) : (
            <span className="ml-1.5 font-normal text-muted">· 目前無待改善</span>
          )}
        </p>
      </div>
      <span className="shrink-0 text-xs font-bold text-mint">進入 →</span>
    </Link>
  );
}

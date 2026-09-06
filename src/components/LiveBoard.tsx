import Link from "next/link";
import { useMemo } from "react";
import type { InspectionDoc } from "@/lib/types";
import { resolveClassId } from "@/lib/classes/resolve-id";
import { getDemoClass } from "@/lib/seed/demo-data";
import { STATUS_LABELS } from "@/lib/constants";
import {
  deficiencyCountOf,
  weeklyDeficiencyByClass,
} from "@/lib/scoring/deficiency";

function classLabel(classId: string): string {
  const resolved = resolveClassId(classId) ?? classId;
  return (
    getDemoClass(resolved)?.class_name ??
    getDemoClass(classId)?.class_name ??
    classId
  );
}

function classHref(classId: string): string {
  return `/classes/${resolveClassId(classId) ?? classId}`;
}

function shortDate(isoDate: string): string {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(isoDate);
  if (!m) return isoDate;
  return `${Number(m[2])}/${Number(m[3])}`;
}

/** 每班只留最新一筆 */
function latestPerClass(items: InspectionDoc[]): InspectionDoc[] {
  const map = new Map<string, InspectionDoc>();
  for (const item of items) {
    const key = resolveClassId(item.class_id) ?? item.class_id;
    const prev = map.get(key);
    if (!prev || item.created_at > prev.created_at) {
      map.set(key, { ...item, class_id: key });
    }
  }
  return [...map.values()];
}

export function LiveBoard({
  items,
  fixReportedIds = [],
}: {
  items: InspectionDoc[];
  /** 已有導師改善拍照的 inspection_id */
  fixReportedIds?: string[];
}) {
  const reported = useMemo(
    () => new Set(fixReportedIds),
    [fixReportedIds],
  );

  const openItems = useMemo(
    () => items.filter((i) => i.status !== "fixed"),
    [items],
  );
  const tiles = useMemo(() => {
    const list = latestPerClass(openItems).slice(0, 24);
    return list.sort((a, b) => {
      const ar = reported.has(a.inspection_id) ? 0 : 1;
      const br = reported.has(b.inspection_id) ? 0 : 1;
      if (ar !== br) return ar - br;
      return b.created_at.localeCompare(a.created_at);
    });
  }, [openItems, reported]);

  const reportedTiles = tiles.filter((t) => reported.has(t.inspection_id));
  const weekly = new Map(
    weeklyDeficiencyByClass(items).map((r) => [r.classId, r.count]),
  );

  return (
    <div className="space-y-2">
      <header className="animate-rise flex items-baseline justify-between gap-2">
        <h1 className="font-[family-name:var(--font-display)] text-lg font-bold text-mint">
          複查
        </h1>
        <p className="text-xs tabular-nums text-muted">{tiles.length} 班</p>
      </header>

      {reportedTiles.length > 0 ? (
        <div className="rounded-xl border-2 border-mint bg-[var(--accent-soft)] px-3 py-2">
          <p className="text-sm font-extrabold text-mint">
            {reportedTiles.length} 班已拍照回報 · 請優先複查
          </p>
          <p className="mt-0.5 text-xs leading-snug text-ink">
            {reportedTiles.map((t) => classLabel(t.class_id)).join("、")}
          </p>
        </div>
      ) : null}

      {tiles.length === 0 ? (
        <p className="panel px-3 py-4 text-center text-sm text-muted">
          目前無待複查
        </p>
      ) : (
        <section className="grid grid-cols-2 gap-2 sm:grid-cols-3 md:grid-cols-4 lg:grid-cols-5">
          {tiles.map((item) => {
            const count = deficiencyCountOf(item);
            const weekCount = weekly.get(item.class_id);
            const pending = item.status === "pending_fix" || count > 0;
            const hasFix = reported.has(item.inspection_id);
            return (
              <Link
                key={item.inspection_id}
                href={classHref(item.class_id)}
                className={`panel flex flex-col gap-0.5 rounded-lg border p-2 transition hover:border-mint ${
                  hasFix
                    ? "border-mint bg-[var(--accent-soft)] ring-1 ring-mint/40"
                    : pending
                      ? "alert-box border-coral/40 bg-coral/5"
                      : "border-leaf/40 bg-leaf/10"
                }`}
              >
                <div className="flex items-center justify-between gap-1">
                  <p className="min-w-0 truncate text-sm font-bold text-ink">
                    {classLabel(item.class_id)}
                  </p>
                  {hasFix ? (
                    <span className="blink-fix-ok shrink-0 text-[11px] font-extrabold text-mint">
                      已回報
                    </span>
                  ) : !pending ? (
                    <span className="shrink-0 text-[10px] font-semibold text-mint">
                      {STATUS_LABELS[item.status]}
                    </span>
                  ) : null}
                </div>
                <p className="font-[family-name:var(--font-display)] text-2xl font-bold leading-none text-mint tabular-nums">
                  {count}
                  <span className="ml-0.5 text-[11px] font-semibold text-muted">
                    次
                  </span>
                </p>
                <p className="text-[10px] leading-snug text-muted tabular-nums">
                  {hasFix ? "待確認銷案" : weekCount !== undefined ? `週${weekCount}` : "—"}
                  {" · "}
                  {shortDate(item.date)}
                </p>
              </Link>
            );
          })}
        </section>
      )}
    </div>
  );
}

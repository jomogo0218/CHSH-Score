import Link from "next/link";
import type { InspectionDoc } from "@/lib/types";
import { sameClass } from "@/lib/class-pin/storage";
import {
  displayClassName,
  resolveClassId,
} from "@/lib/classes/resolve-id";
import { deficiencyCountOf } from "@/lib/scoring/deficiency";
import {
  formatFixDeadlineLabel,
  isFixOverdue,
} from "@/lib/time/taiwan";

function classHref(classId: string) {
  return `/classes/${resolveClassId(classId) ?? classId}`;
}

function mineClass(classId: string, highlight?: string | null) {
  return Boolean(highlight && sameClass(classId, highlight));
}

export function HallFeed({
  items,
  highlightClassId,
}: {
  items: InspectionDoc[];
  highlightClassId?: string | null;
}) {
  const openItems = [...items]
    .filter((i) => i.status === "pending_fix")
    .sort((a, b) => {
      const am = mineClass(a.class_id, highlightClassId) ? 0 : 1;
      const bm = mineClass(b.class_id, highlightClassId) ? 0 : 1;
      if (am !== bm) return am - bm;
      const ao = isFixOverdue(a.date, a.status) ? 0 : 1;
      const bo = isFixOverdue(b.date, b.status) ? 0 : 1;
      if (ao !== bo) return ao - bo;
      return b.created_at.localeCompare(a.created_at);
    });

  return (
    <section className="panel animate-rise p-2.5 sm:p-3">
      <div className="mb-2.5 flex items-baseline justify-between gap-2 border-b border-line/60 pb-2">
        <h2 className="font-[family-name:var(--font-display)] text-base font-bold text-ink">
          全校待改善
        </h2>
        <span className="tabular-nums text-xs text-muted">
          {openItems.length} 件 · 點班進入
        </span>
      </div>
      {openItems.length === 0 ? (
        <p className="py-4 text-center text-sm text-muted">目前全校沒有待改善</p>
      ) : (
        <ul className="grid grid-cols-2 gap-2.5">
          {openItems.map((item) => {
            const mine = mineClass(item.class_id, highlightClassId);
            const overdue = isFixOverdue(item.date, item.status);
            const count = deficiencyCountOf(item);
            const deadline = formatFixDeadlineLabel(item.date);
            return (
              <li key={item.inspection_id} className="min-w-0">
                <Link
                  href={classHref(item.class_id)}
                  className={`flex h-full flex-col rounded-xl bg-paper transition hover:brightness-[0.99] ${
                    overdue ? "alert-box" : "border-2 border-[#dc2626]"
                  } ${mine ? "mine-box" : ""}`}
                >
                  <div
                    className="aspect-[16/10] w-full shrink-0 overflow-hidden rounded-t-[10px] bg-cover bg-center"
                    style={{
                      backgroundImage: item.cover_photo_url
                        ? `url(${item.cover_photo_url})`
                        : undefined,
                      backgroundColor: "var(--panel)",
                    }}
                  />
                  <div className="flex min-h-0 flex-1 flex-col gap-0.5 px-2.5 py-2">
                    <div className="flex items-center gap-1">
                      <h3 className="flex min-w-0 flex-1 items-baseline gap-0.5 text-[15px] font-extrabold leading-tight">
                        <span className="truncate text-ink">
                          {displayClassName(item.class_id)}
                        </span>
                        <span className="blink-please-fix shrink-0 text-[15px] font-extrabold text-[#dc2626]">
                          (請改善)
                        </span>
                      </h3>
                      {mine ? (
                        <span className="shrink-0 rounded bg-[var(--accent-soft)] px-1.5 py-0.5 text-[10px] font-bold text-mint">
                          本班
                        </span>
                      ) : null}
                      {overdue ? (
                        <span className="shrink-0 rounded bg-coral/15 px-1.5 py-0.5 text-[10px] font-bold text-coral">
                          逾時
                        </span>
                      ) : null}
                    </div>
                    <p className="text-[15px] font-extrabold leading-snug text-mint tabular-nums">
                      提醒 {count} 次
                    </p>
                    <p
                      className={`mt-auto text-[11px] leading-snug ${
                        overdue ? "font-semibold text-coral" : "text-muted"
                      }`}
                    >
                      {overdue ? deadline : `${deadline}前`}
                    </p>
                  </div>
                </Link>
              </li>
            );
          })}
        </ul>
      )}
    </section>
  );
}

export function RankBoard({
  title,
  hint,
  rows,
  highlightClassId,
  limit = 5,
}: {
  title: string;
  hint: string;
  rows: Array<{ classId: string; count: number }>;
  highlightClassId?: string | null;
  /** 摘要列數；超過時可摺疊看全部 */
  limit?: number;
}) {
  if (rows.length === 0) return null;
  const visible = rows.filter((r) => r.count > 0);
  if (visible.length === 0) return null;
  const ordered = highlightClassId
    ? [...visible].sort((a, b) => {
        const am = mineClass(a.classId, highlightClassId) ? 0 : 1;
        const bm = mineClass(b.classId, highlightClassId) ? 0 : 1;
        if (am !== bm) return am - bm;
        return b.count - a.count;
      })
    : visible;

  const head = ordered.slice(0, limit);
  const rest = ordered.slice(limit);

  function rowList(
    list: Array<{ classId: string; count: number }>,
  ) {
    return (
      <ul className="grid grid-cols-2 gap-1.5 sm:grid-cols-3">
        {list.map((row) => {
          const mine = mineClass(row.classId, highlightClassId);
          return (
            <li key={row.classId}>
              <Link
                href={classHref(row.classId)}
                className={`flex items-baseline justify-between gap-2 rounded-lg border bg-paper/80 px-2.5 py-1.5 hover:border-mint ${
                  row.count > 0 ? "alert-box" : "border-line"
                } ${mine ? "mine-box" : ""}`}
              >
                <span className="truncate text-sm font-semibold text-ink">
                  {displayClassName(row.classId)}
                  {mine ? " · 本班" : ""}
                </span>
                <span className="shrink-0 font-[family-name:var(--font-display)] text-base font-bold text-mint">
                  {row.count}
                </span>
              </Link>
            </li>
          );
        })}
      </ul>
    );
  }

  return (
    <div>
      <h3 className="font-[family-name:var(--font-display)] text-sm font-bold text-mint">
        {title}
      </h3>
      <p className="mt-0.5 text-[11px] text-muted">{hint}</p>
      <div className="mt-1.5">{rowList(head)}</div>
      {rest.length > 0 ? (
        <details className="mt-1.5">
          <summary className="cursor-pointer text-[11px] font-bold text-mint">
            看全部（另 {rest.length} 班）
          </summary>
          <div className="mt-1.5">{rowList(rest)}</div>
        </details>
      ) : null}
    </div>
  );
}

export function WeeklyBoard({
  rows,
  weekLabel,
  highlightClassId,
  limit,
}: {
  rows: Array<{ classId: string; count: number }>;
  weekLabel: string;
  highlightClassId?: string | null;
  limit?: number;
}) {
  return (
    <RankBoard
      title="本週累計提醒"
      hint={`${weekLabel} · 提醒多的在前`}
      rows={rows}
      highlightClassId={highlightClassId}
      limit={limit}
    />
  );
}

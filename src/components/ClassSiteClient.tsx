"use client";

import Link from "next/link";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { TEACHER_ZONE_LABEL } from "@/lib/constants";
import { AlbumGrid } from "@/components/AlbumGrid";
import { CaseHistory } from "@/components/CaseHistory";
import { ClassBanner } from "@/components/ClassBanner";
import { Guestbook } from "@/components/Guestbook";
import { PinClassBar } from "@/components/PinClassBar";
import { classIdAliases } from "@/lib/classes/ids";
import { isFirebaseConfigured } from "@/lib/firebase/client";
import {
  CLASS_INSPECTIONS_LIMIT,
  fetchComments,
  fetchInspectionItems,
  fetchInspectionsByClass,
} from "@/lib/firebase/firestore";
import { onInspectionUpdate } from "@/lib/live/inspection-events";
import {
  getLocalCommentsByClass,
  getLocalInspectionsByClass,
  getLocalItems,
} from "@/lib/local/store";
import {
  DEMO_CLASSES,
  getCommentsForInspection,
  getInspectionsForClass,
  getItemsForInspection,
} from "@/lib/seed/demo-data";
import {
  deficiencyTotalInRange,
  weeklyDeficiencyTotal,
} from "@/lib/scoring/deficiency";
import {
  formatFixDeadlineLabel,
  isFixOverdue,
  taiwanMonthEnd,
  taiwanMonthStart,
  taiwanSemesterEnd,
  taiwanSemesterStart,
  taiwanWeekEnd,
  taiwanWeekStart,
  taiwanDateString,
} from "@/lib/time/taiwan";
import type {
  ClassDoc,
  CommentDoc,
  InspectionDoc,
  InspectionItemDoc,
} from "@/lib/types";

/** 僅對最近幾筆進行中巡檢預先拉 items／comments */
const DETAIL_FETCH_LIMIT = 5;

function matchesClass(inspClassId: string, pageClassId: string): boolean {
  const aliases = new Set(classIdAliases(pageClassId));
  return aliases.has(inspClassId);
}

export function ClassSiteClient({ classDoc }: { classDoc: ClassDoc }) {
  const classId = classDoc.class_id;
  const [inspections, setInspections] = useState<InspectionDoc[]>(() =>
    isFirebaseConfigured() ? [] : getInspectionsForClass(classId),
  );
  const [itemsByInspection, setItemsByInspection] = useState<
    Record<string, InspectionItemDoc[]>
  >({});
  const [comments, setComments] = useState<CommentDoc[]>([]);
  const hasDemoProfile = DEMO_CLASSES.some((c) => c.class_id === classId);

  const pendingInspections = useMemo(
    () => inspections.filter((i) => i.status === "pending_fix"),
    [inspections],
  );
  /** 未銷案（含合格 pass）的巡察，班級頁相簿要顯示 */
  const albumInspections = useMemo(
    () => inspections.filter((i) => i.status !== "fixed"),
    [inspections],
  );
  const historyCount = inspections.filter((i) => i.status === "fixed").length;
  const needsReport = pendingInspections.length > 0;
  const weeklyTotal = weeklyDeficiencyTotal(inspections, classId);
  const monthlyTotal = deficiencyTotalInRange(
    inspections,
    classId,
    taiwanMonthStart(),
    taiwanMonthEnd(),
  );
  const semesterTotal = deficiencyTotalInRange(
    inspections,
    classId,
    taiwanSemesterStart(),
    taiwanSemesterEnd(),
  );
  const weekLabel = `${taiwanWeekStart().replaceAll("-", "/")}～${taiwanWeekEnd().replaceAll("-", "/")}`;
  const latestPending = pendingInspections[0];
  const overdue = latestPending
    ? isFixOverdue(latestPending.date, latestPending.status)
    : false;
  const todayStr = taiwanDateString();
  const todayInsp = inspections.find((i) => i.date === todayStr);
  const todayIsFixedOnly =
    todayInsp?.status === "fixed" && albumInspections.length === 0;

  const reloadGen = useRef(0);
  const lastFocusReloadAt = useRef(0);

  const reload = useCallback(async () => {
    const gen = ++reloadGen.current;
    const demo = getInspectionsForClass(classId);
    const local = getLocalInspectionsByClass(classId);
    const localComments = getLocalCommentsByClass(classId);
    const configured = isFirebaseConfigured();

    function mergeInspections(remote: InspectionDoc[] = []) {
      const hasReal = remote.length > 0 || local.length > 0;
      const seed = !configured && !hasReal ? demo : [];
      const map = new Map<string, InspectionDoc>();
      for (const item of [...seed, ...local, ...remote]) {
        map.set(item.inspection_id, item);
      }
      return [...map.values()]
        .sort((a, b) => b.date.localeCompare(a.date))
        .slice(0, CLASS_INSPECTIONS_LIMIT);
    }

    function localItemsFor(insp: InspectionDoc, hasReal: boolean) {
      const localItems = getLocalItems(insp.inspection_id);
      if (localItems.length) return localItems;
      if (hasReal) return getLocalItems(insp.inspection_id);
      return getItemsForInspection(insp.inspection_id);
    }

    // 先畫本機／種子，避免切進班級頁空白卡頓
    const early = mergeInspections([]);
    const earlyHasReal = local.length > 0;
    const earlyItems: Record<string, InspectionItemDoc[]> = {};
    for (const insp of early) {
      earlyItems[insp.inspection_id] = localItemsFor(insp, earlyHasReal);
    }
    if (gen === reloadGen.current) {
      setInspections(early);
      setItemsByInspection(earlyItems);
      setComments(
        [...localComments].sort((a, b) =>
          b.created_at.localeCompare(a.created_at),
        ),
      );
    }

    let remote: InspectionDoc[] = [];
    if (configured) {
      try {
        remote = await fetchInspectionsByClass(classId, CLASS_INSPECTIONS_LIMIT);
      } catch {
        // ignore
      }
    }
    if (gen !== reloadGen.current) return;

    const hasReal = remote.length > 0 || local.length > 0;
    const merged = mergeInspections(remote);
    const itemsMap: Record<string, InspectionItemDoc[]> = {};
    const allComments: CommentDoc[] = [...localComments];

    const preloadOrder = [
      ...merged.filter((i) => i.status !== "fixed"),
      ...merged.filter((i) => i.status === "fixed"),
    ];

    // 先填本機詳情，畫面可先看
    for (const insp of preloadOrder) {
      itemsMap[insp.inspection_id] = localItemsFor(insp, hasReal);
      if (!hasReal) {
        allComments.push(...getCommentsForInspection(insp.inspection_id));
      }
    }
    if (gen === reloadGen.current) {
      setInspections(merged);
      setItemsByInspection({ ...itemsMap });
    }

    // 雲端詳情平行抓（每批 3 筆），縮短總等待
    const remoteTargets = preloadOrder
      .map((insp, i) => ({ insp, i }))
      .filter(
        ({ insp, i }) =>
          configured && (insp.status !== "fixed" || i < DETAIL_FETCH_LIMIT),
      );

    const chunkSize = 3;
    for (let start = 0; start < remoteTargets.length; start += chunkSize) {
      if (gen !== reloadGen.current) return;
      const chunk = remoteTargets.slice(start, start + chunkSize);
      await Promise.all(
        chunk.map(async ({ insp }) => {
          try {
            const [remoteItems, remoteComments] = await Promise.all([
              fetchInspectionItems(insp.inspection_id),
              fetchComments(insp.inspection_id),
            ]);
            if (remoteItems.length) {
              itemsMap[insp.inspection_id] = remoteItems;
            }
            allComments.push(...remoteComments);
          } catch {
            // ignore
          }
        }),
      );
      if (gen === reloadGen.current) {
        setItemsByInspection({ ...itemsMap });
      }
    }

    if (gen !== reloadGen.current) return;

    const commentMap = new Map<string, CommentDoc>();
    for (const c of allComments) commentMap.set(c.comment_id, c);
    const uniqueComments = [...commentMap.values()].sort((a, b) =>
      b.created_at.localeCompare(a.created_at),
    );

    setInspections(merged);
    setItemsByInspection(itemsMap);
    setComments(uniqueComments);
  }, [classId]);

  useEffect(() => {
    void reload();
    const maybeReload = () => {
      const now = Date.now();
      if (now - lastFocusReloadAt.current < 8_000) return;
      lastFocusReloadAt.current = now;
      void reload();
    };
    const onFocus = () => maybeReload();
    const onVisible = () => {
      if (document.visibilityState === "visible") maybeReload();
    };
    window.addEventListener("focus", onFocus);
    document.addEventListener("visibilitychange", onVisible);
    return () => {
      reloadGen.current += 1;
      window.removeEventListener("focus", onFocus);
      document.removeEventListener("visibilitychange", onVisible);
    };
  }, [reload]);

  useEffect(() => {
    return onInspectionUpdate((insp) => {
      if (!matchesClass(insp.class_id, classId)) return;
      setInspections((prev) => {
        const map = new Map(prev.map((i) => [i.inspection_id, i]));
        map.set(insp.inspection_id, insp);
        return [...map.values()]
          .sort((a, b) => b.date.localeCompare(a.date))
          .slice(0, CLASS_INSPECTIONS_LIMIT);
      });
      void fetchInspectionItems(insp.inspection_id)
        .then((items) => {
          if (!items.length) return;
          setItemsByInspection((prev) => ({
            ...prev,
            [insp.inspection_id]: items,
          }));
        })
        .catch(() => undefined);
    });
  }, [classId]);

  return (
    <div className="space-y-2">
      <div className="flex items-center justify-between gap-2">
        <p className="min-w-0 truncate text-[11px] text-muted">
          <Link href="/" className="hover:text-mint">
            {TEACHER_ZONE_LABEL}
          </Link>
          <span className="mx-1">/</span>
          {classDoc.class_name}
        </p>
      </div>

      <ClassBanner classDoc={classDoc} needsFix={needsReport} />
      <PinClassBar classId={classId} />

      <details
        className={`panel px-2.5 py-2 ${weeklyTotal > 0 || monthlyTotal > 0 ? "alert-box" : ""}`}
      >
        <summary className="cursor-pointer list-none text-sm text-ink [&::-webkit-details-marker]:hidden">
          本週累計缺失{" "}
          <span className="font-[family-name:var(--font-display)] text-lg font-bold text-mint">
            {weeklyTotal}
          </span>{" "}
          次
          <span className="ml-1.5 text-[11px] font-normal text-muted">點開</span>
        </summary>
        <div className="mt-1.5 space-y-0.5">
          <p className="text-[11px] text-muted">{weekLabel}（週一至週日）</p>
          <p className="text-xs text-muted">
            本月 {monthlyTotal} 次 · 本學期 {semesterTotal} 次
          </p>
          <p className="text-[11px] text-muted">
            同一班同一天只算一次；已銷案的不重複計入。
          </p>
        </div>
      </details>

      {!hasDemoProfile && inspections.length === 0 ? (
        <p className="rounded-lg border border-line bg-paper/80 px-2.5 py-1.5 text-sm text-muted">
          此班尚無巡察紀錄。
        </p>
      ) : null}

      {todayIsFixedOnly ? (
        <p className="rounded-lg border border-mint/30 bg-leaf/10 px-2.5 py-1.5 text-sm text-ink">
          今日巡察已標為「已銷案」，照片在下方「歷史」區（已自動展開）。
        </p>
      ) : null}

      <section
        className={`panel p-2.5 sm:p-3 ${needsReport ? "alert-box" : ""}`}
      >
        <div className="mb-2 flex items-start justify-between gap-2">
          <div className="min-w-0">
            <h2 className="font-[family-name:var(--font-display)] text-base font-bold text-mint">
              {needsReport ? "待改善" : "巡察相簿"}
            </h2>
            {latestPending ? (
              <p
                className={`mt-0.5 text-[11px] leading-snug ${
                  overdue ? "font-semibold text-coral" : "text-muted"
                }`}
              >
                {overdue ? "已逾時 · " : ""}
                請於 {formatFixDeadlineLabel(latestPending.date)} 前拍照回報
              </p>
            ) : albumInspections.length > 0 ? (
              <p className="mt-0.5 text-[11px] text-muted">
                今日巡察已發布（無缺失也會保留至銷案）
              </p>
            ) : inspections.length > 0 ? (
              <p className="mt-0.5 text-[11px] text-muted">
                看不到請按重新整理；已銷案看下方歷史
              </p>
            ) : null}
          </div>
          <button
            type="button"
            onClick={() => void reload()}
            className="btn-block shrink-0 px-2 py-1 text-[11px]"
          >
            重新整理
          </button>
        </div>
        <AlbumGrid
          inspections={albumInspections}
          itemsByInspection={itemsByInspection}
          classId={classId}
          mode="teacher"
          onItemRemoved={(inspectionId, itemId) => {
            setItemsByInspection((prev) => {
              const list = prev[inspectionId] ?? [];
              return {
                ...prev,
                [inspectionId]: list.filter((i) => i.item_id !== itemId),
              };
            });
          }}
          onInspectionUpdated={(updated) => {
            setInspections((prev) =>
              prev.map((i) =>
                i.inspection_id === updated.inspection_id ? updated : i,
              ),
            );
          }}
        />
        {needsReport ? (
          <div className="mt-2 space-y-2">
            {comments.some(
              (c) =>
                c.author_role === "teacher" &&
                pendingInspections.some((p) => p.inspection_id === c.inspection_id),
            ) ? (
              <p className="rounded-lg bg-leaf/15 px-2.5 py-1.5 text-xs text-mint">
                已回報改善，等待組長確認後會蓋「已改善」章。
              </p>
            ) : null}
            <Guestbook
              comments={comments}
              classId={classId}
              inspections={inspections}
              compact
            />
          </div>
        ) : null}
      </section>

      <details
        className="panel p-2.5 sm:p-3"
        open={todayIsFixedOnly || undefined}
      >
        <summary className="cursor-pointer list-none font-[family-name:var(--font-display)] text-base font-bold text-mint [&::-webkit-details-marker]:hidden">
          歷史{historyCount ? `（${historyCount}）` : ""}
          <span className="ml-1.5 text-[11px] font-normal text-muted">點開</span>
        </summary>
        <div className="mt-2">
          <CaseHistory
            inspections={inspections}
            classId={classId}
            initialItemsByInspection={itemsByInspection}
            initialComments={comments}
            compact
            onInspectionDeleted={(inspectionId) => {
              setInspections((prev) =>
                prev.filter((i) => i.inspection_id !== inspectionId),
              );
              setItemsByInspection((prev) => {
                const next = { ...prev };
                delete next[inspectionId];
                return next;
              });
              setComments((prev) =>
                prev.filter((c) => c.inspection_id !== inspectionId),
              );
            }}
          />
        </div>
      </details>

      <p className="px-1 pb-1 text-center text-[11px] text-muted">
        <Link href="/recycle" className="text-mint underline">
          資源回收分類
        </Link>
        <span className="mx-1.5">·</span>
        <Link href="/supply" className="text-mint underline">
          學務處領用
        </Link>
        <span className="mx-1.5">·</span>
        <Link href="/lunch" className="text-mint underline">
          午餐
        </Link>
      </p>
    </div>
  );
}

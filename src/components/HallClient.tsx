"use client";

import { useEffect, useMemo, useState } from "react";
import { ClassDirectory } from "@/components/ClassDirectory";
import { HallFeed, RankBoard, WeeklyBoard } from "@/components/HallFeed";
import { MyClassCard } from "@/components/MyClassCard";
import { SetupStatusBanner } from "@/components/SetupStatusBanner";
import { FETCH_TTL_MS, setCached, withTtlCache } from "@/lib/cache/ttl";
import { usePinnedClass } from "@/lib/class-pin/use-pinned-class";
import { isFirebaseConfigured } from "@/lib/firebase/client";
import {
  SEMESTER_INSPECTIONS_LIMIT,
  fetchInspectionsSince,
} from "@/lib/firebase/firestore";
import { getLocalInspections } from "@/lib/local/store";
import { onInspectionUpdate } from "@/lib/live/inspection-events";
import { useLiveFeedSubscription } from "@/lib/mqtt/useLiveFeed";
import {
  HALL_PAGE_TITLE,
  TEACHER_ZONE_TAGLINE,
} from "@/lib/constants";
import { allClasses, getDemoClass, getLatestFeed } from "@/lib/seed/demo-data";
import {
  deficiencyCountOf,
  monthlyDeficiencyByClass,
  semesterDeficiencyByClass,
  weeklyDeficiencyByClass,
} from "@/lib/scoring/deficiency";
import {
  isInTaiwanWeek,
  isFixOverdue,
  toTaiwanIsoDate,
  taiwanMonthEnd,
  taiwanMonthStart,
  taiwanSemesterEnd,
  taiwanSemesterStart,
  taiwanWeekEnd,
  taiwanWeekStart,
} from "@/lib/time/taiwan";
import type { InspectionDoc, LiveFeedPayload } from "@/lib/types";

function mergeFeed(
  remote: InspectionDoc[],
  local: InspectionDoc[],
  demo: InspectionDoc[],
): InspectionDoc[] {
  const map = new Map<string, InspectionDoc>();
  for (const item of [...demo, ...local, ...remote]) {
    map.set(item.inspection_id, item);
  }
  return [...map.values()].sort((a, b) =>
    b.created_at.localeCompare(a.created_at),
  );
}

function liveToInspection(payload: LiveFeedPayload): InspectionDoc {
  const date = payload.created_at.slice(0, 10);
  return {
    inspection_id: payload.inspection_id ?? `${date}_${payload.class_id}`,
    date,
    class_id: payload.class_id,
    inspector_id: "mqtt",
    total_score: payload.score,
    deficiency_count: payload.deficiency_count,
    summary_blog: payload.note,
    status: payload.status ?? "pending_fix",
    cover_photo_url: payload.photo_url || undefined,
    created_at: payload.created_at,
  };
}

function HallSummary({ feed }: { feed: InspectionDoc[] }) {
  const stats = useMemo(() => {
    const pending = feed.filter((i) => i.status === "pending_fix");
    const pendingClasses = new Set(pending.map((i) => i.class_id)).size;
    const overdue = pending.filter((i) =>
      isFixOverdue(i.date, i.status),
    ).length;
    const weekFixed = feed.filter((i) => {
      if (i.status !== "fixed") return false;
      const iso =
        toTaiwanIsoDate(i.date) ??
        (i.date.includes("-") ? i.date.slice(0, 10) : null) ??
        i.created_at.slice(0, 10);
      return isInTaiwanWeek(iso);
    }).length;
    return { pendingClasses, overdue, weekFixed };
  }, [feed]);

  const cells = [
    { label: "待改善班", value: stats.pendingClasses, tone: "text-coral" },
    { label: "逾時件", value: stats.overdue, tone: "text-coral" },
    { label: "本週已銷案", value: stats.weekFixed, tone: "text-mint" },
  ] as const;

  return (
    <section className="panel grid grid-cols-3 gap-1 p-1.5 animate-rise">
      {cells.map((c) => (
        <div
          key={c.label}
          className="rounded-lg bg-paper/90 px-2 py-2 text-center ring-1 ring-line"
        >
          <p
            className={`font-[family-name:var(--font-display)] text-xl font-bold leading-none sm:text-2xl ${c.tone}`}
          >
            {c.value}
          </p>
          <p className="mt-1 text-[10px] font-bold text-muted">{c.label}</p>
        </div>
      ))}
    </section>
  );
}

export function HallClient() {
  const [feed, setFeed] = useState<InspectionDoc[]>(() =>
    isFirebaseConfigured() ? [] : getLatestFeed(),
  );
  const [source, setSource] = useState(
    isFirebaseConfigured() ? "firestore…" : "demo（預覽）",
  );
  const [liveHint, setLiveHint] = useState<string | null>(null);
  const { classId: pinnedClassId } = usePinnedClass();
  const semesterStart = taiwanSemesterStart();

  useLiveFeedSubscription((payload) => {
    const doc = liveToInspection(payload);
    setFeed((prev) => {
      const next = mergeFeed([doc], [], prev);
      setCached(
        `hall:since:${semesterStart}`,
        next.slice(0, SEMESTER_INSPECTIONS_LIMIT),
        FETCH_TTL_MS,
      );
      return next;
    });
    const name =
      getDemoClass(payload.class_id)?.class_name ?? payload.class_id;
    const n = payload.deficiency_count ?? deficiencyCountOf(doc);
    setLiveHint(`即時更新：${name} ${n === 0 ? "無提醒" : `提醒 ${n} 次`}`);
    setSource("mqtt");
  });

  useEffect(() => {
    return onInspectionUpdate((doc) => {
      setFeed((prev) => {
        const next = mergeFeed([doc], [], prev);
        setCached(
          `hall:since:${semesterStart}`,
          next.slice(0, SEMESTER_INSPECTIONS_LIMIT),
          FETCH_TTL_MS,
        );
        return next;
      });
    });
  }, [semesterStart]);

  useEffect(() => {
    let cancelled = false;

    async function load() {
      const local = getLocalInspections();
      let remote: InspectionDoc[] = [];
      let fromCache = false;
      const configured = isFirebaseConfigured();
      if (configured) {
        try {
          const result = await withTtlCache(
            `hall:since:${semesterStart}`,
            () =>
              fetchInspectionsSince(semesterStart, SEMESTER_INSPECTIONS_LIMIT),
            FETCH_TTL_MS,
          );
          remote = result.data;
          fromCache = result.fromCache;
        } catch {
          // keep local only
        }
      }
      if (cancelled) return;
      const demo =
        !configured && remote.length === 0 && local.length === 0
          ? getLatestFeed()
          : [];
      const merged = mergeFeed(remote, local, demo);
      setFeed(merged);
      if (remote.length) {
        setSource(fromCache ? "firestore(cache)" : "firestore");
      } else if (local.length) setSource("local");
      else if (demo.length) setSource("demo（預覽）");
      else setSource(configured ? "firestore" : "empty");
    }

    void load();
    let lastFocusAt = 0;
    const onFocus = () => {
      const now = Date.now();
      if (now - lastFocusAt < 8_000) return;
      lastFocusAt = now;
      void load();
    };
    window.addEventListener("focus", onFocus);
    return () => {
      cancelled = true;
      window.removeEventListener("focus", onFocus);
    };
  }, [semesterStart]);

  const openFeed = feed.filter((i) => i.status === "pending_fix");
  const weekRows = weeklyDeficiencyByClass(feed).filter((r) => r.count > 0);
  const monthRows = monthlyDeficiencyByClass(feed).filter((r) => r.count > 0);
  const semesterRows = semesterDeficiencyByClass(feed).filter(
    (r) => r.count > 0,
  );
  const weekLabel = `${taiwanWeekStart().replaceAll("-", "/")}～${taiwanWeekEnd().replaceAll("-", "/")}`;
  const monthLabel = `${taiwanMonthStart().replaceAll("-", "/")}～${taiwanMonthEnd().replaceAll("-", "/")}`;
  const semesterLabel = `${taiwanSemesterStart().replaceAll("-", "/")}～${taiwanSemesterEnd().replaceAll("-", "/")}`;
  const hasRanks =
    weekRows.length > 0 || monthRows.length > 0 || semesterRows.length > 0;

  return (
    <div className="space-y-2 sm:space-y-2.5">
      <SetupStatusBanner />

      <header className="animate-rise px-0.5">
        <h1 className="font-[family-name:var(--font-display)] text-xl font-extrabold leading-tight text-ink sm:text-2xl">
          {HALL_PAGE_TITLE}
        </h1>
        <p className="mt-0.5 text-xs text-muted">
          {TEACHER_ZONE_TAGLINE}
          {liveHint ? ` · ${liveHint}` : ""}
          {source ? ` · ${source}` : ""}
        </p>
      </header>

      <HallSummary feed={feed} />

      <HallFeed
        items={openFeed.slice(0, 24)}
        highlightClassId={pinnedClassId}
      />

      {hasRanks ? (
        <section className="panel animate-rise space-y-3 p-2.5 sm:p-3">
          <div className="flex items-baseline justify-between gap-2">
            <h2 className="font-[family-name:var(--font-display)] text-base font-bold text-mint">
              累計提醒
            </h2>
            <span className="text-[11px] text-muted">同班同日只算一次</span>
          </div>
          <WeeklyBoard
            rows={weekRows}
            weekLabel={weekLabel}
            highlightClassId={pinnedClassId}
            limit={5}
          />
          <RankBoard
            title="本月累計提醒"
            hint={`${monthLabel} · 提醒多的在前`}
            rows={monthRows}
            highlightClassId={pinnedClassId}
            limit={5}
          />
          <RankBoard
            title="本學期累計提醒"
            hint={`${semesterLabel}（上 8–1／下 2–7）`}
            rows={semesterRows}
            highlightClassId={pinnedClassId}
            limit={5}
          />
        </section>
      ) : null}

      <details className="panel animate-rise p-2.5 sm:p-3" open={!pinnedClassId}>
        <summary className="cursor-pointer list-none font-[family-name:var(--font-display)] text-base font-bold text-mint [&::-webkit-details-marker]:hidden">
          全校班級
          <span className="ml-2 text-[11px] font-normal text-muted">
            點班查看詳情
          </span>
        </summary>
        <div className="mt-2">
          <ClassDirectory
            classes={allClasses}
            highlightClassId={pinnedClassId}
            compact
          />
        </div>
      </details>

      {pinnedClassId ? (
        <MyClassCard classId={pinnedClassId} inspections={feed} />
      ) : null}
    </div>
  );
}

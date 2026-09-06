"use client";

import { useEffect, useMemo, useState } from "react";
import { LiveBoard } from "@/components/LiveBoard";
import { FETCH_TTL_MS, setCached, withTtlCache } from "@/lib/cache/ttl";
import { isFirebaseConfigured } from "@/lib/firebase/client";
import {
  fetchInspectionIdsWithFixPhotos,
  fetchLatestInspections,
} from "@/lib/firebase/firestore";
import { getLocalInspections } from "@/lib/local/store";
import { onInspectionUpdate } from "@/lib/live/inspection-events";
import { useLiveFeedSubscription } from "@/lib/mqtt/useLiveFeed";
import { getLatestFeed } from "@/lib/seed/demo-data";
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

export function BoardClient() {
  const [items, setItems] = useState<InspectionDoc[]>(() =>
    isFirebaseConfigured() ? [] : getLatestFeed(),
  );
  const [fixReportedIds, setFixReportedIds] = useState<string[]>([]);

  useLiveFeedSubscription((payload) => {
    const doc = liveToInspection(payload);
    setItems((prev) => {
      const next = mergeFeed([doc], [], prev);
      setCached("board:latest", next.slice(0, 50), FETCH_TTL_MS);
      return next;
    });
  });

  useEffect(() => {
    let cancelled = false;

    async function load() {
      const local = getLocalInspections();
      let remote: InspectionDoc[] = [];
      const configured = isFirebaseConfigured();
      if (configured) {
        try {
          const result = await withTtlCache(
            "board:latest",
            () => fetchLatestInspections(50),
            FETCH_TTL_MS,
          );
          remote = result.data;
        } catch {
          // keep local
        }
      }
      if (cancelled) return;
      const demo =
        !configured && remote.length === 0 && local.length === 0
          ? getLatestFeed()
          : [];
      setItems(mergeFeed(remote, local, demo));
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
  }, []);

  useEffect(() => {
    return onInspectionUpdate((doc) => {
      setItems((prev) => {
        const next = mergeFeed([doc], [], prev);
        setCached("board:latest", next.slice(0, 50), FETCH_TTL_MS);
        return next;
      });
    });
  }, []);

  const openIdsKey = useMemo(
    () =>
      items
        .filter((i) => i.status !== "fixed")
        .map((i) => i.inspection_id)
        .sort()
        .join("|"),
    [items],
  );

  useEffect(() => {
    if (!isFirebaseConfigured() || !openIdsKey) {
      setFixReportedIds([]);
      return;
    }
    const ids = openIdsKey.split("|").filter(Boolean);
    let cancelled = false;
    const timer = window.setTimeout(() => {
      void fetchInspectionIdsWithFixPhotos(ids)
        .then((found) => {
          if (!cancelled) setFixReportedIds(found);
        })
        .catch(() => {
          if (!cancelled) setFixReportedIds([]);
        });
    }, 700);
    return () => {
      cancelled = true;
      window.clearTimeout(timer);
    };
  }, [openIdsKey]);

  return <LiveBoard items={items} fixReportedIds={fixReportedIds} />;
}

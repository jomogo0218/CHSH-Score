"use client";

import { isFirebaseConfigured } from "@/lib/firebase/client";
import { subscribeLunchReports } from "@/lib/firebase/firestore";
import type { LunchReportDoc } from "@/lib/types";
import { emitLunchPendingCount } from "@/lib/live/lunch-events";

type Handler = (rows: LunchReportDoc[]) => void;

const handlers = new Set<Handler>();
let unsubFirestore: (() => void) | null = null;
let lastRows: LunchReportDoc[] | null = null;

function broadcast(rows: LunchReportDoc[]) {
  lastRows = rows;
  emitLunchPendingCount(rows.filter((row) => row.status === "pending").length);
  for (const handler of handlers) {
    try {
      handler(rows);
    } catch {
      // ignore handler errors
    }
  }
}

function ensureHub() {
  if (unsubFirestore || typeof window === "undefined") return;
  if (!isFirebaseConfigured()) return;
  try {
    unsubFirestore = subscribeLunchReports(broadcast);
  } catch {
    unsubFirestore = null;
    broadcast([]);
  }
}

function teardownHub() {
  unsubFirestore?.();
  unsubFirestore = null;
  lastRows = null;
}

/** 全站共用一條 lunch_reports 訂閱；角標與收件頁共用 */
export function subscribeLunchHub(handler: Handler): () => void {
  if (typeof window === "undefined") return () => undefined;

  handlers.add(handler);
  if (lastRows) {
    try {
      handler(lastRows);
    } catch {
      // ignore
    }
  }
  ensureHub();

  return () => {
    handlers.delete(handler);
    if (handlers.size === 0) teardownHub();
  };
}

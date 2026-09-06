"use client";

import { isFirebaseConfigured } from "@/lib/firebase/client";
import {
  fetchSupplyRequests,
  subscribeSupplyRequests,
} from "@/lib/firebase/firestore";
import type { SupplyRequestDoc } from "@/lib/types";
import { emitSupplyPendingCount } from "@/lib/live/supply-events";

type Handler = (rows: SupplyRequestDoc[]) => void;

const handlers = new Set<Handler>();
let unsubFirestore: (() => void) | null = null;
let lastRows: SupplyRequestDoc[] | null = null;

function broadcast(rows: SupplyRequestDoc[]) {
  lastRows = rows;
  emitSupplyPendingCount(rows.filter((row) => row.status === "pending").length);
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
    unsubFirestore = subscribeSupplyRequests(broadcast);
  } catch {
    unsubFirestore = null;
    void fetchSupplyRequests()
      .then(broadcast)
      .catch(() => broadcast([]));
  }
}

function teardownHub() {
  unsubFirestore?.();
  unsubFirestore = null;
  lastRows = null;
}

/** 全站共用一條 supply_requests 訂閱；多元件只註冊 handler */
export function subscribeSupplyHub(handler: Handler): () => void {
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

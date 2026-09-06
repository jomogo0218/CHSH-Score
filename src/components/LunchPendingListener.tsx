"use client";

import { useEffect } from "react";
import { isFirebaseConfigured } from "@/lib/firebase/client";
import { subscribeLunchHub } from "@/lib/live/lunch-hub";

/** 背景同步午餐 pending 數，供導覽角標使用（與收件頁共用 hub） */
export function LunchPendingListener() {
  useEffect(() => {
    if (!isFirebaseConfigured()) return;
    // hub 會自動 emit pending count；此處訂閱以維持連線
    return subscribeLunchHub(() => undefined);
  }, []);
  return null;
}

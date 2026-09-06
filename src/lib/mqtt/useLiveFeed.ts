"use client";

import { useEffect, useRef } from "react";
import { subscribeLiveFeedHub } from "@/lib/mqtt/live-feed-hub";
import type { LiveFeedPayload } from "@/lib/types";

/**
 * 訂閱全校 live_feed（全站單一連線）；無 MQTT 設定時為 no-op。
 */
export function useLiveFeedSubscription(
  onMessage: (payload: LiveFeedPayload) => void,
) {
  const handlerRef = useRef(onMessage);
  handlerRef.current = onMessage;

  useEffect(() => {
    return subscribeLiveFeedHub((payload) => {
      handlerRef.current(payload);
    });
  }, []);
}

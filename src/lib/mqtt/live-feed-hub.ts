"use client";

import {
  createMqttClient,
  getSchoolClientConfig,
  MQTT_TOPICS,
  type MqttClientLike,
} from "@/lib/mqtt/client";
import type { LiveFeedPayload } from "@/lib/types";

type Handler = (payload: LiveFeedPayload) => void;

const handlers = new Set<Handler>();
let client: MqttClientLike | null = null;
let connectPromise: Promise<void> | null = null;
let refCount = 0;
let subscribed = false;

async function ensureHub() {
  const config = getSchoolClientConfig();
  if (!config) return;

  if (!client) {
    client = createMqttClient(config);
  }
  if (!connectPromise) {
    connectPromise = client
      .connect()
      .then(async () => {
        if (!client || subscribed) return;
        await client.subscribe(MQTT_TOPICS.liveFeed, (_topic, message) => {
          try {
            const data = JSON.parse(message) as LiveFeedPayload;
            if (!data?.class_id) return;
            for (const h of handlers) {
              try {
                h(data);
              } catch {
                // ignore handler errors
              }
            }
          } catch {
            // ignore bad payload
          }
        });
        subscribed = true;
      })
      .catch((err) => {
        console.info("[mqtt] live_feed hub 連線失敗，改用重整／快取", err);
        connectPromise = null;
      });
  }
  await connectPromise;
}

async function teardownHub() {
  const c = client;
  client = null;
  connectPromise = null;
  subscribed = false;
  if (c) {
    try {
      await c.disconnect();
    } catch {
      // ignore
    }
  }
}

/** 全站共用一條 MQTT；多元件只註冊 handler */
export function subscribeLiveFeedHub(handler: Handler): () => void {
  if (typeof window === "undefined") return () => undefined;

  handlers.add(handler);
  refCount += 1;
  void ensureHub();

  return () => {
    handlers.delete(handler);
    refCount = Math.max(0, refCount - 1);
    if (refCount === 0) {
      void teardownHub();
    }
  };
}

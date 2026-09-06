"use client";

import { useEffect } from "react";

type BeforeInstallPromptEvent = Event & {
  prompt: () => Promise<void>;
  userChoice: Promise<{ outcome: "accepted" | "dismissed" }>;
};

function isStandalone(): boolean {
  if (typeof window === "undefined") return true;
  const nav = window.navigator as Navigator & { standalone?: boolean };
  return (
    window.matchMedia("(display-mode: standalone)").matches ||
    nav.standalone === true
  );
}

function isAndroid(): boolean {
  return /Android/i.test(navigator.userAgent);
}

/**
 * Android 靜默安裝：不顯示任何說明。
 * 等系統可安裝後，導師任一次點擊／觸控即跳出原生安裝窗。
 * iOS 不處理。
 */
export function PwaInstallPrompt() {
  useEffect(() => {
    if (typeof window === "undefined") return;
    if (isStandalone() || !isAndroid()) return;

    let deferred: BeforeInstallPromptEvent | null = null;
    let gestured = false;
    let finished = false;

    function cleanup() {
      window.removeEventListener("beforeinstallprompt", onBeforeInstall);
      window.removeEventListener("pointerdown", onGesture, true);
      window.removeEventListener("touchstart", onGesture, true);
      window.removeEventListener("click", onGesture, true);
      window.removeEventListener("appinstalled", onInstalled);
    }

    function onInstalled() {
      finished = true;
      deferred = null;
      cleanup();
    }

    async function tryPrompt() {
      if (finished || !deferred || !gestured) return;
      const ev = deferred;
      deferred = null;
      finished = true;
      try {
        await ev.prompt();
        await ev.userChoice;
      } catch {
        // ignore
      } finally {
        cleanup();
      }
    }

    function onBeforeInstall(e: Event) {
      e.preventDefault();
      deferred = e as BeforeInstallPromptEvent;
      void tryPrompt();
    }

    function onGesture() {
      gestured = true;
      void tryPrompt();
    }

    window.addEventListener("beforeinstallprompt", onBeforeInstall);
    window.addEventListener("appinstalled", onInstalled);
    window.addEventListener("pointerdown", onGesture, true);
    window.addEventListener("touchstart", onGesture, true);
    window.addEventListener("click", onGesture, true);

    return cleanup;
  }, []);

  return null;
}

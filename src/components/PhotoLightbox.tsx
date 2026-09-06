"use client";

import { useEffect, useState } from "react";
import { ChevronLeft, ChevronRight, X, ZoomIn, ZoomOut } from "lucide-react";

type Props = {
  urls: string[];
  index: number;
  alt?: string;
  onClose: () => void;
  onIndexChange?: (index: number) => void;
};

/** 全螢幕放大看照片（給老花眼盡量看清楚） */
export function PhotoLightbox({
  urls,
  index,
  alt = "照片",
  onClose,
  onIndexChange,
}: Props) {
  const safeIndex = Math.min(Math.max(0, index), Math.max(0, urls.length - 1));
  const url = urls[safeIndex];
  const [zoom, setZoom] = useState(1);
  const multi = urls.length > 1;

  useEffect(() => {
    setZoom(1);
  }, [safeIndex, url]);

  useEffect(() => {
    function onKey(e: KeyboardEvent) {
      if (e.key === "Escape") onClose();
      if (e.key === "ArrowLeft" && multi) {
        onIndexChange?.(Math.max(0, safeIndex - 1));
      }
      if (e.key === "ArrowRight" && multi) {
        onIndexChange?.(Math.min(urls.length - 1, safeIndex + 1));
      }
    }
    document.addEventListener("keydown", onKey);
    const prev = document.body.style.overflow;
    document.body.style.overflow = "hidden";
    return () => {
      document.removeEventListener("keydown", onKey);
      document.body.style.overflow = prev;
    };
  }, [onClose, onIndexChange, safeIndex, multi, urls.length]);

  if (!url) return null;

  return (
    <div
      className="fixed inset-0 z-[100] flex flex-col bg-black/92"
      role="dialog"
      aria-modal="true"
      aria-label="放大檢視照片"
    >
      <div className="flex shrink-0 items-center justify-between gap-2 px-3 py-2.5 text-white">
        <p className="min-w-0 truncate text-base font-bold">
          {multi ? `${safeIndex + 1} / ${urls.length}` : "放大檢視"}
        </p>
        <div className="flex items-center gap-1.5">
          <button
            type="button"
            className="inline-flex h-11 min-w-11 items-center justify-center rounded-xl bg-white/15 px-3 text-sm font-bold"
            onClick={() => setZoom((z) => Math.max(1, Number((z - 0.5).toFixed(1))))}
            aria-label="縮小"
          >
            <ZoomOut size={22} />
          </button>
          <button
            type="button"
            className="inline-flex h-11 min-w-[3.5rem] items-center justify-center rounded-xl bg-white/15 px-2 text-sm font-bold tabular-nums"
            onClick={() => setZoom((z) => (z >= 2.5 ? 1 : Number((z + 0.5).toFixed(1))))}
            aria-label="放大"
          >
            {zoom.toFixed(1)}×
          </button>
          <button
            type="button"
            className="inline-flex h-11 min-w-11 items-center justify-center rounded-xl bg-white/15 px-3 text-sm font-bold"
            onClick={() => setZoom((z) => Math.min(3, Number((z + 0.5).toFixed(1))))}
            aria-label="再放大"
          >
            <ZoomIn size={22} />
          </button>
          <button
            type="button"
            className="inline-flex h-11 min-w-11 items-center justify-center rounded-xl bg-white/20 px-3 text-sm font-bold"
            onClick={onClose}
            aria-label="關閉"
          >
            <X size={24} />
          </button>
        </div>
      </div>

      <div className="relative min-h-0 flex-1">
        {multi ? (
          <>
            <button
              type="button"
              disabled={safeIndex <= 0}
              onClick={() => onIndexChange?.(safeIndex - 1)}
              className="absolute left-2 top-1/2 z-10 inline-flex h-14 w-14 -translate-y-1/2 items-center justify-center rounded-full bg-white/20 text-white disabled:opacity-30"
              aria-label="上一張"
            >
              <ChevronLeft size={32} />
            </button>
            <button
              type="button"
              disabled={safeIndex >= urls.length - 1}
              onClick={() => onIndexChange?.(safeIndex + 1)}
              className="absolute right-2 top-1/2 z-10 inline-flex h-14 w-14 -translate-y-1/2 items-center justify-center rounded-full bg-white/20 text-white disabled:opacity-30"
              aria-label="下一張"
            >
              <ChevronRight size={32} />
            </button>
          </>
        ) : null}

        <div
          className="flex h-full w-full items-center justify-center overflow-auto p-2"
          onClick={onClose}
        >
          {/* eslint-disable-next-line @next/next/no-img-element */}
          <img
            src={url}
            alt={alt}
            onClick={(e) => {
              e.stopPropagation();
              setZoom((z) => (z >= 2 ? 1 : 2));
            }}
            className="max-h-[min(92dvh,100%)] max-w-[min(100vw,56rem)] origin-center object-contain transition-transform duration-150"
            style={{ transform: `scale(${zoom})` }}
            draggable={false}
          />
        </div>
      </div>

      <p className="shrink-0 px-3 pb-3 text-center text-sm text-white/75">
        點照片可切換 1×／2× · 上方按鈕可再放大到 3× · 點黑底關閉
      </p>
    </div>
  );
}

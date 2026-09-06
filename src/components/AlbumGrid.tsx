"use client";

import { useMemo, useState } from "react";
import { PhotoLightbox } from "@/components/PhotoLightbox";
import { StatusBadge } from "@/components/StatusBadge";
import { WaitOverlay } from "@/components/WaitOverlay";
import { useIsAdmin } from "@/lib/auth/use-is-admin";
import { invalidateCache } from "@/lib/cache/ttl";
import { isFirebaseConfigured } from "@/lib/firebase/client";
import {
  clearInspectionCoverPhoto,
  deleteInspectionItemPhoto,
  deleteInspectionItemPhotosBatch,
  markInspectionFixed,
} from "@/lib/firebase/firestore";
import { broadcastInspection } from "@/lib/mqtt/broadcast";
import { markLocalInspectionFixed } from "@/lib/local/store";
import {
  deleteR2PhotoByUrl,
  deleteR2PhotosByUrls,
} from "@/lib/r2/admin-delete";
import { isFixOverdue } from "@/lib/time/taiwan";
import type { InspectionDoc, InspectionItemDoc } from "@/lib/types";

function ImprovedStamp() {
  return (
    <div
      className="pointer-events-none absolute inset-0 z-10 flex items-center justify-center bg-black/10"
      aria-hidden
    >
      <span className="rotate-[-20deg] rounded-md border-[3px] border-mint bg-paper/90 px-2.5 py-1 text-base font-black tracking-[0.35em] text-mint shadow-md sm:px-3 sm:text-lg">
        已改善
      </span>
    </div>
  );
}

function selKey(inspectionId: string, itemId: string) {
  return `${inspectionId}::${itemId}`;
}

type PhotoRow = Pick<
  InspectionItemDoc,
  "item_id" | "photo_url" | "category" | "note" | "score_deduction"
>;

/** 自動產生的重複說明一律不顯示；只保留真正有內容的備註 */
function photoCaption(item: PhotoRow): string | null {
  const category = (item.category ?? "").trim();
  const note = (item.note ?? "").trim();
  if (!note) return null;
  if (category && (note === category || note.startsWith(category))) return null;
  if (/巡察佐證/.test(note)) return null;
  if (/^\d+\s*\/\s*\d+$/.test(note) || /^佐證/.test(note)) return null;
  return note;
}

export function AlbumGrid({
  inspections,
  itemsByInspection,
  classId,
  onInspectionUpdated,
  onItemRemoved,
  /** teacher：只看缺失照；staff：可確認已改善 */
  mode = "teacher",
}: {
  inspections: InspectionDoc[];
  itemsByInspection: Record<string, InspectionItemDoc[]>;
  classId: string;
  onInspectionUpdated?: (inspection: InspectionDoc) => void;
  onItemRemoved?: (inspectionId: string, itemId: string) => void;
  mode?: "teacher" | "staff";
}) {
  const { isAdmin } = useIsAdmin();
  const staff = mode === "staff" || isAdmin;
  const [busyId, setBusyId] = useState<string | null>(null);
  const [deleting, setDeleting] = useState(false);
  const [selected, setSelected] = useState<Set<string>>(() => new Set());
  const [message, setMessage] = useState<string | null>(null);
  const [viewer, setViewer] = useState<{
    urls: string[];
    index: number;
  } | null>(null);

  const photosByInsp = useMemo(() => {
    const map = new Map<string, PhotoRow[]>();
    for (const insp of inspections) {
      const items = itemsByInspection[insp.inspection_id] ?? [];
      const photos: PhotoRow[] =
        items.length > 0
          ? items
          : [
              {
                item_id: "cover",
                photo_url: insp.cover_photo_url ?? "",
                category: "封面",
                note: insp.summary_blog,
                score_deduction: 0,
              },
            ];
      map.set(
        insp.inspection_id,
        photos.filter((p) => Boolean(p.photo_url)),
      );
    }
    return map;
  }, [inspections, itemsByInspection]);

  function toggleSelect(inspectionId: string, itemId: string) {
    const key = selKey(inspectionId, itemId);
    setSelected((prev) => {
      const next = new Set(prev);
      if (next.has(key)) next.delete(key);
      else next.add(key);
      return next;
    });
  }

  function selectAllForDay(insp: InspectionDoc) {
    const photos = photosByInsp.get(insp.inspection_id) ?? [];
    setSelected((prev) => {
      const next = new Set(prev);
      for (const p of photos) next.add(selKey(insp.inspection_id, p.item_id));
      return next;
    });
  }

  function clearDaySelection(insp: InspectionDoc) {
    const photos = photosByInsp.get(insp.inspection_id) ?? [];
    setSelected((prev) => {
      const next = new Set(prev);
      for (const p of photos) next.delete(selKey(insp.inspection_id, p.item_id));
      return next;
    });
  }

  async function onConfirmImproved(insp: InspectionDoc) {
    if (insp.status === "fixed") return;
    const ok = window.confirm(
      `確認「${insp.date}」這次巡察已改善成功？\n照片上會蓋上「已改善」章（舊照片保留不刪除）。`,
    );
    if (!ok) return;

    setBusyId(insp.inspection_id);
    setMessage(null);
    try {
      if (isFirebaseConfigured()) {
        await markInspectionFixed(insp.inspection_id, classId);
      } else {
        markLocalInspectionFixed(insp.inspection_id);
      }
      invalidateCache(`class:${classId}`);
      const updated = { ...insp, status: "fixed" as const };
      onInspectionUpdated?.(updated);
      await broadcastInspection(updated);
      setMessage(`${insp.date} 已標為改善成功，已存入本班「歷史」檔案。`);
    } catch (err) {
      const raw = err instanceof Error ? err.message : "標示失敗";
      const denied =
        /permission|insufficient|PERMISSION_DENIED/i.test(raw) ||
        (typeof err === "object" &&
          err !== null &&
          "code" in err &&
          String((err as { code?: string }).code).includes("permission"));
      setMessage(
        denied
          ? "無權限寫入：請在 Firebase Console 發布最新 firestore.rules（允許 status→fixed）。"
          : raw,
      );
    } finally {
      setBusyId(null);
    }
  }

  async function deletePhotosForInspection(
    insp: InspectionDoc,
    targets: PhotoRow[],
  ) {
    const urls = targets.map((t) => t.photo_url).filter(Boolean);
    await deleteR2PhotosByUrls(urls);

    const coverOnly = targets.filter((t) => t.item_id === "cover");
    const itemIds = targets
      .filter((t) => t.item_id !== "cover")
      .map((t) => t.item_id);

    let updated: InspectionDoc | null = null;
    if (itemIds.length > 0) {
      updated = await deleteInspectionItemPhotosBatch(
        itemIds,
        insp.inspection_id,
        classId,
      );
    }
    if (coverOnly.length > 0) {
      updated = await clearInspectionCoverPhoto(insp.inspection_id, classId);
    }

    for (const t of targets) {
      onItemRemoved?.(insp.inspection_id, t.item_id);
    }
    if (updated) {
      onInspectionUpdated?.(updated);
      await broadcastInspection(updated);
    }

    setSelected((prev) => {
      const next = new Set(prev);
      for (const t of targets) {
        next.delete(selKey(insp.inspection_id, t.item_id));
      }
      return next;
    });
  }

  async function onDeleteSelected(insp: InspectionDoc) {
    if (!isAdmin) return;
    const photos = photosByInsp.get(insp.inspection_id) ?? [];
    const targets = photos.filter((p) =>
      selected.has(selKey(insp.inspection_id, p.item_id)),
    );
    if (targets.length === 0) {
      setMessage("請先勾選要刪除的照片");
      return;
    }
    const ok = window.confirm(
      `確定刪除「${insp.date}」已勾選的 ${targets.length} 張照片？\n雲端檔案與紀錄都會移除，無法復原。`,
    );
    if (!ok) return;

    setDeleting(true);
    setMessage(null);
    try {
      await deletePhotosForInspection(insp, targets);
      setMessage(`已刪除 ${targets.length} 張照片。`);
    } catch (err) {
      setMessage(err instanceof Error ? err.message : "刪除失敗");
    } finally {
      setDeleting(false);
    }
  }

  async function onDeleteAllDay(insp: InspectionDoc) {
    if (!isAdmin) return;
    const photos = photosByInsp.get(insp.inspection_id) ?? [];
    if (photos.length === 0) return;
    const ok = window.confirm(
      `確定清除「${insp.date}」全部 ${photos.length} 張照片？\n雲端檔案與紀錄都會移除，無法復原。`,
    );
    if (!ok) return;

    setDeleting(true);
    setMessage(null);
    try {
      await deletePhotosForInspection(insp, photos);
      setMessage(`已清除 ${insp.date} 全部 ${photos.length} 張照片。`);
    } catch (err) {
      setMessage(err instanceof Error ? err.message : "刪除失敗");
    } finally {
      setDeleting(false);
    }
  }

  async function onDeleteOne(insp: InspectionDoc, item: PhotoRow) {
    if (!isAdmin || !item.photo_url) return;
    const ok = window.confirm(
      `確定刪除「${insp.date}」這張照片？\n分類：${item.category || "—"}\n雲端檔案與紀錄都會移除，無法復原。`,
    );
    if (!ok) return;

    setDeleting(true);
    setMessage(null);
    try {
      await deleteR2PhotoByUrl(item.photo_url);
      let updated: InspectionDoc | null = null;
      if (item.item_id === "cover") {
        updated = await clearInspectionCoverPhoto(insp.inspection_id, classId);
      } else {
        updated = await deleteInspectionItemPhoto(
          item.item_id,
          insp.inspection_id,
          classId,
        );
      }
      onItemRemoved?.(insp.inspection_id, item.item_id);
      if (updated) {
        onInspectionUpdated?.(updated);
        await broadcastInspection(updated);
      }
      setSelected((prev) => {
        const next = new Set(prev);
        next.delete(selKey(insp.inspection_id, item.item_id));
        return next;
      });
      setMessage("已刪除照片。");
    } catch (err) {
      setMessage(err instanceof Error ? err.message : "刪除失敗");
    } finally {
      setDeleting(false);
    }
  }

  if (inspections.length === 0) {
    return (
      <p className="rounded-xl border border-dashed border-line bg-paper/60 px-4 py-8 text-center text-sm text-muted">
        目前沒有巡察照片。
      </p>
    );
  }

  return (
    <div className="space-y-4">
      <WaitOverlay
        open={Boolean(busyId)}
        message="請稍候，系統處理中…"
        detail="照片或狀態更新中，請勿關閉頁面"
      />
      {viewer ? (
        <PhotoLightbox
          urls={viewer.urls}
          index={viewer.index}
          onClose={() => setViewer(null)}
          onIndexChange={(index) =>
            setViewer((prev) => (prev ? { ...prev, index } : prev))
          }
        />
      ) : null}
      {staff ? (
        <p className="rounded-lg border border-mint/30 bg-leaf/15 px-3 py-2 text-xs text-ink sm:text-sm">
          確認導師已改善後，請按
          <strong className="text-mint">「確認已改善成功」</strong>
          ，照片會蓋章並存入歷史。
          {isAdmin ? (
            <>
              {" "}
              組長可<strong className="text-coral">勾選多張</strong>
              後一次刪除，或「清除此日全部」。
            </>
          ) : null}
        </p>
      ) : null}
      {message ? <p className="text-sm text-mint">{message}</p> : null}
      {inspections.map((insp) => {
        const photos = photosByInsp.get(insp.inspection_id) ?? [];
        const improved = insp.status === "fixed";
        const daySelected = photos.filter((p) =>
          selected.has(selKey(insp.inspection_id, p.item_id)),
        ).length;
        const allSelected =
          photos.length > 0 && daySelected === photos.length;

        return (
          <article
            key={insp.inspection_id}
            className={`space-y-2 rounded-xl border bg-paper/70 p-2.5 sm:p-3 ${
              !improved ? "alert-box" : "border-line"
            }`}
          >
            <div className="flex flex-wrap items-center gap-2">
              <h3 className="font-[family-name:var(--font-display)] text-base font-bold text-ink">
                {insp.date.replaceAll("-", "/")}
              </h3>
              <StatusBadge
                status={insp.status}
                overdue={isFixOverdue(insp.date, insp.status)}
              />
            </div>
            {insp.summary_blog ? (
              <p className="text-sm font-semibold leading-snug text-ink">
                {insp.summary_blog}
              </p>
            ) : null}

            {staff && !improved ? (
              <button
                type="button"
                disabled={busyId === insp.inspection_id}
                onClick={() => void onConfirmImproved(insp)}
                className="btn-block btn-primary btn-wide text-sm"
              >
                {busyId === insp.inspection_id
                  ? "請稍候…"
                  : "確認已改善成功（照片蓋章）"}
              </button>
            ) : null}
            {staff && improved ? (
              <p className="rounded-lg bg-leaf/20 px-3 py-2 text-center text-sm font-semibold text-mint">
                已確認改善成功 · 已存入歷史檔案
              </p>
            ) : null}

            {isAdmin && photos.length > 0 ? (
              <div className="rounded-lg border border-coral/40 bg-coral/5 p-2.5">
                <p className="mb-2 text-[11px] font-semibold text-coral">
                  組長管理（刪除無法復原）
                </p>
                <div className="flex flex-wrap gap-2">
                <button
                  type="button"
                  disabled={deleting}
                  onClick={() =>
                    allSelected
                      ? clearDaySelection(insp)
                      : selectAllForDay(insp)
                  }
                  className="btn-block px-2.5 py-1.5 text-xs"
                >
                  {allSelected ? "取消全選" : "全選此日"}
                </button>
                <button
                  type="button"
                  disabled={deleting || daySelected === 0}
                  onClick={() => void onDeleteSelected(insp)}
                  className="btn-block px-2.5 py-1.5 text-xs font-bold text-coral ring-1 ring-coral/40 disabled:opacity-40"
                >
                  {deleting
                    ? "刪除中…"
                    : `刪除所選${daySelected ? `（${daySelected}）` : ""}`}
                </button>
                <button
                  type="button"
                  disabled={deleting}
                  onClick={() => void onDeleteAllDay(insp)}
                  className="btn-block bg-coral px-2.5 py-1.5 text-xs font-bold text-white disabled:opacity-60"
                >
                  清除此日全部
                </button>
                </div>
              </div>
            ) : null}

            <div className="grid grid-cols-2 gap-2 sm:grid-cols-3">
              {photos.map((item, photoIdx) => {
                const key = selKey(insp.inspection_id, item.item_id);
                const checked = selected.has(key);
                const caption = photoCaption(item);
                const dayUrls = photos
                  .map((p) => p.photo_url)
                  .filter(Boolean);
                return (
                  <figure
                    key={item.item_id}
                    className={`overflow-hidden rounded-lg border bg-paper/90 ${
                      checked
                        ? "border-coral ring-2 ring-coral/30"
                        : !improved && item.score_deduction < 0
                          ? "alert-box"
                          : "border-line"
                    }`}
                  >
                    <div className="relative">
                      {item.photo_url ? (
                        <button
                          type="button"
                          className="block w-full text-left"
                          onClick={() =>
                            setViewer({
                              urls: dayUrls,
                              index: Math.max(
                                0,
                                dayUrls.indexOf(item.photo_url),
                              ),
                            })
                          }
                          aria-label={`放大查看照片 ${photoIdx + 1}`}
                        >
                          {/* eslint-disable-next-line @next/next/no-img-element */}
                          <img
                            src={item.photo_url}
                            alt={
                              caption ||
                              item.category ||
                              `照片 ${photoIdx + 1}`
                            }
                            className={`aspect-[4/3] w-full object-cover ${
                              improved ? "opacity-90" : ""
                            }`}
                          />
                          <span className="pointer-events-none absolute right-1.5 top-1.5 z-[5] rounded bg-black/55 px-1.5 py-0.5 text-[10px] font-bold text-white">
                            放大
                          </span>
                        </button>
                      ) : (
                        <div className="flex aspect-[4/3] items-center justify-center bg-paper text-xs text-muted">
                          無照片
                        </div>
                      )}
                      <span className="absolute bottom-1.5 left-1.5 z-10 rounded bg-black/55 px-1.5 py-0.5 text-[10px] font-bold tabular-nums text-white">
                        {photoIdx + 1}/{photos.length}
                      </span>
                      {improved && item.photo_url ? <ImprovedStamp /> : null}
                      {isAdmin && item.photo_url ? (
                        <>
                          <label className="absolute left-1.5 top-1.5 z-20 flex h-7 w-7 cursor-pointer items-center justify-center rounded-md bg-black/55 text-white">
                            <input
                              type="checkbox"
                              checked={checked}
                              onChange={() =>
                                toggleSelect(insp.inspection_id, item.item_id)
                              }
                              className="h-4 w-4 accent-coral"
                              aria-label={`選取照片 ${photoIdx + 1}`}
                            />
                          </label>
                          <button
                            type="button"
                            disabled={deleting}
                            onClick={() => void onDeleteOne(insp, item)}
                            className="absolute bottom-1.5 right-1.5 z-20 rounded-lg bg-coral px-2 py-1 text-[11px] font-bold text-white shadow-md disabled:opacity-60"
                          >
                            刪除
                          </button>
                        </>
                      ) : null}
                    </div>
                    {caption ? (
                      <figcaption className="px-2 py-1.5 text-[11px] leading-snug text-muted">
                        {caption}
                      </figcaption>
                    ) : null}
                  </figure>
                );
              })}
            </div>
          </article>
        );
      })}
    </div>
  );
}

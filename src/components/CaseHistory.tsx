"use client";

import { useState } from "react";
import { PhotoLightbox } from "@/components/PhotoLightbox";
import { StatusBadge } from "@/components/StatusBadge";
import { WaitOverlay } from "@/components/WaitOverlay";
import { useIsAdmin } from "@/lib/auth/use-is-admin";
import { isFirebaseConfigured } from "@/lib/firebase/client";
import {
  deleteCommentDoc,
  deleteInspectionItemPhoto,
  deleteInspectionItemPhotosBatch,
  deleteInspectionRecord,
  fetchComments,
  fetchInspectionItems,
} from "@/lib/firebase/firestore";
import {
  getLocalCommentsByClass,
  getLocalItems,
} from "@/lib/local/store";
import {
  deleteR2PhotoByUrl,
  deleteR2PhotosByUrls,
} from "@/lib/r2/admin-delete";
import { getCommentsForInspection, getItemsForInspection } from "@/lib/seed/demo-data";
import { deficiencyCountOf, formatDeficiency } from "@/lib/scoring/deficiency";
import type { CommentDoc, InspectionDoc, InspectionItemDoc } from "@/lib/types";

function ImprovedStamp() {
  return (
    <div
      className="pointer-events-none absolute inset-0 z-10 flex items-center justify-center bg-black/10"
      aria-hidden
    >
      <span className="rotate-[-20deg] rounded-md border-[3px] border-mint bg-paper/90 px-2 py-0.5 text-sm font-black tracking-[0.3em] text-mint shadow-md">
        已改善
      </span>
    </div>
  );
}

type DetailCache = {
  items: InspectionItemDoc[];
  comments: CommentDoc[];
};

/**
 * 已改善／已銷案案件檔案：點開即可重看當日照片、說明與回報佐證。
 * 資料本來就保留在 Firestore，此區只是班級頁的歷史入口。
 */
export function CaseHistory({
  inspections,
  classId,
  initialItemsByInspection,
  initialComments,
  compact = false,
  onInspectionDeleted,
}: {
  inspections: InspectionDoc[];
  classId: string;
  initialItemsByInspection: Record<string, InspectionItemDoc[]>;
  initialComments: CommentDoc[];
  compact?: boolean;
  onInspectionDeleted?: (inspectionId: string) => void;
}) {
  const { isAdmin } = useIsAdmin();
  const [deletingId, setDeletingId] = useState<string | null>(null);
  const [selected, setSelected] = useState<Set<string>>(() => new Set());
  const [batchBusy, setBatchBusy] = useState(false);
  const [msg, setMsg] = useState<string | null>(null);
  const history = inspections
    .filter((i) => i.status === "fixed")
    .sort((a, b) => b.date.localeCompare(a.date));

  const [openId, setOpenId] = useState<string | null>(null);
  const [busyId, setBusyId] = useState<string | null>(null);
  const [viewer, setViewer] = useState<{ urls: string[]; index: number } | null>(
    null,
  );
  const [details, setDetails] = useState<Record<string, DetailCache>>(() => {
    const seed: Record<string, DetailCache> = {};
    for (const insp of history) {
      const items = initialItemsByInspection[insp.inspection_id] ?? [];
      const comments = initialComments.filter(
        (c) => c.inspection_id === insp.inspection_id,
      );
      if (items.length || comments.length) {
        seed[insp.inspection_id] = { items, comments };
      }
    }
    return seed;
  });

  async function ensureDetails(insp: InspectionDoc) {
    const id = insp.inspection_id;
    if (details[id]?.items.length) return;

    setBusyId(id);
    try {
      let items = initialItemsByInspection[id] ?? [];
      if (!items.length) items = getLocalItems(id);
      if (!items.length) items = getItemsForInspection(id);
      let comments = initialComments.filter((c) => c.inspection_id === id);

      if (isFirebaseConfigured()) {
        try {
          const remoteItems = await fetchInspectionItems(id);
          if (remoteItems.length) items = remoteItems;
          const remoteComments = await fetchComments(id);
          if (remoteComments.length) {
            const map = new Map<string, CommentDoc>();
            for (const c of [...comments, ...remoteComments]) {
              map.set(c.comment_id, c);
            }
            comments = [...map.values()].sort((a, b) =>
              b.created_at.localeCompare(a.created_at),
            );
          }
        } catch {
          // keep local/demo
        }
      } else {
        const localComments = getLocalCommentsByClass(classId).filter(
          (c) => c.inspection_id === id,
        );
        if (localComments.length) comments = localComments;
      }

      if (!items.length && insp.cover_photo_url) {
        items = [
          {
            item_id: "cover",
            inspection_id: id,
            category: "封面",
            score_deduction: 0,
            note: insp.summary_blog,
            photo_url: insp.cover_photo_url,
            photo_timestamp: "",
          },
        ];
      }

      setDetails((prev) => ({ ...prev, [id]: { items, comments } }));
    } finally {
      setBusyId(null);
    }
  }

  async function onToggle(insp: InspectionDoc) {
    const id = insp.inspection_id;
    if (openId === id) {
      setOpenId(null);
      return;
    }
    setOpenId(id);
    await ensureDetails(insp);
  }

  async function onDeleteItem(insp: InspectionDoc, item: InspectionItemDoc) {
    if (!isAdmin || !item.photo_url || item.item_id === "cover") return;
    const ok = window.confirm(
      `確定刪除「${insp.date}」這張歷史照片？\n雲端檔案與紀錄都會移除，無法復原。`,
    );
    if (!ok) return;
    setDeletingId(item.item_id);
    setMsg(null);
    try {
      await deleteR2PhotoByUrl(item.photo_url);
      await deleteInspectionItemPhoto(
        item.item_id,
        insp.inspection_id,
        classId,
      );
      setDetails((prev) => {
        const cur = prev[insp.inspection_id];
        if (!cur) return prev;
        return {
          ...prev,
          [insp.inspection_id]: {
            ...cur,
            items: cur.items.filter((i) => i.item_id !== item.item_id),
          },
        };
      });
      setSelected((prev) => {
        const next = new Set(prev);
        next.delete(item.item_id);
        return next;
      });
      setMsg("已刪除照片。");
    } catch (err) {
      setMsg(err instanceof Error ? err.message : "刪除失敗");
    } finally {
      setDeletingId(null);
    }
  }

  async function onDeleteSelected(insp: InspectionDoc) {
    if (!isAdmin) return;
    const detail = details[insp.inspection_id];
    if (!detail) return;
    const targets = detail.items.filter(
      (i) =>
        selected.has(i.item_id) &&
        i.photo_url &&
        i.item_id !== "cover",
    );
    if (targets.length === 0) {
      setMsg("請先勾選要刪除的照片");
      return;
    }
    const ok = window.confirm(
      `確定刪除「${insp.date}」已勾選的 ${targets.length} 張照片？無法復原。`,
    );
    if (!ok) return;
    setBatchBusy(true);
    setMsg(null);
    try {
      await deleteR2PhotosByUrls(targets.map((t) => t.photo_url));
      await deleteInspectionItemPhotosBatch(
        targets.map((t) => t.item_id),
        insp.inspection_id,
        classId,
      );
      const removed = new Set(targets.map((t) => t.item_id));
      setDetails((prev) => {
        const cur = prev[insp.inspection_id];
        if (!cur) return prev;
        return {
          ...prev,
          [insp.inspection_id]: {
            ...cur,
            items: cur.items.filter((i) => !removed.has(i.item_id)),
          },
        };
      });
      setSelected((prev) => {
        const next = new Set(prev);
        for (const id of removed) next.delete(id);
        return next;
      });
      setMsg(`已刪除 ${targets.length} 張照片。`);
    } catch (err) {
      setMsg(err instanceof Error ? err.message : "刪除失敗");
    } finally {
      setBatchBusy(false);
    }
  }

  async function onDeleteAllDayPhotos(insp: InspectionDoc) {
    if (!isAdmin) return;
    const detail = details[insp.inspection_id];
    if (!detail) return;
    const targets = detail.items.filter(
      (i) => i.photo_url && i.item_id !== "cover",
    );
    if (targets.length === 0) return;
    const ok = window.confirm(
      `確定清除「${insp.date}」全部 ${targets.length} 張歷史照片？無法復原。`,
    );
    if (!ok) return;
    setBatchBusy(true);
    setMsg(null);
    try {
      await deleteR2PhotosByUrls(targets.map((t) => t.photo_url));
      await deleteInspectionItemPhotosBatch(
        targets.map((t) => t.item_id),
        insp.inspection_id,
        classId,
      );
      setDetails((prev) => {
        const cur = prev[insp.inspection_id];
        if (!cur) return prev;
        return {
          ...prev,
          [insp.inspection_id]: {
            ...cur,
            items: cur.items.filter((i) => i.item_id === "cover" || !i.photo_url),
          },
        };
      });
      setSelected(new Set());
      setMsg(`已清除 ${targets.length} 張照片。`);
    } catch (err) {
      setMsg(err instanceof Error ? err.message : "刪除失敗");
    } finally {
      setBatchBusy(false);
    }
  }

  async function collectPhotoUrls(insp: InspectionDoc): Promise<string[]> {
    const urls: string[] = [];
    if (insp.cover_photo_url) urls.push(insp.cover_photo_url);

    let items =
      details[insp.inspection_id]?.items ??
      initialItemsByInspection[insp.inspection_id] ??
      [];
    let comments =
      details[insp.inspection_id]?.comments ??
      initialComments.filter((c) => c.inspection_id === insp.inspection_id);

    if (isFirebaseConfigured()) {
      try {
        const remoteItems = await fetchInspectionItems(insp.inspection_id);
        if (remoteItems.length) items = remoteItems;
        const remoteComments = await fetchComments(insp.inspection_id);
        if (remoteComments.length) comments = remoteComments;
      } catch {
        // keep local
      }
    }

    for (const item of items) {
      if (item.photo_url) urls.push(item.photo_url);
    }
    for (const c of comments) {
      if (c.reply_photo_url) urls.push(c.reply_photo_url);
    }
    return [...new Set(urls)];
  }

  async function onDeleteRecord(insp: InspectionDoc) {
    if (!isAdmin) return;
    const dateLabel = (insp.date ?? "").replaceAll("-", "/") || insp.inspection_id;
    const ok = window.confirm(
      `確定刪除「${dateLabel}」整筆歷史？\n含所有照片、改善回報與紀錄，無法復原。`,
    );
    if (!ok) return;
    setBatchBusy(true);
    setMsg(null);
    try {
      const photoUrls = await collectPhotoUrls(insp);
      if (photoUrls.length) await deleteR2PhotosByUrls(photoUrls);
      await deleteInspectionRecord(insp.inspection_id, classId);
      setDetails((prev) => {
        const next = { ...prev };
        delete next[insp.inspection_id];
        return next;
      });
      if (openId === insp.inspection_id) setOpenId(null);
      setSelected(new Set());
      onInspectionDeleted?.(insp.inspection_id);
      setMsg(`已刪除「${dateLabel}」整筆歷史。`);
    } catch (err) {
      setMsg(err instanceof Error ? err.message : "刪除失敗");
    } finally {
      setBatchBusy(false);
    }
  }

  async function onDeleteComment(inspId: string, c: CommentDoc) {
    if (!isAdmin) return;
    const ok = window.confirm(
      "確定刪除此則改善回報（含佐證照）？無法復原。",
    );
    if (!ok) return;
    setDeletingId(c.comment_id);
    setMsg(null);
    try {
      if (c.reply_photo_url) await deleteR2PhotoByUrl(c.reply_photo_url);
      await deleteCommentDoc(c.comment_id);
      setDetails((prev) => {
        const cur = prev[inspId];
        if (!cur) return prev;
        return {
          ...prev,
          [inspId]: {
            ...cur,
            comments: cur.comments.filter((x) => x.comment_id !== c.comment_id),
          },
        };
      });
      setMsg("已刪除改善回報。");
    } catch (err) {
      setMsg(err instanceof Error ? err.message : "刪除失敗");
    } finally {
      setDeletingId(null);
    }
  }

  if (history.length === 0) {
    return (
      <p className="rounded-xl border border-dashed border-line bg-paper/60 px-4 py-6 text-center text-sm text-muted">
        尚無歷史檔案。
      </p>
    );
  }

  return (
    <div className="space-y-3">
      <WaitOverlay
        open={Boolean(busyId)}
        message="請稍候，系統處理中…"
        detail="紀錄處理中，請勿關閉頁面"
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
      {compact ? null : (
        <p className="rounded-lg border border-mint/25 bg-leaf/10 px-3 py-2 text-xs text-ink sm:text-sm">
          已改善案件會永久保留。點選日期即可展開當日照片與回報。
          {isAdmin
            ? " 組長可勾選多張一次刪除、清除此日全部，或刪除整筆歷史。"
            : ""}
        </p>
      )}
      {msg ? <p className="text-sm text-mint">{msg}</p> : null}
      <ul className="space-y-2">
        {history.map((insp) => {
          const open = openId === insp.inspection_id;
          const detail = details[insp.inspection_id];
          const loading = busyId === insp.inspection_id;

          return (
            <li
              key={insp.inspection_id}
              className="overflow-hidden rounded-xl border border-line bg-paper/80"
            >
              <button
                type="button"
                onClick={() => void onToggle(insp)}
                className="flex w-full flex-wrap items-center justify-between gap-2 px-3 py-3 text-left hover:bg-leaf/10"
              >
                <div className="min-w-0">
                  <p className="font-[family-name:var(--font-display)] text-base font-bold text-ink">
                    {(insp.date ?? "").replaceAll("-", "/") ||
                      insp.inspection_id}
                  </p>
                  <p className="mt-0.5 line-clamp-1 text-xs text-muted">
                    {insp.summary_blog || "（無說明）"}
                  </p>
                </div>
                <div className="flex shrink-0 items-center gap-2">
                  <span className="text-xs text-muted">
                    {formatDeficiency(deficiencyCountOf(insp))}
                  </span>
                  <StatusBadge status={insp.status} />
                  <span className="text-xs text-muted">
                    {loading ? "載入中…" : open ? "收合" : "查看"}
                  </span>
                </div>
              </button>

              {open ? (
                <div className="space-y-3 border-t border-line bg-paper/50 px-3 py-3">
                  {isAdmin ? (
                    <div className="rounded-lg border border-coral/40 bg-coral/5 p-2.5">
                      <p className="mb-2 text-[11px] font-semibold text-coral">
                        組長管理（刪除無法復原）
                      </p>
                      <div className="flex flex-wrap gap-2">
                      <button
                        type="button"
                        disabled={batchBusy}
                        onClick={() => void onDeleteRecord(insp)}
                        className="btn-block bg-coral px-2.5 py-1.5 text-xs font-bold text-white ring-2 ring-coral/60 disabled:opacity-60"
                      >
                        {batchBusy ? "刪除中…" : "刪除此筆歷史"}
                      </button>
                      </div>
                    </div>
                  ) : null}

                  {insp.summary_blog ? (
                    <p className="text-sm leading-relaxed text-ink">
                      {insp.summary_blog}
                    </p>
                  ) : null}

                  {loading && !detail ? (
                    <p className="text-sm text-muted">正在載入歷史照片…</p>
                  ) : null}

                  {detail && detail.items.length > 0 ? (
                    <>
                      {isAdmin ? (
                        <div className="flex flex-wrap gap-2">
                          <button
                            type="button"
                            disabled={batchBusy}
                            onClick={() => {
                              const ids = detail.items
                                .filter(
                                  (i) => i.photo_url && i.item_id !== "cover",
                                )
                                .map((i) => i.item_id);
                              const allOn = ids.every((id) => selected.has(id));
                              setSelected((prev) => {
                                const next = new Set(prev);
                                if (allOn) {
                                  for (const id of ids) next.delete(id);
                                } else {
                                  for (const id of ids) next.add(id);
                                }
                                return next;
                              });
                            }}
                            className="btn-block px-2.5 py-1.5 text-xs"
                          >
                            全選／取消
                          </button>
                          <button
                            type="button"
                            disabled={batchBusy}
                            onClick={() => void onDeleteSelected(insp)}
                            className="btn-block px-2.5 py-1.5 text-xs font-bold text-coral ring-1 ring-coral/40"
                          >
                            {batchBusy
                              ? "刪除中…"
                              : `刪除所選（${
                                  detail.items.filter((i) =>
                                    selected.has(i.item_id),
                                  ).length
                                }）`}
                          </button>
                          <button
                            type="button"
                            disabled={batchBusy}
                            onClick={() => void onDeleteAllDayPhotos(insp)}
                            className="btn-block bg-coral px-2.5 py-1.5 text-xs font-bold text-white disabled:opacity-60"
                          >
                            清除此日全部
                          </button>
                        </div>
                      ) : null}
                      <div className="grid grid-cols-2 gap-2 sm:grid-cols-3">
                        {detail.items.map((item) => {
                          const checked = selected.has(item.item_id);
                          return (
                            <figure
                              key={item.item_id}
                              className={`overflow-hidden rounded-lg border bg-paper ${
                                checked
                                  ? "border-coral ring-2 ring-coral/30"
                                  : "border-line"
                              }`}
                            >
                              <div className="relative">
                                {item.photo_url ? (
                                  <button
                                    type="button"
                                    className="block w-full"
                                    onClick={() => {
                                      const urls = detail.items
                                        .map((x) => x.photo_url)
                                        .filter(Boolean);
                                      setViewer({
                                        urls,
                                        index: Math.max(
                                          0,
                                          urls.indexOf(item.photo_url),
                                        ),
                                      });
                                    }}
                                    aria-label="放大查看照片"
                                  >
                                    {/* eslint-disable-next-line @next/next/no-img-element */}
                                    <img
                                      src={item.photo_url}
                                      alt={item.note || item.category}
                                      className="aspect-[4/3] w-full object-cover opacity-90"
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
                                {item.photo_url ? <ImprovedStamp /> : null}
                                {isAdmin &&
                                item.photo_url &&
                                item.item_id !== "cover" ? (
                                  <>
                                    <label className="absolute left-1.5 top-1.5 z-20 flex h-7 w-7 cursor-pointer items-center justify-center rounded-md bg-black/55 text-white">
                                      <input
                                        type="checkbox"
                                        checked={checked}
                                        onChange={() =>
                                          setSelected((prev) => {
                                            const next = new Set(prev);
                                            if (next.has(item.item_id)) {
                                              next.delete(item.item_id);
                                            } else {
                                              next.add(item.item_id);
                                            }
                                            return next;
                                          })
                                        }
                                        className="h-4 w-4 accent-coral"
                                      />
                                    </label>
                                    <button
                                      type="button"
                                      disabled={
                                        batchBusy ||
                                        deletingId === item.item_id
                                      }
                                      onClick={() =>
                                        void onDeleteItem(insp, item)
                                      }
                                      className="absolute bottom-1.5 right-1.5 z-20 rounded-lg bg-coral px-2 py-1 text-[11px] font-bold text-white shadow-md disabled:opacity-60"
                                    >
                                      {deletingId === item.item_id
                                        ? "刪除中…"
                                        : "刪除"}
                                    </button>
                                  </>
                                ) : null}
                              </div>
                              {item.note &&
                              !/巡察佐證/.test(item.note) &&
                              !/^\d+\s*\/\s*\d+$/.test(item.note.trim()) &&
                              item.note.trim() !== (item.category ?? "").trim() &&
                              !(
                                item.category &&
                                item.note.startsWith(item.category)
                              ) ? (
                                <figcaption className="px-2 py-1.5 text-[11px] leading-snug text-muted">
                                  <p className="line-clamp-2">{item.note}</p>
                                </figcaption>
                              ) : null}
                            </figure>
                          );
                        })}
                      </div>
                    </>
                  ) : !loading ? (
                    <p className="text-sm text-muted">此筆沒有保存照片細項。</p>
                  ) : null}

                  {detail && detail.comments.length > 0 ? (
                    <div className="space-y-2">
                      <p className="text-xs font-semibold text-ink">
                        當日改善回報
                      </p>
                      {detail.comments.map((c) => (
                        <div
                          key={c.comment_id}
                          className="rounded-lg border border-line bg-paper px-3 py-2"
                        >
                          <div className="mb-1 flex flex-wrap items-baseline justify-between gap-1 text-xs text-muted">
                            <span className="font-semibold text-ink">
                              {c.author_name}
                            </span>
                            <time>
                              {new Date(c.created_at).toLocaleString("zh-TW")}
                            </time>
                          </div>
                          <p className="text-sm leading-relaxed">{c.content}</p>
                          {c.reply_photo_url ? (
                            <button
                              type="button"
                              className="mt-2 block"
                              onClick={() =>
                                setViewer({
                                  urls: [c.reply_photo_url!],
                                  index: 0,
                                })
                              }
                              aria-label="放大改善佐證"
                            >
                              {/* eslint-disable-next-line @next/next/no-img-element */}
                              <img
                                src={c.reply_photo_url}
                                alt="改善佐證"
                                className="max-h-40 rounded-md object-cover"
                              />
                              <span className="mt-1 block text-xs font-semibold text-mint">
                                點擊放大
                              </span>
                            </button>
                          ) : null}
                          {isAdmin ? (
                            <button
                              type="button"
                              disabled={deletingId === c.comment_id}
                              onClick={() =>
                                void onDeleteComment(insp.inspection_id, c)
                              }
                              className="mt-2 text-xs font-bold text-coral underline disabled:opacity-60"
                            >
                              {deletingId === c.comment_id
                                ? "刪除中…"
                                : "刪除此則回報"}
                            </button>
                          ) : null}
                        </div>
                      ))}
                    </div>
                  ) : null}
                </div>
              ) : null}
            </li>
          );
        })}
      </ul>
    </div>
  );
}

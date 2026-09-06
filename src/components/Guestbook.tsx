"use client";

import { useEffect, useMemo, useRef, useState, type FormEvent } from "react";
import { BurstCamera } from "@/components/BurstCamera";
import { PhotoLightbox } from "@/components/PhotoLightbox";
import { WaitOverlay } from "@/components/WaitOverlay";
import { CLASS_ROSTER, ROLE_LABELS, STATUS_LABELS } from "@/lib/constants";
import { useIsAdmin } from "@/lib/auth/use-is-admin";
import { invalidateCache } from "@/lib/cache/ttl";
import { isFirebaseConfigured } from "@/lib/firebase/client";
import { deleteCommentDoc, postComment } from "@/lib/firebase/firestore";
import {
  ensureInspectionPhotoSize,
  formatBytes,
} from "@/lib/image/compress";
import {
  getLocalCommentsByClass,
  saveLocalComment,
} from "@/lib/local/store";
import { enqueueJob } from "@/lib/offline/queue";
import { pushStaffNotify } from "@/lib/notify/staff-push";
import { rememberClassFromReport } from "@/lib/class-pin/remember";
import { deleteR2PhotoByUrl } from "@/lib/r2/admin-delete";
import { isNetworkError, uploadFixPhoto } from "@/lib/r2/fix-upload";
import type { CommentDoc, InspectionDoc } from "@/lib/types";

const DEFAULT_FIX_NOTE = "已打掃完成，請複查。";

type PendingPhoto = {
  id: string;
  file: File;
  preview: string;
  label: string;
};

export function Guestbook({
  comments: initialComments,
  classId,
  inspections,
  compact = false,
}: {
  comments: CommentDoc[];
  classId: string;
  inspections: InspectionDoc[];
  /** 導師精簡：只留拍照＋送出 */
  compact?: boolean;
}) {
  const { isAdmin } = useIsAdmin();
  const cameraRef = useRef<HTMLInputElement>(null);
  const albumRef = useRef<HTMLInputElement>(null);
  const [cameraOpen, setCameraOpen] = useState(false);
  const [deletingId, setDeletingId] = useState<string | null>(null);

  const [comments, setComments] = useState<CommentDoc[]>(() => {
    const local = getLocalCommentsByClass(classId);
    const map = new Map<string, CommentDoc>();
    for (const c of [...initialComments, ...local]) {
      map.set(c.comment_id, c);
    }
    return [...map.values()].sort((a, b) =>
      b.created_at.localeCompare(a.created_at),
    );
  });

  const pending = useMemo(
    () => inspections.filter((i) => i.status === "pending_fix"),
    [inspections],
  );
  const selectable = pending.length ? pending : inspections.slice(0, 5);

  const [inspectionId, setInspectionId] = useState(
    () => selectable[0]?.inspection_id ?? "",
  );
  const [authorName, setAuthorName] = useState(() => {
    const row = CLASS_ROSTER.find((c) => c.class_id === classId);
    return row?.homeroom_teacher?.trim() || "導師";
  });
  const [content, setContent] = useState(DEFAULT_FIX_NOTE);
  const [markFixed, setMarkFixed] = useState(!compact);
  const [busy, setBusy] = useState(false);
  const [waitMessage, setWaitMessage] = useState("請稍候，系統處理中…");
  const [waitDetail, setWaitDetail] = useState(
    "照片上傳與送出中，請勿關閉頁面",
  );
  const [waitProgress, setWaitProgress] = useState<number | undefined>(
    undefined,
  );
  const [message, setMessage] = useState<string | null>(null);
  const [photos, setPhotos] = useState<PendingPhoto[]>([]);
  const [viewerUrl, setViewerUrl] = useState<string | null>(null);
  const photosRef = useRef<PendingPhoto[]>([]);

  useEffect(() => {
    const teacher = CLASS_ROSTER.find((c) => c.class_id === classId)
      ?.homeroom_teacher?.trim();
    if (!teacher) return;
    setAuthorName((prev) => {
      const cur = prev.trim();
      if (!cur || cur === "導師") return teacher;
      if (CLASS_ROSTER.some((c) => c.homeroom_teacher === cur)) return teacher;
      return prev;
    });
  }, [classId]);

  function setPhotoQueue(next: PendingPhoto[]) {
    const nextIds = new Set(next.map((p) => p.id));
    for (const p of photosRef.current) {
      if (!nextIds.has(p.id) && p.preview.startsWith("blob:")) {
        URL.revokeObjectURL(p.preview);
      }
    }
    photosRef.current = next;
    setPhotos(next);
  }

  useEffect(() => {
    return () => {
      for (const p of photosRef.current) {
        if (p.preview.startsWith("blob:")) URL.revokeObjectURL(p.preview);
      }
    };
  }, []);

  async function onPickPhotos(fileList: FileList | null) {
    if (!fileList?.length) return;
    const rawFiles = [...fileList].slice(0, 10);
    setWaitMessage(`壓縮照片 1／${rawFiles.length}`);
    setWaitDetail("處理中，請勿關閉頁面");
    setWaitProgress(0);
    setBusy(true);
    setMessage(null);
    try {
      const added: PendingPhoto[] = [];
      for (let i = 0; i < rawFiles.length; i++) {
        const raw = rawFiles[i];
        setWaitMessage(`壓縮照片 ${i + 1}／${rawFiles.length}`);
        setWaitProgress(Math.round((i / rawFiles.length) * 100));
        const compressed = await ensureInspectionPhotoSize(raw);
        added.push({
          id: `p_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`,
          file: compressed,
          preview: URL.createObjectURL(compressed),
          label: `${formatBytes(raw.size)}→${formatBytes(compressed.size)}`,
        });
        setWaitProgress(Math.round(((i + 1) / rawFiles.length) * 100));
      }
      setPhotoQueue([...photosRef.current, ...added]);
      setMessage(`已加入 ${added.length} 張佐證（可再拍，不會覆蓋舊回報）`);
    } catch (err) {
      setMessage(err instanceof Error ? err.message : "壓縮失敗");
    } finally {
      setBusy(false);
      setWaitProgress(undefined);
      if (cameraRef.current) cameraRef.current.value = "";
      if (albumRef.current) albumRef.current.value = "";
    }
  }

  async function submitReport(queue?: PendingPhoto[]) {
    const list = queue ?? photosRef.current;
    if (!inspectionId) {
      setMessage("請選擇要回覆的巡檢紀錄");
      return;
    }
    if (list.length === 0) {
      setMessage("請先拍照或從相簿選佐證照片。");
      return;
    }

    setWaitMessage(`上傳佐證 1／${list.length}`);
    setWaitDetail("請勿關閉或重新整理頁面");
    setWaitProgress(0);
    setBusy(true);
    setMessage("正在上傳佐證…");
    try {
      const note = content.trim() || DEFAULT_FIX_NOTE;
      const name = authorName.trim() || "導師";
      const savedList: CommentDoc[] = [];
      const willMarkFixed = compact ? false : markFixed;

      if (typeof navigator !== "undefined" && navigator.onLine === false) {
        await enqueueJob({
          id: `fix_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`,
          type: "fix-report",
          classId,
          inspectionId,
          authorName: name,
          content: note,
          markFixed: willMarkFixed,
          photos: await Promise.all(
            list.map(async (photo) => ({
              name: photo.file.name || "fix.jpg",
              mime: photo.file.type || "image/jpeg",
              bytes: await photo.file.arrayBuffer(),
            })),
          ),
          createdAt: new Date().toISOString(),
          attempts: 0,
        });
        rememberClassFromReport({ classId });
        setPhotoQueue([]);
        setMessage(`目前離線，已暫存 ${list.length} 張。連上網後會自動送出。`);
        return;
      }

      for (let i = 0; i < list.length; i++) {
        const photo = list[i];
        setWaitMessage(`上傳佐證 ${i + 1}／${list.length}`);
        setWaitProgress(Math.round((i / list.length) * 90));
        const photoUrl = await uploadFixPhoto(photo.file, classId);
        const noteForPhoto =
          list.length > 1 ? `${note}（${i + 1}/${list.length}）` : note;
        const shouldMarkFixed = willMarkFixed && i === list.length - 1;

        if (isFirebaseConfigured()) {
          const saved = await postComment({
            inspectionId,
            classId,
            authorName: name,
            authorRole: "teacher",
            content: noteForPhoto,
            replyPhotoUrl: photoUrl,
            markFixed: shouldMarkFixed,
          });
          savedList.push(saved);
        } else {
          const local: CommentDoc = {
            comment_id: `local_${Date.now()}_${i}`,
            inspection_id: inspectionId,
            class_id: classId,
            author_role: "teacher",
            author_name: name,
            content: noteForPhoto,
            reply_photo_url: photoUrl,
            created_at: new Date().toISOString(),
            marks_fixed: shouldMarkFixed,
          };
          saveLocalComment(local, shouldMarkFixed);
          savedList.push(local);
        }
        setWaitProgress(Math.round(((i + 1) / list.length) * 90));
      }

      setWaitMessage("發送通知…");
      setWaitProgress(95);
      setComments((prev) => [...savedList, ...prev]);
      invalidateCache(`class:${classId}`);
      rememberClassFromReport({ classId });
      pushStaffNotify({
        type: "fix",
        classId,
        inspectionId,
        authorName: name,
        note,
        photoUrls: savedList
          .map((c) => c.reply_photo_url)
          .filter((u): u is string => Boolean(u)),
      });
      setWaitProgress(100);
      setMessage(
        compact
          ? `✅ 已送出 ${savedList.length} 張，等待組長確認改善`
          : markFixed
            ? `已送出 ${savedList.length} 張佐證，已通知組長，標為已銷案`
            : `已送出 ${savedList.length} 張佐證（累積保留），已通知組長`,
      );
      setPhotoQueue([]);
      setContent(DEFAULT_FIX_NOTE);
    } catch (err) {
      if (isNetworkError(err) && photosRef.current.length > 0) {
        try {
          await enqueueJob({
            id: `fix_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`,
            type: "fix-report",
            classId,
            inspectionId,
            authorName: authorName.trim() || "導師",
            content: content.trim() || DEFAULT_FIX_NOTE,
            markFixed: compact ? false : markFixed,
            photos: await Promise.all(
              photosRef.current.map(async (photo) => ({
                name: photo.file.name || "fix.jpg",
                mime: photo.file.type || "image/jpeg",
                bytes: await photo.file.arrayBuffer(),
              })),
            ),
            createdAt: new Date().toISOString(),
            attempts: 0,
          });
          setPhotoQueue([]);
          setMessage("網路中斷，已暫存。連上網後會自動送出。");
          return;
        } catch {
          // fall through
        }
      }
      const raw = err instanceof Error ? err.message : "送出失敗";
      const denied =
        /permission|insufficient|PERMISSION_DENIED/i.test(raw) ||
        (typeof err === "object" &&
          err !== null &&
          "code" in err &&
          String((err as { code?: string }).code).includes("permission"));
      setMessage(
        denied
          ? "無權限寫入留言：請在 Firebase Console 發布最新 firestore.rules。"
          : raw,
      );
    } finally {
      setBusy(false);
      setWaitProgress(undefined);
    }
  }

  async function onSubmit(e: FormEvent) {
    e.preventDefault();
    await submitReport();
  }

  const showInspectionSelect = !compact && selectable.length > 1;
  const showCommentList = !compact;

  return (
    <div className="space-y-4">
      <WaitOverlay
        open={busy}
        message={waitMessage}
        detail={waitDetail}
        progress={waitProgress}
      />
      {viewerUrl ? (
        <PhotoLightbox
          urls={[viewerUrl]}
          index={0}
          alt="打掃後佐證"
          onClose={() => setViewerUrl(null)}
        />
      ) : null}
      <form
        onSubmit={onSubmit}
        className="space-y-3 rounded-xl border border-line bg-leaf/10 p-4"
      >
        <h3 className="font-semibold text-ink">拍照回報</h3>
        {compact ? (
          <p className="text-sm text-muted">
            不必登入。連拍按「完成並送出」就會上傳並通知組長；沒訊號會先暫存，連上網再自動送出。送出後仍待巡察確認，不會自動銷案。
          </p>
        ) : (
          <p className="text-sm text-muted">
            看到提醒後直接拍照上傳即可，
            <strong className="text-ink">不必登入</strong>
            。每次回報都會
            <strong className="text-ink">累積新增</strong>
            ，並通知組長，不會蓋掉舊照片。
          </p>
        )}

        {showInspectionSelect ? (
          <label className="block space-y-1 text-sm">
            <span>對應巡檢</span>
            <select
              value={inspectionId}
              onChange={(e) => setInspectionId(e.target.value)}
              className="w-full rounded-lg border border-line bg-paper px-3 py-2"
              required
            >
              {selectable.length === 0 ? (
                <option value="">尚無可回覆巡檢</option>
              ) : (
                selectable.map((i) => (
                  <option key={i.inspection_id} value={i.inspection_id}>
                    {i.date} · {STATUS_LABELS[i.status]}
                  </option>
                ))
              )}
            </select>
          </label>
        ) : null}

        <div className="flex flex-wrap gap-2">
          <button
            type="button"
            disabled={busy}
            onClick={() => setCameraOpen(true)}
            className="btn-block btn-primary px-4 py-3 text-sm"
          >
            連拍
          </button>
          <button
            type="button"
            disabled={busy}
            onClick={() => albumRef.current?.click()}
            className="btn-block px-4 py-3 text-sm"
          >
            相簿（可多選）
          </button>
        </div>
        {cameraOpen ? (
          <BurstCamera
            open
            title="改善連拍"
            remaining={Math.max(0, 10 - photosRef.current.length)}
            doneLabel={compact ? "完成並送出" : "完成"}
            onClose={() => {
              setCameraOpen(false);
              if (compact && photosRef.current.length > 0) {
                void submitReport(photosRef.current);
              }
            }}
            onCapture={async (file) => {
              const compressed = await ensureInspectionPhotoSize(file);
              setPhotoQueue([
                ...photosRef.current,
                {
                  id: `p_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`,
                  file: compressed,
                  preview: URL.createObjectURL(compressed),
                  label: formatBytes(compressed.size),
                },
              ]);
            }}
            onFallback={() => {
              setCameraOpen(false);
              cameraRef.current?.click();
            }}
          />
        ) : null}
        <input
          ref={cameraRef}
          type="file"
          accept="image/*"
          capture="environment"
          className="hidden"
          onChange={(e) => void onPickPhotos(e.target.files)}
        />
        <input
          ref={albumRef}
          type="file"
          accept="image/*"
          multiple
          className="hidden"
          onChange={(e) => void onPickPhotos(e.target.files)}
        />

        {photos.length > 0 ? (
          <div className="grid grid-cols-3 gap-1.5 sm:grid-cols-4">
            {photos.map((p) => (
              <div key={p.id} className="relative">
                {/* eslint-disable-next-line @next/next/no-img-element */}
                <img
                  src={p.preview}
                  alt=""
                  className="aspect-square w-full rounded-md object-cover"
                />
                <button
                  type="button"
                  disabled={busy}
                  onClick={() =>
                    setPhotoQueue(photosRef.current.filter((x) => x.id !== p.id))
                  }
                  className="absolute right-1 top-1 rounded bg-black/60 px-1.5 text-[10px] text-white"
                >
                  ×
                </button>
                <p className="mt-0.5 truncate text-[10px] text-muted">
                  {p.label}
                </p>
              </div>
            ))}
          </div>
        ) : (
          <p className="rounded-lg border border-dashed border-line bg-paper/70 px-3 py-6 text-center text-sm text-muted">
            尚未拍照 — 請按「連拍」或「相簿」
          </p>
        )}

        {compact ? null : (
          <>
            <label className="block space-y-1 text-sm">
              <span>顯示名稱</span>
              <input
                type="text"
                value={authorName}
                onChange={(e) => setAuthorName(e.target.value)}
                placeholder="例如：導師／衛生股長"
                className="w-full rounded-lg border border-line bg-paper px-3 py-2"
              />
            </label>

            <label className="block space-y-1 text-sm">
              <span>簡短說明（可改）</span>
              <input
                type="text"
                value={content}
                onChange={(e) => setContent(e.target.value)}
                placeholder={DEFAULT_FIX_NOTE}
                className="w-full rounded-lg border border-line bg-paper px-3 py-2"
              />
            </label>

            <label className="flex items-center gap-2 text-sm">
              <input
                type="checkbox"
                checked={markFixed}
                onChange={(e) => setMarkFixed(e.target.checked)}
              />
              確認已清掃完成，標為「已銷案」
            </label>
          </>
        )}

        <button
          type="submit"
          disabled={busy || !inspectionId || photos.length === 0}
          className="btn-block btn-primary btn-wide"
        >
          {busy ? "請稍候…" : `送出（${photos.length} 張）`}
        </button>
        {message ? <p className="text-sm text-muted">{message}</p> : null}
      </form>

      {compact
        ? (() => {
            const fixPhotos = comments
              .map((c) => c.reply_photo_url)
              .filter((u): u is string => Boolean(u));
            if (fixPhotos.length === 0) return null;
            return (
              <div className="space-y-2 rounded-xl border border-mint/40 bg-[var(--accent-soft)] p-3">
                <p className="text-sm font-bold text-mint">
                  已回報 {fixPhotos.length} 張 · 點擊放大
                </p>
                <div className="grid grid-cols-3 gap-2">
                  {fixPhotos.map((url, i) => (
                    <button
                      key={`${url}-${i}`}
                      type="button"
                      onClick={() => setViewerUrl(url)}
                      className="overflow-hidden rounded-lg border border-line"
                      aria-label={`放大改善照 ${i + 1}`}
                    >
                      {/* eslint-disable-next-line @next/next/no-img-element */}
                      <img
                        src={url}
                        alt=""
                        className="aspect-square w-full object-cover"
                      />
                    </button>
                  ))}
                </div>
              </div>
            );
          })()
        : null}

      {showCommentList ? (
        <>
          {comments.map((c) => (
            <article
              key={c.comment_id}
              className="rounded-xl border border-dashed border-line bg-paper/60 p-4"
            >
              <div className="mb-2 flex flex-wrap items-baseline justify-between gap-2">
                <p className="font-semibold">{c.author_name}</p>
                <p className="text-xs text-muted">
                  {ROLE_LABELS[c.author_role as keyof typeof ROLE_LABELS] ??
                    c.author_role}{" "}
                  · {new Date(c.created_at).toLocaleString("zh-TW")}
                  {c.marks_fixed ? " · 銷案" : ""}
                </p>
              </div>
              <p className="leading-relaxed">{c.content}</p>
              {c.reply_photo_url ? (
                <button
                  type="button"
                  className="mt-3 block"
                  onClick={() => setViewerUrl(c.reply_photo_url!)}
                  aria-label="放大查看改善照"
                >
                  {/* eslint-disable-next-line @next/next/no-img-element */}
                  <img
                    src={c.reply_photo_url}
                    alt="打掃後佐證"
                    className="max-h-48 rounded-lg object-cover"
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
                  onClick={() => {
                    void (async () => {
                      const ok = window.confirm(
                        "確定刪除此則改善回報（含佐證照）？無法復原。",
                      );
                      if (!ok) return;
                      setDeletingId(c.comment_id);
                      try {
                        if (c.reply_photo_url) {
                          await deleteR2PhotoByUrl(c.reply_photo_url);
                        }
                        if (isFirebaseConfigured()) {
                          await deleteCommentDoc(c.comment_id);
                        }
                        setComments((prev) =>
                          prev.filter((x) => x.comment_id !== c.comment_id),
                        );
                      } catch (err) {
                        alert(
                          err instanceof Error ? err.message : "刪除失敗",
                        );
                      } finally {
                        setDeletingId(null);
                      }
                    })();
                  }}
                  className="mt-2 text-xs font-bold text-coral underline disabled:opacity-60"
                >
                  {deletingId === c.comment_id ? "刪除中…" : "刪除此則回報"}
                </button>
              ) : null}
            </article>
          ))}
          {comments.length === 0 ? (
            <p className="text-sm text-muted">尚無回報。</p>
          ) : null}
        </>
      ) : null}
    </div>
  );
}

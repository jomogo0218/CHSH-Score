"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useEffect, useMemo, useRef, useState } from "react";
import { CLASS_ROSTER, SUMMARY_PRESETS } from "@/lib/constants";
import { BurstCamera } from "@/components/BurstCamera";
import { ConfirmImprovedPanel } from "@/components/ConfirmImprovedPanel";
import { CopyLineButton } from "@/components/CopyLineButton";
import { WaitOverlay } from "@/components/WaitOverlay";
import { invalidateCache } from "@/lib/cache/ttl";
import {
  getFirebaseAuth,
  isFirebaseConfigured,
} from "@/lib/firebase/client";
import { subscribeAuth } from "@/lib/firebase/auth";
import {
  fetchTodayInspection,
  fetchUserProfile,
  publishInspection,
} from "@/lib/firebase/firestore";
import {
  ensureInspectionPhotoSize,
  formatBytes,
} from "@/lib/image/compress";
import { saveLocalInspection } from "@/lib/local/store";
import { usePinnedClass } from "@/lib/class-pin/use-pinned-class";
import { broadcastInspection } from "@/lib/mqtt/broadcast";
import { pushNotify } from "@/lib/notify/staff-push";
import { uploadInspectionPhoto } from "@/lib/r2/upload";
import {
  SCORING_RUBRIC,
  computeInspectionTotal,
} from "@/lib/constants/scoring-rubric";
import {
  countDeficiencies,
  formatDeficiency,
} from "@/lib/scoring/deficiency";
import {
  formatFixDeadlineLabel,
  taiwanDateString,
} from "@/lib/time/taiwan";
import { buildFixLineText } from "@/lib/share/line-text";
import { isNetworkError } from "@/lib/r2/fix-upload";
import {
  OFFLINE_PHOTO_DONE,
  deleteJob,
  enqueueJob,
  flushOfflineQueue,
} from "@/lib/offline/queue";
import type { InspectionDoc, InspectionStatus, UserDoc } from "@/lib/types";
import type { User } from "firebase/auth";

type PhotoEntry = {
  id: string;
  url: string;
  originalBytes: number;
  compressedBytes: number;
  pending?: boolean;
  queueId?: string;
};

type ItemState = {
  itemId: string;
  sectionId: string;
  category: string;
  note: string;
  photos: PhotoEntry[];
};

const MAX_PHOTOS_PER_ITEM = 8;

function todayId(classId: string) {
  return `${taiwanDateString()}_${classId}`;
}

function newPhotoId() {
  return `p_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`;
}

function buildInitialItems(): ItemState[] {
  return SCORING_RUBRIC.flatMap((section) =>
    section.items.map((item) => ({
      itemId: item.id,
      sectionId: section.id,
      category: item.title,
      note: "",
      photos: [],
    })),
  );
}

/** 有照片即記 1 項缺失（每天每項最多 1 次，不另算分數） */
const DEFICIENCY_SCORE = -1;

function itemHasDeficiency(item: ItemState): boolean {
  return item.photos.length > 0;
}

function buildPublishCategories(items: ItemState[]) {
  return items
    .filter((c) => c.photos.length > 0)
    .map((c) => ({
      category: c.category,
      score_deduction: DEFICIENCY_SCORE,
      scored: true,
      note: c.note || "",
      photo_urls: c.photos.map((p) => p.url),
    }));
}

export function InspectForm({ classId }: { classId?: string }) {
  const router = useRouter();
  const { classId: pinnedClassId } = usePinnedClass();
  const selected = CLASS_ROSTER.find((c) => c.class_id === classId);
  const cameraRef = useRef<HTMLInputElement>(null);
  const albumRef = useRef<HTMLInputElement>(null);
  const photoCountRef = useRef<Record<string, number>>({});
  const [activeItemId, setActiveItemId] = useState<string | null>(null);
  const activeItemIdRef = useRef<string | null>(null);
  const [cameraOpen, setCameraOpen] = useState(false);
  const [summary, setSummary] = useState("");
  const [busy, setBusy] = useState(false);
  const [waitMessage, setWaitMessage] = useState("請稍候，系統處理中…");
  const [waitDetail, setWaitDetail] = useState("請勿關閉或重新整理頁面");
  const [waitProgress, setWaitProgress] = useState<number | undefined>(
    undefined,
  );
  const [message, setMessage] = useState<string | null>(null);
  const [user, setUser] = useState<User | null>(null);
  const [profile, setProfile] = useState<UserDoc | null | undefined>(undefined);
  const [profileError, setProfileError] = useState<string | null>(null);
  const [items, setItems] = useState<ItemState[]>(buildInitialItems);
  const [existingToday, setExistingToday] = useState<InspectionDoc | null>(
    null,
  );
  const [lineText, setLineText] = useState<string | null>(null);
  const [authDetailsOpen, setAuthDetailsOpen] = useState(false);

  useEffect(() => {
    if (!classId && pinnedClassId) {
      router.replace(`/inspect/${pinnedClassId}`);
    }
  }, [classId, pinnedClassId, router]);

  useEffect(() => {
    return subscribeAuth((next) => {
      setUser(next);
      setProfile(undefined);
      setProfileError(null);
      if (!next) {
        setProfile(null);
        return;
      }
      void fetchUserProfile(next.uid)
        .then((p) => setProfile(p))
        .catch((err) => {
          setProfile(null);
          setProfileError(
            err instanceof Error ? err.message : "讀取 profile 失敗",
          );
        });
    });
  }, []);

  useEffect(() => {
    if (!classId || !isFirebaseConfigured()) {
      setExistingToday(null);
      return;
    }
    let cancelled = false;
    void fetchTodayInspection(classId)
      .then((doc) => {
        if (!cancelled) setExistingToday(doc);
      })
      .catch(() => {
        if (!cancelled) setExistingToday(null);
      });
    return () => {
      cancelled = true;
    };
  }, [classId, user]);

  useEffect(() => {
    for (const i of items) {
      photoCountRef.current[i.itemId] = i.photos.length;
    }
  }, [items]);

  useEffect(() => {
    activeItemIdRef.current = activeItemId;
  }, [activeItemId]);

  useEffect(() => {
    const onDone = (event: Event) => {
      const detail = (event as CustomEvent<{
        queueId: string;
        photoId: string;
        itemId: string;
        photoUrl: string;
      }>).detail;
      if (!detail?.photoId) return;
      setItems((prev) =>
        prev.map((item) => ({
          ...item,
          photos: item.photos.map((photo) =>
            photo.id === detail.photoId || photo.queueId === detail.queueId
              ? {
                  ...photo,
                  url: detail.photoUrl,
                  pending: false,
                  queueId: undefined,
                }
              : photo,
          ),
        })),
      );
    };
    window.addEventListener(OFFLINE_PHOTO_DONE, onDone);
    return () => window.removeEventListener(OFFLINE_PHOTO_DONE, onDone);
  }, []);

  const isAdmin = profile?.role === "admin";
  const uploadBlockedReason = useMemo(() => {
    if (!isFirebaseConfigured()) return null;
    if (!user) {
      return "請先按右上角「組長」登入，才能上傳巡察照片並發布到雲端。";
    }
    if (profile === undefined) return null;
    if (!isAdmin) {
      return "此帳號沒有 admin 權限。請在 Firestore 建立 users/{你的UID}，欄位 role=admin。";
    }
    return null;
  }, [user, profile, isAdmin]);
  const canUpload = uploadBlockedReason === null;

  const deficientItems = useMemo(
    () => items.filter(itemHasDeficiency),
    [items],
  );
  const deficiencyCount = deficientItems.length;
  const photoCount = items.reduce((sum, i) => sum + i.photos.length, 0);

  const burstSectionItems = useMemo(() => {
    if (!activeItemId) return [];
    const sectionId = items.find((i) => i.itemId === activeItemId)?.sectionId;
    if (!sectionId) return [];
    return items.filter((i) => i.sectionId === sectionId);
  }, [items, activeItemId]);

  function removePhoto(itemId: string, photoId: string) {
    const target = items
      .find((i) => i.itemId === itemId)
      ?.photos.find((p) => p.id === photoId);
    if (target?.queueId) void deleteJob(target.queueId);
    if (target?.url?.startsWith("blob:")) {
      URL.revokeObjectURL(target.url);
    }
    setItems((prev) =>
      prev.map((i) =>
        i.itemId === itemId
          ? { ...i, photos: i.photos.filter((p) => p.id !== photoId) }
          : i,
      ),
    );
  }

  function beginWait(
    message: string,
    detail: string,
    progress?: number,
  ) {
    setWaitMessage(message);
    setWaitDetail(detail);
    setWaitProgress(progress);
    setBusy(true);
  }

  function updateWait(
    message: string,
    detail: string,
    progress?: number,
  ) {
    setWaitMessage(message);
    setWaitDetail(detail);
    setWaitProgress(progress);
  }

  function endWait() {
    setBusy(false);
    setWaitProgress(undefined);
  }

  function clearPhotoInputs() {
    if (cameraRef.current) cameraRef.current.value = "";
    if (albumRef.current) albumRef.current.value = "";
  }

  async function ingestPhoto(file: File, itemId: string, keepOpen: boolean) {
    if (!classId) return;
    const item = items.find((i) => i.itemId === itemId);
    if (!item) return;
    const used = photoCountRef.current[itemId] ?? item.photos.length;
    if (used >= MAX_PHOTOS_PER_ITEM) {
      setMessage(`${item.category} 最多 ${MAX_PHOTOS_PER_ITEM} 張。`);
      return;
    }
    if (uploadBlockedReason) {
      setMessage(uploadBlockedReason);
      return;
    }
    photoCountRef.current[itemId] = used + 1;

    try {
      const originalBytes = file.size;
      const compressed = await ensureInspectionPhotoSize(file);
      try {
        if (typeof navigator !== "undefined" && navigator.onLine === false) {
          throw new Error("offline");
        }
        const uploaded = await uploadInspectionPhoto(compressed, { classId });
        const entry: PhotoEntry = {
          id: newPhotoId(),
          url: uploaded.photoUrl,
          originalBytes,
          compressedBytes: compressed.size,
        };
        setItems((prev) =>
          prev.map((i) => {
            if (i.itemId !== itemId) return i;
            return {
              ...i,
              photos: [...i.photos, entry],
              note: i.note || "",
            };
          }),
        );
        if (!keepOpen) {
          setMessage(`${item.category} 已加 1 張。`);
        }
        return;
      } catch (err) {
        if (!isNetworkError(err) && String(err) !== "Error: offline") {
          const msg = err instanceof Error ? err.message : "上傳失敗";
          if (/登入|憑證|admin|權限/i.test(msg)) {
            throw new Error(`${msg}（請先按右上角「組長」登入）`);
          }
          throw err;
        }
        const photoId = newPhotoId();
        const queueId = `insp_${photoId}`;
        await enqueueJob({
          id: queueId,
          type: "inspect-photo",
          classId,
          itemId,
          photoId,
          name: compressed.name || "photo.jpg",
          mime: compressed.type || "image/jpeg",
          bytes: await compressed.arrayBuffer(),
          originalBytes,
          compressedBytes: compressed.size,
          createdAt: new Date().toISOString(),
          attempts: 0,
        });
        const entry: PhotoEntry = {
          id: photoId,
          url: URL.createObjectURL(compressed),
          originalBytes,
          compressedBytes: compressed.size,
          pending: true,
          queueId,
        };
        setItems((prev) =>
          prev.map((i) => {
            if (i.itemId !== itemId) return i;
            return {
              ...i,
              photos: [...i.photos, entry],
              note: i.note || "",
            };
          }),
        );
        setMessage("目前離線，照片已暫存，連上網後會自動上傳。");
      }
    } catch (err) {
      photoCountRef.current[itemId] = Math.max(
        0,
        (photoCountRef.current[itemId] ?? 1) - 1,
      );
      throw err;
    }
  }

  async function onPickPhotos(fileList: FileList | null) {
    if (!fileList?.length || !activeItemId || !classId) return;
    const item = items.find((i) => i.itemId === activeItemId);
    if (!item) return;

    const room = MAX_PHOTOS_PER_ITEM - item.photos.length;
    if (room <= 0) {
      setMessage(`${item.category} 最多 ${MAX_PHOTOS_PER_ITEM} 張。`);
      setActiveItemId(null);
      clearPhotoInputs();
      return;
    }

    const files = [...fileList].slice(0, room);
    beginWait(
      `上傳照片 1／${files.length}`,
      "壓縮並上傳中，請勿關閉頁面",
      0,
    );
    setMessage(null);
    try {
      for (let i = 0; i < files.length; i++) {
        updateWait(
          `上傳照片 ${i + 1}／${files.length}`,
          "壓縮並上傳中，請勿關閉頁面",
          Math.round((i / files.length) * 100),
        );
        await ingestPhoto(files[i], activeItemId, false);
        updateWait(
          `上傳照片 ${i + 1}／${files.length}`,
          "壓縮並上傳中，請勿關閉頁面",
          Math.round(((i + 1) / files.length) * 100),
        );
      }
      setMessage(
        `${item.category} 已加 ${files.length} 張（共 ${item.photos.length + files.length} 張）。`,
      );
    } catch (err) {
      setMessage(err instanceof Error ? err.message : "上傳失敗");
    } finally {
      endWait();
      setActiveItemId(null);
      clearPhotoInputs();
    }
  }

  async function onBurstCapture(file: File) {
    const itemId = activeItemIdRef.current;
    if (!itemId) return;
    try {
      await ingestPhoto(file, itemId, true);
    } catch (err) {
      setMessage(err instanceof Error ? err.message : "上傳失敗");
    }
  }

  async function onPublish(mode: "append" | "replace" = "append") {
    if (!classId || !selected) {
      setMessage("請先選擇班級");
      return;
    }
    if (photoCount === 0) {
      setMessage("請至少拍一張照片再發布（有照片即記提醒，每項每天最多１次）。");
      return;
    }

    const auth = getFirebaseAuth();
    if (isFirebaseConfigured() && !auth?.currentUser) {
      setMessage(
        "尚未登入組長帳號：現在發布只會留在這支手機，導師看不到。請先到「登入」後再發布。",
      );
      return;
    }
    if (
      isFirebaseConfigured() &&
      auth?.currentUser &&
      profile?.role !== "admin"
    ) {
      setMessage(
        `已登入但不是 admin（目前 role=${profile?.role ?? "（沒有 users 文件）"}）。請在 Firestore 建立 users/${auth.currentUser.uid}，欄位 role=admin。`,
      );
      return;
    }

    let publishMode = mode;
    let existing = existingToday;
    if (isFirebaseConfigured() && auth?.currentUser) {
      try {
        existing = await fetchTodayInspection(classId);
        setExistingToday(existing);
      } catch {
        // ignore
      }
    }

    if (existing) {
      if (publishMode === "replace") {
        const ok = window.confirm(
          `確定要【整筆覆寫】今天「${selected.class_name}」的巡察嗎？\n舊照片與細項會全部刪除，改成這一次的內容。`,
        );
        if (!ok) return;
      } else {
        publishMode = "append";
      }
    } else {
      publishMode = "replace";
    }

    let publishItems = items;
    const pendingPhotos = items.flatMap((i) => i.photos.filter((p) => p.pending));
    if (pendingPhotos.length > 0) {
      beginWait(
        `上傳暫存照片（${pendingPhotos.length} 張）`,
        "離線照片補傳中，請勿關閉頁面",
        8,
      );
      const flushed = await flushOfflineQueue();
      publishItems = items.map((item) => ({
        ...item,
        photos: item.photos.map((photo) =>
          flushed.uploaded[photo.id]
            ? {
                ...photo,
                url: flushed.uploaded[photo.id],
                pending: false,
                queueId: undefined,
              }
            : photo,
        ),
      }));
      setItems(publishItems);
      if (
        publishItems.some((i) => i.photos.some((p) => p.pending)) ||
        (typeof navigator !== "undefined" && !navigator.onLine)
      ) {
        endWait();
        setMessage("還有照片在離線佇列，請連上網後再發布。");
        return;
      }
      updateWait("暫存照片已上傳", "接著寫入班級相簿", 35);
    }

    beginWait(
      publishMode === "append" ? "正在追加照片…" : "正在寫入班級相簿…",
      "發布中，請勿關閉頁面",
      pendingPhotos.length > 0 ? 45 : 15,
    );
    setLineText(null);
    setMessage(
      publishMode === "append"
        ? "正在追加照片…"
        : "正在寫入班級相簿…",
    );
    try {
      const withPhotos = publishItems.filter(itemHasDeficiency);
      const cover = withPhotos[0]?.photos[0]?.url;
      const summaryBlog =
        summary.trim() ||
        (withPhotos.length
          ? withPhotos
              .map((c) => `${c.category}（${c.photos.length} 張）`)
              .join("；")
          : "各區整潔，維持良好。");

      const inspectorId = auth?.currentUser?.uid ?? "local_inspector";
      const payloadCats = buildPublishCategories(publishItems);

      let inspection: InspectionDoc;
      let wroteCloud = false;

      updateWait(
        publishMode === "append" ? "寫入雲端（追加）…" : "寫入雲端…",
        "請勿關閉頁面",
        60,
      );

      if (isFirebaseConfigured() && auth?.currentUser) {
        inspection = await publishInspection({
          classId,
          inspectorId,
          summaryBlog,
          categories: payloadCats,
          coverPhotoUrl: cover,
          mode: publishMode,
        });
        wroteCloud = true;
        setExistingToday(inspection);
      } else {
        const scores = payloadCats.map((c) => c.score_deduction);
        const hasPenalty = scores.length > 0;
        const prevLocal = existing;
        const status: InspectionStatus =
          publishMode === "append" && prevLocal && scores.length === 0
            ? prevLocal.status
            : hasPenalty
              ? "pending_fix"
              : "pass";
        inspection = {
          inspection_id: todayId(classId),
          date: taiwanDateString(),
          class_id: classId,
          inspector_id: inspectorId,
          total_score: computeInspectionTotal(scores),
          deficiency_count:
            publishMode === "append" && prevLocal && scores.length === 0
              ? (prevLocal.deficiency_count ?? 0)
              : countDeficiencies(scores),
          summary_blog:
            publishMode === "append" &&
            prevLocal?.summary_blog &&
            summaryBlog &&
            summaryBlog !== prevLocal.summary_blog
              ? `${prevLocal.summary_blog}；${summaryBlog}`
              : summaryBlog || prevLocal?.summary_blog || "",
          status,
          cover_photo_url: cover || prevLocal?.cover_photo_url,
          created_at: prevLocal?.created_at ?? new Date().toISOString(),
        };
        const stamp = new Date().toTimeString().slice(0, 8);
        const localItems = payloadCats.flatMap((c) => {
          const urls = c.photo_urls ?? [];
          return urls.map((url, i) => ({
            inspection_id: inspection.inspection_id,
            category: c.category,
            score_deduction: i === 0 ? DEFICIENCY_SCORE : 0,
            note:
              urls.length > 1
                ? `${c.note || c.category}（${i + 1}/${urls.length}）`
                : c.note,
            photo_url: url,
            photo_timestamp: stamp,
          }));
        });
        saveLocalInspection(inspection, localItems, publishMode);
        setExistingToday(inspection);
      }

      updateWait("更新看板快取…", "請勿關閉頁面", 78);
      invalidateCache(`class:${classId}`);
      invalidateCache("hall:");
      invalidateCache("board:");

      await broadcastInspection(inspection);

      const newPenalty = payloadCats.length > 0;
      if (
        inspection.status === "pending_fix" &&
        (publishMode !== "append" || newPenalty)
      ) {
        updateWait("發送通知…", "請勿關閉頁面", 90);
        pushNotify({
          type: "inspection",
          classId,
          inspectionId: inspection.inspection_id,
          deficiencyCount: inspection.deficiency_count ?? deficiencyCount,
          summary: inspection.summary_blog,
          date: inspection.date,
          deadlineLabel: formatFixDeadlineLabel(inspection.date),
          photoUrls: publishItems
            .flatMap((c) => c.photos.map((p) => p.url))
            .filter(Boolean)
            .slice(0, 10),
        });
      }

      updateWait("完成", "即將關閉", 100);

      // 追加後清空本次已上傳照片，方便繼續巡下一區
      if (publishMode === "append") {
        setItems((prev) =>
          prev.map((i) => ({
            ...i,
            photos: [],
            note: "",
          })),
        );
      }

      const publishedCount = inspection.deficiency_count ?? deficiencyCount;
      const statusHint =
        inspection.status === "pending_fix"
          ? `狀態待改善（${formatDeficiency(publishedCount)}）。`
          : inspection.status === "fixed"
            ? "狀態已銷案。"
            : "狀態合格（無照片）。";
      setLineText(
        buildFixLineText({
          className: selected.class_name,
          classId,
          deficiencyCount: publishedCount,
          deadlineLabel:
            inspection.status === "pending_fix"
              ? formatFixDeadlineLabel(inspection.date)
              : undefined,
        }),
      );
      setMessage(
        wroteCloud
          ? publishMode === "append"
            ? `已追加到雲端：${selected.class_name} ${formatDeficiency(publishedCount)}（舊照片保留）。${statusHint}`
            : `已覆寫發布：${selected.class_name} ${formatDeficiency(publishedCount)}。${statusHint}`
          : `僅存本機：${selected.class_name}。導師在其他裝置看不到，請先登入再發布。`,
      );
    } catch (err) {
      const code =
        err && typeof err === "object" && "code" in err
          ? String((err as { code?: string }).code)
          : "";
      if (code.includes("permission-denied")) {
        setMessage(
          "沒有寫入權限。請確認 Firestore users/{你的UID} 有 role=admin，且已登入。",
        );
      } else {
        setMessage(err instanceof Error ? err.message : "發布失敗");
      }
    } finally {
      endWait();
    }
  }

  return (
    <div className="space-y-3 sm:space-y-4">
      <WaitOverlay
        open={busy}
        message={waitMessage}
        detail={waitDetail}
        progress={waitProgress}
      />
      <section className="panel p-3 sm:p-4">
        <h1 className="font-[family-name:var(--font-display)] text-xl font-bold text-mint sm:text-2xl">
          巡察拍照
        </h1>
        <p className="mt-1 text-sm text-muted">
          有照片即記提醒，每項每天最多 1 次；導師當日改善並確認後不再重複計次。
        </p>
        <p
          className={`mt-2 rounded-lg px-2.5 py-1.5 text-xs sm:text-sm ${
            user && isAdmin
              ? "bg-leaf/15 text-mint"
              : "bg-coral/10 text-coral"
          }`}
        >
          {!user ? (
            <>
              ⚠️ 請先登入組長，發布才會進全校相簿。{" "}
              <Link href="/login" className="underline">
                前往登入
              </Link>
            </>
          ) : profile === undefined ? (
            <>正在檢查發布權限…</>
          ) : isAdmin ? (
            <>✅ 可發布到雲端（{user.email ?? "組長"}）</>
          ) : (
            <>❌ 已登入但沒有組長權限，無法發布到雲端。</>
          )}
        </p>
        {user && profile !== undefined && !isAdmin ? (
          <details
            className="mt-1 text-[11px] text-muted"
            open={authDetailsOpen}
            onToggle={(e) =>
              setAuthDetailsOpen((e.target as HTMLDetailsElement).open)
            }
          >
            <summary className="cursor-pointer underline">展開技術說明</summary>
            <p className="mt-1">
              UID：<span className="font-mono">{user.uid}</span>
              <br />
              Firestore 需有 <span className="font-mono">users/{user.uid}</span>
              ，欄位 <span className="font-mono">role = admin</span>
              （目前：{profile?.role ?? "找不到文件"}）
              {profileError ? `｜${profileError}` : ""}
            </p>
          </details>
        ) : null}
        {selected ? (
          <div className="mt-2.5 flex flex-wrap items-center justify-between gap-2 rounded-lg bg-leaf/15 px-3 py-2">
            <p className="text-sm font-semibold text-ink">
              {selected.class_name}（{selected.class_id}）
              <span className="ml-2 font-normal text-muted">
                待發布 {deficiencyCount} 項｜照片 {photoCount}
              </span>
            </p>
            <div className="text-right">
              <p className="font-[family-name:var(--font-display)] text-2xl font-bold text-mint">
                {deficiencyCount}
              </p>
              <p className="text-[11px] text-muted">本次提醒項</p>
            </div>
          </div>
        ) : (
          <p className="mt-2 text-sm text-muted">
            請按右上角「選班」選擇班級。
          </p>
        )}
      </section>

      {classId ? (
        <>
          {uploadBlockedReason ? (
            <p className="rounded-lg border border-coral/40 bg-coral/10 px-3 py-2 text-sm text-coral">
              {uploadBlockedReason}{" "}
              {!user ? (
                <Link href="/login" className="font-semibold underline">
                  前往登入
                </Link>
              ) : null}
            </p>
          ) : null}
          <section className="panel p-3 sm:p-4">
            <h2 className="mb-2 text-sm font-semibold text-ink">巡察項目</h2>
            <p className="mb-3 text-[11px] text-muted">
              逐項拍照即可，不需手動扣分；同一項目今天已記過提醒的，再拍只會追加照片。
            </p>

            <div className="space-y-3">
              {SCORING_RUBRIC.map((section) => {
                const sectionShotCount = items.filter(
                  (i) => i.sectionId === section.id && i.photos.length > 0,
                ).length;
                const sortedItems = [...section.items].sort((a, b) => {
                  const aN =
                    items.find((i) => i.itemId === a.id)?.photos.length ?? 0;
                  const bN =
                    items.find((i) => i.itemId === b.id)?.photos.length ?? 0;
                  return (bN > 0 ? 1 : 0) - (aN > 0 ? 1 : 0);
                });
                return (
                <details
                  key={section.id}
                  className="rounded-lg border border-line"
                >
                  <summary className="cursor-pointer px-3 py-2.5 text-sm font-semibold text-ink">
                    {section.title}
                    <span className="ml-2 text-xs font-normal text-muted">
                      已拍 {sectionShotCount}/{section.items.length}
                    </span>
                  </summary>
                  <div className="space-y-2 border-t border-line p-2.5">
                    {section.intro ? (
                      <p className="text-[11px] text-muted">{section.intro}</p>
                    ) : null}
                    {sortedItems.map((rubricItem) => {
                      const state = items.find(
                        (i) => i.itemId === rubricItem.id,
                      )!;
                      const hasPhotos = state.photos.length > 0;
                      return (
                        <div
                          key={rubricItem.id}
                          className={`rounded-lg border p-2.5 ${
                            hasPhotos
                              ? "alert-box bg-coral/5"
                              : "border-line bg-paper/80"
                          }`}
                        >
                          <div className="flex flex-wrap items-start justify-between gap-2">
                            <div>
                              <p className="text-sm font-semibold text-ink">
                                {rubricItem.title}
                              </p>
                              <p className="text-xs text-muted">
                                {hasPhotos
                                  ? `已拍 ${state.photos.length} 張（待發布）`
                                  : "尚未拍照"}
                              </p>
                            </div>
                            <div className="flex gap-1.5">
                              <button
                                type="button"
                                disabled={
                                  busy ||
                                  !canUpload ||
                                  state.photos.length >= MAX_PHOTOS_PER_ITEM
                                }
                                onClick={() => {
                                  setActiveItemId(rubricItem.id);
                                  setCameraOpen(true);
                                }}
                                className="btn-block btn-nav px-2 text-xs"
                              >
                                連拍
                              </button>
                              <button
                                type="button"
                                disabled={
                                  busy ||
                                  !canUpload ||
                                  state.photos.length >= MAX_PHOTOS_PER_ITEM
                                }
                                onClick={() => {
                                  setActiveItemId(rubricItem.id);
                                  albumRef.current?.click();
                                }}
                                className="btn-block btn-nav px-2 text-xs"
                              >
                                相簿
                              </button>
                            </div>
                          </div>

                          {rubricItem.note ? (
                            <p className="mt-1.5 text-[11px] leading-relaxed text-muted">
                              ※ {rubricItem.note}
                            </p>
                          ) : null}

                          {state.photos.length > 0 ? (
                            <div className="mt-2 grid grid-cols-3 gap-1.5 sm:grid-cols-4">
                              {state.photos.map((p) => (
                                <div key={p.id} className="relative">
                                  {/* eslint-disable-next-line @next/next/no-img-element */}
                                  <img
                                    src={p.url}
                                    alt=""
                                    className="aspect-square w-full rounded-md object-cover"
                                  />
                                  <button
                                    type="button"
                                    disabled={busy}
                                    onClick={() =>
                                      removePhoto(rubricItem.id, p.id)
                                    }
                                    className="absolute right-1 top-1 rounded bg-black/60 px-1.5 text-[10px] text-white"
                                    aria-label="移除照片"
                                  >
                                    ×
                                  </button>
                                  <p className="mt-0.5 truncate text-[10px] text-muted">
                                    {p.pending
                                      ? "離線暫存"
                                      : `${formatBytes(p.originalBytes)}→${formatBytes(p.compressedBytes)}`}
                                  </p>
                                </div>
                              ))}
                            </div>
                          ) : null}
                        </div>
                      );
                    })}
                  </div>
                </details>
              );
              })}
            </div>

            {cameraOpen && activeItemId ? (
              <BurstCamera
                open
                title={
                  items.find((i) => i.itemId === activeItemId)?.category ??
                  "連拍"
                }
                remaining={
                  MAX_PHOTOS_PER_ITEM -
                  (photoCountRef.current[activeItemId] ??
                    items.find((i) => i.itemId === activeItemId)?.photos
                      .length ??
                    0)
                }
                items={burstSectionItems.map((i) => ({
                  id: i.itemId,
                  label: i.category,
                  remaining:
                    MAX_PHOTOS_PER_ITEM -
                    (photoCountRef.current[i.itemId] ?? i.photos.length),
                }))}
                activeItemId={activeItemId}
                onItemChange={(id) => setActiveItemId(id)}
                onClose={() => {
                  setCameraOpen(false);
                  setActiveItemId(null);
                }}
                onCapture={(file) => void onBurstCapture(file)}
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
              onChange={(e) => onPickPhotos(e.target.files)}
            />
          </section>

          <section className="panel p-3 sm:p-4">
            <h2 className="mb-2 text-sm font-semibold text-ink">環境說明（選填）</h2>
            <p className="mb-1.5 text-[11px] text-muted">
              可點罐頭文字或自行輸入；不填則自動帶入拍照項目摘要。
            </p>
            <div className="mb-2 flex flex-wrap gap-1.5">
              {SUMMARY_PRESETS.map((preset) => {
                const active = summary === preset;
                return (
                  <button
                    key={preset}
                    type="button"
                    disabled={busy}
                    onClick={() => setSummary(preset)}
                    className={`max-w-full rounded-md border px-2 py-1 text-left text-[11px] leading-snug transition sm:text-xs ${
                      active
                        ? "border-mint bg-mint text-white"
                        : "border-line bg-paper text-ink hover:border-mint hover:bg-leaf/15"
                    }`}
                  >
                    {preset}
                  </button>
                );
              })}
            </div>
            <textarea
              value={summary}
              onChange={(e) => setSummary(e.target.value)}
              rows={2}
              placeholder="可自動帶入各項拍照摘要，也可自行撰寫…"
              className="w-full rounded-lg border border-line bg-paper px-3 py-2 text-sm outline-none ring-mint focus:ring-2"
            />
            {summary ? (
              <button
                type="button"
                className="mt-1.5 text-[11px] text-muted underline"
                onClick={() => setSummary("")}
              >
                清除說明
              </button>
            ) : null}
            <div className="mt-3 flex flex-wrap gap-2">
              <button
                type="button"
                disabled={busy}
                onClick={() => void onPublish(existingToday ? "append" : "replace")}
                className="btn-block btn-primary px-4 py-2 text-sm"
              >
                {busy
                  ? "請稍候…"
                  : existingToday
                    ? `追加發布（保留舊照片）`
                    : `發布（${formatDeficiency(deficiencyCount)}）`}
              </button>
              {existingToday ? (
                <button
                  type="button"
                  disabled={busy}
                  onClick={() => void onPublish("replace")}
                  className="btn-block btn-coral px-4 py-2 text-sm"
                >
                  整筆覆寫
                </button>
              ) : null}
              <Link
                href={`/classes/${classId}`}
                className="btn-block px-4 py-2 text-sm"
              >
                查看班級相簿
              </Link>
            </div>
            {existingToday ? (
              <p className="mt-2 text-[11px] text-muted">
                今天已有紀錄（
                {formatDeficiency(existingToday.deficiency_count ?? 0)}
                ）。預設「追加」不會刪舊照片；只有按「整筆覆寫」才會清空重寫。
              </p>
            ) : null}
            {message ? (
              <p
                className={`mt-2 text-sm ${
                  message.includes("失敗") ||
                  message.includes("沒有") ||
                  message.includes("尚未") ||
                  message.includes("離線佇列")
                    ? "text-coral"
                    : "text-mint"
                }`}
              >
                {message}
              </p>
            ) : null}
            {lineText ? <CopyLineButton text={lineText} /> : null}
          </section>

          {selected ? (
            <details className="panel">
              <summary className="cursor-pointer list-none p-3 text-sm font-semibold text-ink sm:p-4 [&::-webkit-details-marker]:hidden">
                審查改善結果
                <span className="ml-2 text-xs font-normal text-muted">
                  有導師回報時點開
                </span>
              </summary>
              <div className="border-t border-line px-3 pb-3 pt-2 sm:px-4">
                <ConfirmImprovedPanel
                  embedded
                  classId={classId}
                  classLabel={selected.class_name}
                />
              </div>
            </details>
          ) : null}
        </>
      ) : null}
    </div>
  );
}

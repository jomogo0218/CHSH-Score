"use client";

import { useEffect, useMemo, useState } from "react";
import { CLASS_ROSTER } from "@/lib/constants";
import { usePinnedClass } from "@/lib/class-pin/use-pinned-class";
import { displayClassName, resolveClassId } from "@/lib/classes/resolve-id";
import { sameClass } from "@/lib/class-pin/storage";
import { getFirebaseAuth, isFirebaseConfigured } from "@/lib/firebase/client";
import { subscribeAuth } from "@/lib/firebase/auth";
import {
  createSupplyRequest,
  fetchUserProfile,
  updateSupplyRequestStatus,
} from "@/lib/firebase/firestore";
import {
  getLocalSupplyRequests,
  saveLocalSupplyRequest,
  updateLocalSupplyStatus,
} from "@/lib/local/store";
import { subscribeSupplyHub } from "@/lib/live/supply-hub";
import { emitSupplyUpdate, onSupplyUpdate } from "@/lib/live/supply-events";
import { rememberClassFromReport } from "@/lib/class-pin/remember";
import {
  enableStaffNotify,
  notifyTeacherSupplyReady,
  readStaffNotifyEnabled,
  setStaffNotifyEnabled,
} from "@/lib/notify/staff-alert";
import {
  SUPPLY_ITEMS,
  SUPPLY_STATUS_LABELS,
  SWEEP_TOOL_ITEM,
} from "@/lib/supply/catalog";
import type { SupplyRequestDoc, SupplyStatus } from "@/lib/types";
import { PageHero } from "@/components/PageHero";
import { WaitOverlay } from "@/components/WaitOverlay";

function mergeRows(remote: SupplyRequestDoc[], local: SupplyRequestDoc[]) {
  const map = new Map<string, SupplyRequestDoc>();
  for (const row of [...local, ...remote]) map.set(row.request_id, row);
  return [...map.values()].sort((a, b) => b.created_at.localeCompare(a.created_at));
}

export function SupplyClient() {
  const { classId: pinnedClassId } = usePinnedClass();
  const pinned = CLASS_ROSTER.find((c) => c.class_id === pinnedClassId);
  const [quantities, setQuantities] = useState<Record<string, number>>(() => ({
    [SUPPLY_ITEMS[0].id]: 1,
  }));
  const [note, setNote] = useState("");
  const [sweepNote, setSweepNote] = useState("");
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState<string | null>(null);
  const [isAdmin, setIsAdmin] = useState(false);
  const [staffNotify, setStaffNotify] = useState(false);
  const [rows, setRows] = useState<SupplyRequestDoc[]>(() => getLocalSupplyRequests());

  useEffect(() => {
    setStaffNotify(readStaffNotifyEnabled());
    return subscribeAuth((user) => {
      if (!user) {
        setIsAdmin(false);
        return;
      }
      void fetchUserProfile(user.uid)
        .then((profile) => setIsAdmin(profile?.role === "admin"))
        .catch(() => setIsAdmin(false));
    });
  }, []);

  useEffect(() => {
    const unsub = isFirebaseConfigured()
      ? subscribeSupplyHub((remote) => {
          setRows(mergeRows(remote, getLocalSupplyRequests()));
        })
      : undefined;
    const stop = onSupplyUpdate((row) => {
      setRows((prev) => mergeRows([row], prev));
    });
    return () => {
      unsub?.();
      stop();
    };
  }, []);

  const mine = useMemo(
    () => rows.filter((row) => sameClass(row.class_id, pinnedClassId)),
    [rows, pinnedClassId],
  );
  const pending = rows.filter((row) => row.status === "pending");

  function setItemQty(id: string, raw: number) {
    const n = Math.max(0, Math.min(10, Math.floor(raw) || 0));
    setQuantities((prev) => {
      const next = { ...prev };
      if (n <= 0) delete next[id];
      else next[id] = n;
      return next;
    });
  }

  function toggleItem(id: string) {
    setQuantities((prev) => {
      const next = { ...prev };
      if (next[id]) delete next[id];
      else next[id] = 1;
      return next;
    });
  }

  async function onSubmit() {
    const resolved = pinnedClassId ? resolveClassId(pinnedClassId) ?? pinnedClassId : null;
    if (!resolved || !CLASS_ROSTER.some((c) => c.class_id === resolved)) {
      setMessage("請先按上方「選班」記住本班。");
      return;
    }
    const selected = SUPPLY_ITEMS.filter((item) => (quantities[item.id] ?? 0) > 0);
    const broomMsg = sweepNote.trim().slice(0, 200);
    if (selected.length === 0 && !broomMsg) {
      setMessage("請至少選擇一項用品，或填寫掃具申請留言。");
      return;
    }
    const name =
      pinned?.homeroom_teacher?.trim() ||
      CLASS_ROSTER.find((c) => c.class_id === resolved)?.homeroom_teacher?.trim() ||
      "導師";
    setBusy(true);
    setMessage("正在送出申請…");

    async function saveOne(input: {
      itemId: string;
      itemLabel: string;
      quantity: number;
      noteText: string;
    }) {
      let row: SupplyRequestDoc;
      if (isFirebaseConfigured()) {
        row = await createSupplyRequest({
          classId: resolved!,
          itemId: input.itemId,
          itemLabel: input.itemLabel,
          quantity: input.quantity,
          note: input.noteText,
          applicantName: name,
        });
      } else {
        row = {
          request_id: `local_${Date.now()}_${input.itemId}`,
          class_id: resolved!,
          item_id: input.itemId,
          item_label: input.itemLabel,
          quantity: input.quantity,
          note: input.noteText.trim(),
          applicant_name: name,
          status: "pending",
          created_at: new Date().toISOString(),
        };
        saveLocalSupplyRequest(row);
      }
      emitSupplyUpdate(row);
      rememberClassFromReport({ classId: resolved! });
      let notified = true;
      try {
        const res = await fetch("/api/notify-staff", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            classId: resolved,
            itemId: input.itemId,
            itemLabel: input.itemLabel,
            quantity: input.quantity,
            applicantName: name,
            note: input.noteText,
          }),
        });
        if (!res.ok) notified = false;
      } catch {
        notified = false;
      }
      return { row, notified };
    }

    try {
      const saved: SupplyRequestDoc[] = [];
      let notifyFail = 0;
      for (const item of selected) {
        const { row, notified } = await saveOne({
          itemId: item.id,
          itemLabel: item.label,
          quantity: quantities[item.id] ?? 1,
          noteText: note,
        });
        saved.push(row);
        if (!notified) notifyFail += 1;
      }
      if (broomMsg) {
        const { row, notified } = await saveOne({
          itemId: SWEEP_TOOL_ITEM.id,
          itemLabel: SWEEP_TOOL_ITEM.label,
          quantity: 1,
          noteText: broomMsg,
        });
        saved.push(row);
        if (!notified) notifyFail += 1;
      }
      setRows((prev) => mergeRows(saved, prev));
      setMessage(
        notifyFail
          ? `已送出 ${saved.length} 筆申請（通知組長失敗 ${notifyFail} 筆，申請仍已保存）。請至學務處領取。`
          : `已送出 ${saved.length} 筆申請。組長處理後請至學務處領取。`,
      );
      setNote("");
      setSweepNote("");
      setQuantities({ [SUPPLY_ITEMS[0].id]: 1 });
    } catch (err) {
      setMessage(err instanceof Error ? err.message : "送出失敗");
    } finally {
      setBusy(false);
    }
  }

  async function onStatus(row: SupplyRequestDoc, status: SupplyStatus) {
    setBusy(true);
    try {
      if (isFirebaseConfigured()) {
        await updateSupplyRequestStatus(row.request_id, status);
      } else {
        updateLocalSupplyStatus(row.request_id, status);
      }
      const next = { ...row, status, updated_at: new Date().toISOString() };
      emitSupplyUpdate(next);
      setRows((prev) => mergeRows([next], prev));
      if (status === "ready") notifyTeacherSupplyReady(next);
    } catch (err) {
      setMessage(err instanceof Error ? err.message : "更新失敗");
    } finally {
      setBusy(false);
    }
  }

  async function toggleStaffNotify() {
    if (staffNotify) {
      setStaffNotifyEnabled(false);
      setStaffNotify(false);
      return;
    }
    const ok = await enableStaffNotify();
    setStaffNotify(ok);
  }

  async function testInspectReminder() {
    setBusy(true);
    setMessage("正在送巡察提醒…");
    try {
      const headers: HeadersInit = { "Content-Type": "application/json" };
      const user = getFirebaseAuth()?.currentUser;
      if (user) {
        headers.Authorization = `Bearer ${await user.getIdToken()}`;
      }
      const res = await fetch("/api/notify-staff", {
        method: "POST",
        headers,
        body: JSON.stringify({ type: "inspect_reminder" }),
      });
      const data = (await res.json()) as {
        ok?: boolean;
        error?: string;
        telegram?: { ok?: boolean; skipped?: boolean; error?: string };
      };
      if (!res.ok) {
        setMessage(data.error || "提醒失敗，請先登入組長");
        return;
      }
      if (data.telegram?.error) {
        setMessage(data.telegram.error);
        return;
      }
      setMessage("已送巡察提醒。");
    } catch (err) {
      setMessage(err instanceof Error ? err.message : "提醒失敗");
    } finally {
      setBusy(false);
    }
  }

  async function testDigest() {
    setBusy(true);
    setMessage("正在送早報…");
    try {
      const headers: HeadersInit = { "Content-Type": "application/json" };
      const user = getFirebaseAuth()?.currentUser;
      if (user) {
        headers.Authorization = `Bearer ${await user.getIdToken()}`;
      }
      const res = await fetch("/api/notify-staff", {
        method: "POST",
        headers,
        body: JSON.stringify({ type: "digest" }),
      });
      const data = (await res.json()) as {
        ok?: boolean;
        error?: string;
        telegram?: { ok?: boolean; skipped?: boolean; error?: string };
      };
      if (!res.ok) {
        setMessage(data.error || "早報失敗，請先登入組長");
        return;
      }
      if (data.telegram?.error) {
        setMessage(data.telegram.error);
        return;
      }
      setMessage("已送每日早報。");
    } catch (err) {
      setMessage(err instanceof Error ? err.message : "早報失敗");
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="space-y-3 sm:space-y-4">
      <WaitOverlay
        open={busy}
        message="請稍候，系統處理中…"
        detail="申請送出或狀態更新中，請勿關閉頁面"
      />
      <PageHero src="/themes/atelier/supply.jpg" label="學務處領用" />
      <header className="animate-rise space-y-1">
        <h1 className="font-[family-name:var(--font-display)] text-xl font-bold text-mint sm:text-2xl">
          學務處領用申請
        </h1>
        <p className="text-sm text-muted">
          刷洗廁所清潔劑、小垃圾桶塑膠袋、洗手台肥皂：
          <strong className="text-coral">先申請，才到學務處領取</strong>
          。不必登入。
        </p>
      </header>

      <section className="panel space-y-3 p-3 sm:p-4">
        <h2 className="font-[family-name:var(--font-display)] text-lg font-bold text-mint">
          申請用品
        </h2>
        <div className="rounded-lg bg-paper/80 px-3 py-2 text-sm ring-1 ring-line">
          {pinned ? (
            <p>
              申請班級：
              <span className="font-semibold text-ink">{pinned.class_name}</span>
              {pinned.homeroom_teacher?.trim() ? (
                <span className="text-ink">
                  {" "}
                  · 導師 {pinned.homeroom_teacher.trim()}
                </span>
              ) : null}
              <span className="ml-1 text-xs text-muted">（上方「選班」可換班）</span>
            </p>
          ) : (
            <p className="text-muted">請先按上方「選班」記住本班。</p>
          )}
        </div>
        <div className="space-y-2">
          <p className="text-sm">用品（可複選，右側選數量）</p>
          {SUPPLY_ITEMS.map((item) => {
            const checked = (quantities[item.id] ?? 0) > 0;
            return (
              <div
                key={item.id}
                className="flex items-center gap-2 rounded-lg border border-line bg-paper/80 px-2.5 py-2"
              >
                <label className="flex min-w-0 flex-1 items-start gap-2 text-sm">
                  <input
                    type="checkbox"
                    checked={checked}
                    onChange={() => toggleItem(item.id)}
                    className="mt-1"
                  />
                  <span className="min-w-0">
                    <span className="font-semibold text-ink">{item.label}</span>
                    <span className="ml-1 text-xs text-muted">{item.hint}</span>
                  </span>
                </label>
                <label className="flex shrink-0 items-center gap-1 text-xs text-muted">
                  <span>數量</span>
                  <select
                    disabled={!checked}
                    value={checked ? String(quantities[item.id] ?? 1) : "0"}
                    onChange={(e) => setItemQty(item.id, Number(e.target.value))}
                    className="min-w-[3.5rem] rounded-lg border border-line bg-paper px-2 py-1.5 text-sm font-semibold text-ink disabled:opacity-40"
                    aria-label={`${item.label}數量`}
                  >
                    {!checked ? <option value="0">—</option> : null}
                    {Array.from({ length: 10 }, (_, i) => i + 1).map((n) => (
                      <option key={n} value={n}>
                        {n}
                      </option>
                    ))}
                  </select>
                </label>
              </div>
            );
          })}
        </div>
        <label className="block space-y-1 text-sm">
          <span>備註（選填）</span>
          <input
            value={note}
            onChange={(e) => setNote(e.target.value)}
            placeholder="例如：廁所垃圾袋用完"
            className="w-full rounded-lg border border-line bg-paper px-3 py-2"
          />
        </label>
        <label className="block space-y-1 text-sm">
          <span>掃具申請留言（選填）</span>
          <textarea
            value={sweepNote}
            onChange={(e) => setSweepNote(e.target.value)}
            rows={2}
            maxLength={200}
            placeholder="例如：掃把斷裂需更換、畚箕遺失…"
            className="w-full rounded-lg border border-line bg-paper px-3 py-2"
          />
          <span className="text-xs text-muted">
            填寫後會另外送出一筆「掃具」申請給學務處
          </span>
        </label>
        <button
          type="button"
          disabled={busy || !pinned}
          onClick={() => void onSubmit()}
          className="btn-block btn-primary btn-wide disabled:cursor-not-allowed disabled:opacity-50"
        >
          {busy ? "請稍候…" : "送出申請"}
        </button>
        {message ? <p className="text-sm text-muted">{message}</p> : null}
      </section>

      {isAdmin ? (
        <section className="panel space-y-3 p-3 sm:p-4">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <h2 className="font-[family-name:var(--font-display)] text-lg font-bold text-mint">
              組長收件箱
              {pending.length ? `（${pending.length}）` : ""}
            </h2>
            <button
              type="button"
              onClick={() => void toggleStaffNotify()}
              className={`btn-block px-3 py-2 text-sm ${staffNotify ? "btn-primary" : ""}`}
            >
              {staffNotify ? "領用通知已開" : "開啟領用通知"}
            </button>
            <button
              type="button"
              disabled={busy}
              onClick={() => void testDigest()}
              className="btn-block px-3 py-2 text-sm"
            >
              測試早報
            </button>
            <button
              type="button"
              disabled={busy}
              onClick={() => void testInspectReminder()}
              className="btn-block px-3 py-2 text-sm"
            >
              測試巡察提醒
            </button>
          </div>
          {rows.length === 0 ? (
            <p className="text-sm text-muted">尚無申請。</p>
          ) : (
            <ul className="space-y-2">
              {rows.map((row) => (
                <li
                  key={row.request_id}
                  className={`rounded-lg border bg-paper/80 px-3 py-2.5 ${
                    row.status === "pending" ? "alert-box" : "border-line"
                  }`}
                >
                  <div className="flex flex-wrap items-baseline justify-between gap-2">
                    <p className="font-semibold text-ink">
                      {displayClassName(row.class_id)} · {row.item_label} ×
                      {row.quantity}
                    </p>
                    <span className="text-xs text-muted">
                      {SUPPLY_STATUS_LABELS[row.status]}
                    </span>
                  </div>
                  <p className="text-xs text-muted">
                    {row.applicant_name}
                    {row.note ? ` · ${row.note}` : ""} ·{" "}
                    {row.created_at.slice(0, 16).replace("T", " ")}
                  </p>
                  {row.status === "pending" || row.status === "ready" ? (
                    <div className="mt-2 flex flex-wrap gap-2">
                      {row.status === "pending" ? (
                        <>
                          <button
                            type="button"
                            disabled={busy}
                            onClick={() => void onStatus(row, "ready")}
                            className="btn-block btn-primary px-3 py-1.5 text-xs"
                          >
                            可領取
                          </button>
                          <button
                            type="button"
                            disabled={busy}
                            onClick={() => void onStatus(row, "rejected")}
                            className="btn-block btn-coral px-3 py-1.5 text-xs"
                          >
                            未通過
                          </button>
                        </>
                      ) : (
                        <button
                          type="button"
                          disabled={busy}
                          onClick={() => void onStatus(row, "done")}
                          className="btn-block btn-primary px-3 py-1.5 text-xs"
                        >
                          已領取
                        </button>
                      )}
                    </div>
                  ) : null}
                </li>
              ))}
            </ul>
          )}
        </section>
      ) : (
        <section className="panel space-y-2 p-3 sm:p-4">
          <h2 className="font-[family-name:var(--font-display)] text-lg font-bold text-mint">
            本班申請紀錄
          </h2>
          {mine.length === 0 ? (
            <p className="text-sm text-muted">本班尚無申請。</p>
          ) : (
            <ul className="space-y-2">
              {mine.map((row) => (
                <li
                  key={row.request_id}
                  className={`rounded-lg border px-3 py-2 ${
                    row.status === "ready" ? "alert-box" : "border-line"
                  }`}
                >
                  <p className="text-sm font-semibold text-ink">
                    {row.item_label} ×{row.quantity} · {SUPPLY_STATUS_LABELS[row.status]}
                  </p>
                  <p className="text-xs text-muted">
                    {row.created_at.slice(0, 16).replace("T", " ")}
                    {row.status === "ready" ? " · 請至學務處領取" : ""}
                  </p>
                </li>
              ))}
            </ul>
          )}
        </section>
      )}

    </div>
  );
}

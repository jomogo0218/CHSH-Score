"use client";

import {
  useEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
  type TouchEvent,
} from "react";
import {
  AlertTriangle,
  Calendar,
  CheckCircle2,
  ChevronLeft,
  ChevronRight,
  Loader2,
  Scale,
  Star,
  Utensils,
  X,
} from "lucide-react";
import { BurstCamera } from "@/components/BurstCamera";
import { WaitOverlay } from "@/components/WaitOverlay";
import { CLASS_ROSTER } from "@/lib/constants";
import { usePinnedClass } from "@/lib/class-pin/use-pinned-class";
import {
  createLunchReport,
  subscribeLunchMenus,
} from "@/lib/firebase/firestore";
import { isFirebaseConfigured } from "@/lib/firebase/client";
import { ensureInspectionPhotoSize } from "@/lib/image/compress";
import { rememberClassFromReport } from "@/lib/class-pin/remember";
import {
  findTodayDateIndex,
  formatRocDisplay,
  getMenuRangeStatus,
  isSameRocDay,
  isNoServiceDate,
  isTodayWeekend,
  listMenuDates,
  menuRangeHint,
  menusForDate,
  mergeLunchMenus,
  parseRocDate,
  todayRocParts,
  weekdayFromRoc,
  weekdayLabel,
} from "@/lib/lunch/menus";
import { pushNotify } from "@/lib/notify/staff-push";
import { uploadFixPhoto } from "@/lib/r2/fix-upload";
import type { LunchMenuDoc, LunchReportKind } from "@/lib/types";

type Reaction = LunchReportKind;

const REPORT_KINDS: ReadonlyArray<{
  id: Reaction;
  label: string;
  hint: string;
  icon: typeof Star;
  tone: string;
  toneActive: string;
}> = [
  {
    id: "feedback",
    label: "口味",
    hint: "挑菜評價",
    icon: Star,
    tone: "bg-amber-50 text-amber-900 ring-amber-200",
    toneActive: "bg-amber-500 text-white ring-amber-500",
  },
  {
    id: "portion",
    label: "份量",
    hint: "夠不夠吃",
    icon: Scale,
    tone: "bg-orange-50 text-orange-900 ring-orange-200",
    toneActive: "bg-orange-500 text-white ring-orange-500",
  },
  {
    id: "safety",
    label: "食安",
    hint: "異物／不適",
    icon: AlertTriangle,
    tone: "bg-rose-50 text-rose-900 ring-rose-200",
    toneActive: "bg-rose-600 text-white ring-rose-600",
  },
];

async function notifyLunch(row: {
  report_id?: string;
  kind: LunchReportKind;
  class_id: string;
  class_name: string;
  dish?: string;
  dishes?: string[];
  comment?: string;
  leftover?: string;
  portion?: string;
  rating?: number;
  photo_urls?: string[];
  menu_date?: string;
}): Promise<boolean> {
  const dishLine =
    row.dish?.trim() ||
    (row.dishes && row.dishes.length > 0 ? row.dishes.join("、") : "");
  const summaryParts = [
    dishLine ? `菜色：${dishLine}` : null,
    row.rating != null ? `${row.rating} 星` : null,
    row.portion
      ? row.portion === "too_little"
        ? "份量不足"
        : row.portion === "too_much"
          ? "份量過多"
          : "份量剛好"
      : null,
    row.leftover && row.leftover !== "none" ? `剩食 ${row.leftover}` : null,
    row.comment,
  ].filter(Boolean);
  return pushNotify({
    type: "lunch",
    classId: row.class_id,
    className: row.class_name,
    kind: row.kind,
    dish: row.dish || "",
    dishes: row.dishes || [],
    menuDate: row.menu_date || "",
    reportId: row.report_id || "",
    note: summaryParts.join(" · ").slice(0, 280) || "導師午餐回報",
    photoUrls: row.photo_urls || [],
  });
}

/** 表單班級：優先 classId，否則用名冊班名對應；對不到則拒絕 */
function resolveLunchClass(
  classIdRaw: string,
  classNameRaw: string,
): { classId: string; className: string } | null {
  const cid = classIdRaw.trim();
  const name = classNameRaw.trim();
  if (cid) {
    const byId = CLASS_ROSTER.find((c) => c.class_id === cid);
    if (byId) return { classId: byId.class_id, className: byId.class_name };
  }
  if (name) {
    const byName = CLASS_ROSTER.find((c) => c.class_name === name);
    if (byName) return { classId: byName.class_id, className: byName.class_name };
  }
  return null;
}

export function LunchBoard() {
  const { classId: pinnedId } = usePinnedClass();
  const pinned = CLASS_ROSTER.find((c) => c.class_id === pinnedId) ?? null;
  const classId = pinned?.class_id ?? "";
  const className = pinned?.class_name ?? "";

  const initial = useMemo(() => mergeLunchMenus([]), []);
  const [menus, setMenus] = useState<LunchMenuDoc[]>(initial);
  const dates = useMemo(() => listMenuDates(menus), [menus]);
  const [dayIndex, setDayIndex] = useState(() =>
    findTodayDateIndex(listMenuDates(initial)),
  );
  const [weekOpen, setWeekOpen] = useState(false);
  /** 六日預設顯示「沒有供餐」；按昨天／明天／一周後才瀏覽菜單 */
  const [browseMenus, setBrowseMenus] = useState(false);
  const [reportOpen, setReportOpen] = useState(false);
  const [reaction, setReaction] = useState<Reaction | null>(null);
  const [selectedDish, setSelectedDish] = useState<string | null>(null);
  const [syncing, setSyncing] = useState(false);
  const touchStartX = useRef(0);
  const viewingDateRef = useRef<string | null>(null);

  const viewingDate = dates[dayIndex] ?? null;
  const { lunch, dinner } = useMemo(
    () => menusForDate(menus, viewingDate),
    [menus, viewingDate],
  );
  const dayDishes = useMemo(() => {
    const list = [
      ...(lunch?.dishes ?? []),
      ...(dinner?.dishes ?? []),
    ];
    return [...new Set(list.map((d) => d.trim()).filter(Boolean))];
  }, [lunch, dinner]);

  useEffect(() => {
    viewingDateRef.current = viewingDate;
  }, [viewingDate]);

  useEffect(() => {
    if (!isFirebaseConfigured()) return;
    setSyncing(true);
    try {
      return subscribeLunchMenus((live) => {
        const merged = mergeLunchMenus(live);
        setMenus(merged);
        const nextDates = listMenuDates(merged);
        const keep = viewingDateRef.current;
        const keepIdx = keep ? nextDates.indexOf(keep) : -1;
        setDayIndex(
          keepIdx >= 0 ? keepIdx : findTodayDateIndex(nextDates),
        );
        setSyncing(false);
      });
    } catch {
      setSyncing(false);
      return;
    }
  }, []);

  const todayParts = todayRocParts();
  const isToday = viewingDate
    ? (() => {
        const p = parseRocDate(viewingDate);
        return p ? isSameRocDay(p, todayParts) : false;
      })()
    : false;
  const hasTodayMenu = dates.some((raw) => {
    const p = parseRocDate(raw);
    if (!p || !isSameRocDay(p, todayParts)) return false;
    const day = menusForDate(menus, raw);
    return (
      (day.lunch?.dishes.length ?? 0) > 0 ||
      (day.dinner?.dishes.length ?? 0) > 0
    );
  });
  const hasAnyMeal =
    (lunch && lunch.dishes.length > 0) || (dinner && dinner.dishes.length > 0);
  /** 六／日無菜色＝無供餐（含一周點進來瀏覽） */
  const weekendNoService =
    !weekOpen &&
    (isNoServiceDate(menus, viewingDate) ||
      (!browseMenus && isTodayWeekend() && !hasAnyMeal));
  const viewingWeekday = viewingDate
    ? weekdayFromRoc(viewingDate)
    : weekdayLabel();
  const canPrev = dayIndex > 0;
  const canNext = dayIndex < dates.length - 1;

  function goPrev() {
    setBrowseMenus(true);
    if (canPrev) {
      setDayIndex((i) => i - 1);
      setSelectedDish(null);
    }
  }
  function goNext() {
    setBrowseMenus(true);
    if (canNext) {
      setDayIndex((i) => i + 1);
      setSelectedDish(null);
    }
  }

  function onPickDish(dish: string) {
    setSelectedDish(dish);
    setReaction("portion");
    setReportOpen(true);
  }

  function openReport(kind?: Reaction) {
    setReaction(kind ?? null);
    setReportOpen(true);
  }

  function closeReport() {
    setReportOpen(false);
    setReaction(null);
    setSelectedDish(null);
  }

  function onTouchStart(e: TouchEvent) {
    if (weekOpen || reportOpen) return;
    touchStartX.current = e.changedTouches[0]?.clientX ?? 0;
  }
  function onTouchEnd(e: TouchEvent) {
    if (weekOpen || reportOpen) return;
    const end = e.changedTouches[0]?.clientX ?? 0;
    const delta = end - touchStartX.current;
    if (Math.abs(delta) < 48) return;
    if (delta > 0) goPrev();
    else goNext();
  }

  const activeKind = REPORT_KINDS.find((k) => k.id === reaction) ?? null;
  const rangeStatus = useMemo(() => getMenuRangeStatus(dates), [dates]);
  const rangeHint = useMemo(() => menuRangeHint(rangeStatus), [rangeStatus]);
  const outsideMenuRange =
    rangeStatus.kind === "before" ||
    rangeStatus.kind === "after" ||
    rangeStatus.kind === "gap";
  const showingPreview =
    !weekendNoService &&
    !hasTodayMenu &&
    Boolean(viewingDate) &&
    (!isToday || outsideMenuRange);
  const dateLine = weekOpen
    ? "點選日期查看 · 六日顯示無供餐"
    : weekendNoService
      ? `星期${viewingWeekday || weekdayLabel()} ${viewingDate || formatRocDisplay(todayParts)} · 六日不供餐`
      : outsideMenuRange && viewingDate
        ? `瀏覽 ${viewingDate}（非今日菜單）`
        : showingPreview
          ? `預覽 ${viewingDate}（今日尚無核定菜單）`
          : viewingDate
            ? `星期${viewingWeekday} ${viewingDate}`
            : `星期${weekdayLabel()} ${formatRocDisplay(todayParts)}`;

  return (
    <div className="-mx-2 space-y-1.5 pb-[5.5rem] sm:mx-auto sm:max-w-3xl sm:space-y-2 sm:pb-8">
      <header className="px-1 text-center">
        <h1 className="font-[family-name:var(--font-display)] text-lg font-bold tracking-tight text-ink sm:text-xl">
          {weekOpen
            ? "一周菜單"
            : weekendNoService
              ? isToday
                ? "今日沒有供餐"
                : "沒有供餐"
              : outsideMenuRange
                ? "菜單瀏覽"
                : isToday
                  ? "今日菜單"
                  : showingPreview
                    ? "最近菜單"
                    : "菜單佈告"}
        </h1>
        <p className="mt-0.5 text-[11px] text-muted">
          {dateLine}
          {syncing ? " · 同步中…" : ""}
        </p>
      </header>

      {rangeHint && !weekOpen && !weekendNoService ? (
        <p
          role="status"
          className="rounded-lg border border-amber-500/35 bg-amber-500/10 px-2 py-1 text-[10px] leading-snug text-ink"
        >
          {rangeHint}
        </p>
      ) : null}

      <div className="grid grid-cols-3 gap-1">
        <button
          type="button"
          onClick={goPrev}
          disabled={!canPrev || weekOpen}
          className="btn-block inline-flex min-h-9 w-full items-center justify-center gap-0.5 text-sm disabled:opacity-40"
        >
          <ChevronLeft size={16} /> 昨天
        </button>
        <button
          type="button"
          onClick={() => {
            setBrowseMenus(true);
            setWeekOpen((open) => {
              if (open) {
                if (isTodayWeekend() && !hasTodayMenu) {
                  setBrowseMenus(false);
                } else {
                  setDayIndex(findTodayDateIndex(dates));
                }
                setSelectedDish(null);
                return false;
              }
              return true;
            });
          }}
          className={`btn-block inline-flex min-h-9 w-full items-center justify-center gap-1 text-sm ${
            weekOpen ? "btn-primary" : ""
          }`}
        >
          <Calendar size={16} /> 一周
        </button>
        <button
          type="button"
          onClick={goNext}
          disabled={!canNext || weekOpen}
          className="btn-block inline-flex min-h-9 w-full items-center justify-center gap-0.5 text-sm disabled:opacity-40"
        >
          明天 <ChevronRight size={16} />
        </button>
      </div>

      {weekOpen ? (
        <div className="panel space-y-1.5 p-2.5">
          {dates.map((date, idx) => {
            const day = menusForDate(menus, date);
            const noService = isNoServiceDate(menus, date);
            const preview = noService
              ? []
              : [
                  ...(day.lunch?.dishes.slice(0, 2) ?? []),
                  ...(day.dinner?.dishes.slice(0, 2) ?? []),
                ];
            return (
              <button
                key={date}
                type="button"
                onClick={() => {
                  setBrowseMenus(true);
                  setDayIndex(idx);
                  setWeekOpen(false);
                  setSelectedDish(null);
                }}
                className={`flex w-full items-start justify-between gap-2 rounded-xl px-3 py-2 text-left ring-1 transition ${
                  viewingDate === date
                    ? "bg-[var(--accent-soft)] ring-mint"
                    : "bg-paper ring-line"
                }`}
              >
                <div className="min-w-0">
                  <div className="text-sm font-bold text-ink">
                    {date} · 星期{weekdayFromRoc(date)}
                  </div>
                  <div className="mt-0.5 truncate text-xs text-muted">
                    {noService
                      ? "無供餐"
                      : [
                          day.lunch ? "午餐" : "",
                          day.lunch && day.dinner ? "／" : "",
                          day.dinner ? "晚餐" : "",
                          preview.length
                            ? ` · ${preview.join(" · ")}${
                                (day.lunch?.dishes.length ?? 0) +
                                  (day.dinner?.dishes.length ?? 0) >
                                preview.length
                                  ? " …"
                                  : ""
                              }`
                            : "",
                        ].join("")}
                  </div>
                </div>
              </button>
            );
          })}
        </div>
      ) : (
        <article
          className="overflow-hidden rounded-xl border border-line bg-panel sm:rounded-2xl"
          onTouchStart={onTouchStart}
          onTouchEnd={onTouchEnd}
        >
          <div className="p-1.5 sm:p-2.5">
            {weekendNoService ? (
              <div className="space-y-3 py-8 text-center">
                <p className="font-[family-name:var(--font-display)] text-2xl font-bold text-ink">
                  沒有供餐
                </p>
                <p className="text-sm text-muted">
                  六日不供中餐／晚餐。可按昨天／明天或一周選平日。
                </p>
                <button
                  type="button"
                  onClick={() => {
                    setBrowseMenus(true);
                    setWeekOpen(true);
                  }}
                  className="btn-block btn-primary mx-auto px-4 py-2.5"
                >
                  查看一周菜單
                </button>
              </div>
            ) : !hasAnyMeal ? (
              <p className="py-10 text-center text-sm text-muted">
                尚無菜單，請稍後再看或請組長更新。
              </p>
            ) : (
              <div className="grid grid-cols-2 gap-1.5 sm:gap-2">
                <MealSection
                  title="午餐"
                  dishes={lunch?.dishes ?? []}
                  methods={lunch?.methods}
                  emptyText="尚無午餐"
                  selectedDish={selectedDish}
                  reportOpen={reportOpen}
                  onPickDish={onPickDish}
                />
                <MealSection
                  title="晚餐"
                  dishes={dinner?.dishes ?? []}
                  methods={dinner?.methods}
                  emptyText="尚無晚餐"
                  selectedDish={selectedDish}
                  reportOpen={reportOpen}
                  onPickDish={onPickDish}
                />
              </div>
            )}
          </div>
          {!weekendNoService && hasAnyMeal ? (
            <p className="border-t border-line/70 px-2 py-0.5 text-center text-[10px] text-muted">
              點菜名可回報 · 左右滑切日期
              {dates.length > 0 ? ` · ${dayIndex + 1}/${dates.length}` : ""}
            </p>
          ) : null}
        </article>
      )}

      {!weekOpen && !weekendNoService && (
        <div className="fixed inset-x-0 bottom-0 z-30 border-t border-line/70 bg-paper/95 px-1.5 py-1.5 backdrop-blur-md sm:static sm:border-0 sm:bg-transparent sm:p-0 sm:backdrop-blur-none">
          <div className="mx-auto overflow-hidden rounded-xl border border-line bg-panel shadow-sm sm:max-w-3xl sm:rounded-2xl">
            <div className="flex items-center justify-between gap-2 border-b border-line/70 px-2.5 py-1">
              <p className="min-w-0 text-sm font-bold text-ink">午餐即時回報</p>
              <Utensils size={16} className="shrink-0 text-muted" />
            </div>
            <div className="grid grid-cols-3 gap-1 p-1">
              {REPORT_KINDS.map((kind) => {
                const Icon = kind.icon;
                return (
                  <button
                    key={kind.id}
                    type="button"
                    onClick={() => openReport(kind.id)}
                    className={`flex min-h-[3.25rem] w-full flex-col items-center justify-center gap-0.5 rounded-xl px-1 py-1 text-center ring-1 transition active:scale-[0.97] ${kind.tone}`}
                  >
                    <Icon size={14} strokeWidth={2.5} className="shrink-0 opacity-80" />
                    <span className="block w-full text-[clamp(1.05rem,4.8vw,1.4rem)] font-extrabold leading-none tracking-wide">
                      {kind.label}
                    </span>
                    <span className="block text-[9px] font-semibold leading-tight opacity-70">
                      {kind.hint}
                    </span>
                  </button>
                );
              })}
            </div>
          </div>
        </div>
      )}

      {reportOpen && (
        <div className="fixed inset-0 z-50 flex items-end justify-center sm:items-center">
          <button
            type="button"
            className="absolute inset-0 bg-black/45"
            aria-label="關閉回報"
            onClick={closeReport}
          />
          <div
            role="dialog"
            aria-modal="true"
            className="relative z-10 flex max-h-[92dvh] w-full max-w-lg flex-col overflow-hidden rounded-t-[1.75rem] bg-paper shadow-2xl sm:mx-4 sm:rounded-3xl"
          >
            <div className="mx-auto mt-2 h-1 w-10 rounded-full bg-line sm:hidden" />
            <div className="flex items-start justify-between gap-3 px-4 pb-2 pt-3">
              <div className="min-w-0">
                <p className="text-base font-bold text-ink">
                  {activeKind ? `回報｜${activeKind.label}` : "要回報什麼？"}
                </p>
                <p className="mt-0.5 text-xs text-muted">
                  {activeKind
                    ? activeKind.hint
                    : "請選一項；有指定菜色會一併帶入"}
                </p>
              </div>
              <button
                type="button"
                onClick={closeReport}
                className="inline-flex h-9 w-9 shrink-0 items-center justify-center rounded-full bg-panel text-ink ring-1 ring-line"
                aria-label="關閉"
              >
                <X size={18} />
              </button>
            </div>

            {selectedDish ? (
              <div className="mx-4 mb-2 flex items-center gap-2 rounded-xl bg-[var(--accent-soft)] px-3 py-2 ring-1 ring-line">
                <div className="min-w-0 flex-1">
                  <p className="text-[10px] font-bold text-muted">針對菜色</p>
                  <p className="truncate text-sm font-bold text-ink">
                    {selectedDish}
                  </p>
                </div>
                <button
                  type="button"
                  onClick={() => setSelectedDish(null)}
                  className="shrink-0 rounded-lg bg-paper px-2 py-1 text-[11px] font-bold text-ink ring-1 ring-line"
                >
                  清除
                </button>
              </div>
            ) : null}

            {!reaction ? (
              <div className="grid grid-cols-3 gap-2 px-4 pb-5 pt-1">
                {REPORT_KINDS.map((kind) => {
                  const Icon = kind.icon;
                  return (
                    <button
                      key={kind.id}
                      type="button"
                      onClick={() => setReaction(kind.id)}
                      className={`flex min-h-[6.75rem] flex-col items-center justify-center gap-1 rounded-2xl px-1.5 py-3 text-center ring-1 transition active:scale-[0.98] ${kind.tone}`}
                    >
                      <Icon size={18} strokeWidth={2.4} className="opacity-80" />
                      <span className="block w-full text-[clamp(1.5rem,7vw,2rem)] font-extrabold leading-none tracking-wide">
                        {kind.label}
                      </span>
                      <span className="block text-[11px] font-semibold leading-tight opacity-70">
                        {kind.hint}
                      </span>
                    </button>
                  );
                })}
              </div>
            ) : (
              <div className="min-h-0 flex-1 overflow-y-auto border-t border-line/70 px-4 py-3">
                  {reaction === "feedback" && (
                    <FeedbackForm
                      key={`fb-${selectedDish || "all"}-${viewingDate || ""}`}
                      className={className}
                      classId={classId}
                      dishHint={selectedDish}
                      dishes={dayDishes}
                      menuDate={viewingDate ?? undefined}
                      onDone={closeReport}
                    />
                  )}
                  {reaction === "portion" && (
                    <PortionForm
                      key={`pt-${selectedDish || "all"}`}
                      className={className}
                      classId={classId}
                      dishHint={selectedDish}
                      menuDate={viewingDate ?? undefined}
                      onDone={closeReport}
                    />
                  )}
                  {reaction === "safety" && (
                    <SafetyForm
                      key={`sf-${selectedDish || "all"}`}
                      className={className}
                      classId={classId}
                      dishHint={selectedDish}
                      menuDate={viewingDate ?? undefined}
                      onDone={closeReport}
                    />
                  )}
              </div>
            )}
          </div>
        </div>
      )}
    </div>
  );
}

function MealSection({
  title,
  dishes,
  methods,
  emptyText,
  selectedDish,
  reportOpen,
  onPickDish,
}: {
  title: string;
  dishes: string[];
  methods?: string[];
  emptyText?: string;
  selectedDish: string | null;
  reportOpen: boolean;
  onPickDish: (dish: string) => void;
}) {
  return (
    <section className="flex min-w-0 flex-col gap-1">
      <h2 className="px-0.5 text-center font-[family-name:var(--font-display)] text-base font-bold text-mint sm:text-lg">
        {title}
        <span className="ml-1 text-[11px] font-semibold text-muted">
          {dishes.length} 道
        </span>
      </h2>
      {dishes.length === 0 ? (
        <p className="rounded-lg border border-dashed border-line px-1.5 py-4 text-center text-xs text-muted">
          {emptyText || "尚無菜單"}
        </p>
      ) : (
        <ul className="flex flex-1 flex-col gap-1">
          {dishes.map((dish, idx) => {
            const active = selectedDish === dish && reportOpen;
            const isMain = idx === 0;
            const method = (methods?.[idx] ?? "").trim();
            return (
              <li key={`${title}-${dish}-${idx}`} className="flex min-h-0 flex-1">
                <button
                  type="button"
                  onClick={() => onPickDish(dish)}
                  className={`flex min-h-[3.1rem] w-full flex-col items-center justify-center rounded-xl border px-2 py-1.5 text-center transition active:scale-[0.98] sm:min-h-[3.6rem] ${
                    active
                      ? "border-mint bg-[var(--accent-soft)] ring-1 ring-mint/40"
                      : "border-line bg-paper"
                  }`}
                >
                  <span className="block text-[10px] font-bold tabular-nums leading-none text-muted">
                    {String(idx + 1).padStart(2, "0")}
                    {isMain ? " · 主菜" : ""}
                    {method ? ` · ${method}` : ""}
                  </span>
                  <span className="mt-0.5 block w-full break-words font-[family-name:var(--font-display)] text-[clamp(1.05rem,4.6vw,1.35rem)] font-extrabold leading-tight text-ink">
                    {dish}
                  </span>
                </button>
              </li>
            );
          })}
        </ul>
      )}
    </section>
  );
}

function SuccessBlock({
  title,
  children,
  onAgain,
  onClose,
}: {
  title: string;
  children: ReactNode;
  onAgain: () => void;
  onClose?: () => void;
}) {
  return (
    <div className="rounded-2xl bg-[var(--accent-soft)] px-4 py-8 text-center ring-1 ring-line">
      <CheckCircle2 className="mx-auto mb-3 text-mint" size={40} />
      <h3 className="text-lg font-bold text-ink">{title}</h3>
      <div className="mt-1 text-sm text-muted">{children}</div>
      <div className="mt-5 flex flex-wrap justify-center gap-2">
        <button type="button" onClick={onAgain} className="btn-block btn-primary px-5 py-2.5">
          再回報一筆
        </button>
        {onClose ? (
          <button type="button" onClick={onClose} className="btn-block px-5 py-2.5">
            完成並關閉
          </button>
        ) : null}
      </div>
    </div>
  );
}

function FieldLabel({ children }: { children: ReactNode }) {
  return (
    <label className="mb-1.5 block text-xs font-bold tracking-wide text-muted">
      {children}
    </label>
  );
}

function fieldClass(locked?: boolean) {
  return `w-full rounded-xl border border-line px-3 py-2.5 text-sm font-bold text-ink outline-none focus:border-mint ${
    locked ? "bg-panel text-ink" : "bg-paper"
  }`;
}

function ClassField({
  className,
  classId,
}: {
  className: string;
  classId: string;
}) {
  if (classId && className) {
    return (
      <div>
        <FieldLabel>班級</FieldLabel>
        <input
          name="class"
          required
          readOnly
          defaultValue={className}
          className={fieldClass(true)}
        />
        <input type="hidden" name="classId" value={classId} />
      </div>
    );
  }
  return (
    <p className="rounded-lg bg-paper px-3 py-2.5 text-sm text-muted ring-1 ring-line">
      請先按右上角「選班」記住本班，再送出回報。
    </p>
  );
}

function FeedbackForm({
  className,
  classId,
  dishHint,
  dishes,
  menuDate,
  onDone,
}: {
  className: string;
  classId: string;
  dishHint?: string | null;
  dishes: string[];
  menuDate?: string;
  onDone?: () => void;
}) {
  const [loading, setLoading] = useState(false);
  const [done, setDone] = useState(false);
  const [notifyOk, setNotifyOk] = useState(true);
  const [rating, setRating] = useState(4);
  const [cameraOpen, setCameraOpen] = useState(false);
  const [photos, setPhotos] = useState<
    { id: string; file: File; preview: string }[]
  >([]);
  const albumRef = useRef<HTMLInputElement>(null);
  const dishOptions = useMemo(() => {
    const fromMenu = dishes.map((d) => d.trim()).filter(Boolean);
    const hint = dishHint?.trim();
    const base = fromMenu.length > 0 ? fromMenu : ["飯", "主菜", "配菜", "湯"];
    const withHint =
      hint && !base.includes(hint) ? [hint, ...base] : base;
    return [...withHint, "整餐"].filter((v, i, arr) => arr.indexOf(v) === i);
  }, [dishes, dishHint]);
  const [pickedDish, setPickedDish] = useState<string>(() => {
    if (dishHint?.trim()) return dishHint.trim();
    return dishOptions[0] ?? "整餐";
  });

  useEffect(() => {
    return () => {
      photos.forEach((p) => URL.revokeObjectURL(p.preview));
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  async function addFiles(files: FileList | File[]) {
    const list = Array.from(files).slice(0, 4 - photos.length);
    for (const raw of list) {
      const file = await ensureInspectionPhotoSize(raw);
      setPhotos((prev) => [
        ...prev,
        {
          id: `${Date.now()}_${Math.random()}`,
          file,
          preview: URL.createObjectURL(file),
        },
      ]);
    }
  }

  async function handleSubmit(e: React.FormEvent<HTMLFormElement>) {
    e.preventDefault();
    if (!pickedDish) {
      alert("請先選擇要評價的菜色");
      return;
    }
    setLoading(true);
    const formData = new FormData(e.currentTarget);
    const resolved = resolveLunchClass(
      String(formData.get("classId") || classId),
      String(formData.get("class") || className),
    );
    if (!resolved) {
      alert("請先選擇正確班級");
      setLoading(false);
      return;
    }
    const dishForSave = pickedDish === "整餐" ? null : pickedDish;
    try {
      const photoUrls: string[] = [];
      for (const photo of photos) {
        const url = await uploadFixPhoto(photo.file, resolved.classId);
        photoUrls.push(url);
      }
      const row = await createLunchReport({
        kind: "feedback",
        classId: resolved.classId,
        className: resolved.className,
        dish: dishForSave,
        dishes: dishForSave ? [dishForSave] : [],
        rating,
        comment: String(formData.get("comment") || ""),
        photoUrls,
        menuDate,
      });
      rememberClassFromReport({
        classId: resolved.classId,
        className: resolved.className,
      });
      setNotifyOk(await notifyLunch(row));
      setDone(true);
    } catch {
      alert("提交失敗，請稍後再試（若持續失敗請確認網路或請組長檢查權限）");
    } finally {
      setLoading(false);
    }
  }

  if (done) {
    return (
      <SuccessBlock title="評價已送出" onAgain={() => setDone(false)} onClose={onDone}>
        {pickedDish === "整餐"
          ? "已存檔至午餐回報。"
          : `已存檔「${pickedDish}」口味評價。`}
        {photos.length > 0 ? `（含 ${photos.length} 張照片）` : ""}
        {notifyOk
          ? " 體衛組已收到通知，開會可於「回報」頁查閱。"
          : " 推播可能未送達，請至「回報」確認紀錄。"}
      </SuccessBlock>
    );
  }

  return (
    <form className="space-y-4" onSubmit={handleSubmit}>
      <WaitOverlay
        open={loading}
        message="請稍候，系統處理中…"
        detail="口味評價送出中，請勿關閉頁面"
      />
      <ClassField className={className} classId={classId} />
      <div>
        <FieldLabel>針對哪一道？</FieldLabel>
        <p className="mb-2 text-xs text-muted">點選當日菜單菜色後再評星</p>
        <div className="flex flex-wrap gap-2">
          {dishOptions.map((name) => (
            <button
              key={name}
              type="button"
              onClick={() => setPickedDish(name)}
              className={`rounded-xl px-3 py-2 text-sm font-bold ring-1 transition ${
                pickedDish === name
                  ? "bg-amber-500 text-white ring-amber-500"
                  : "bg-paper text-ink ring-line"
              }`}
            >
              {name}
            </button>
          ))}
        </div>
      </div>
      <div>
        <FieldLabel>
          {pickedDish === "整餐"
            ? `整餐口味（${rating} 星）`
            : `「${pickedDish}」好不好吃（${rating} 星）`}
        </FieldLabel>
        <div className="flex flex-wrap gap-2">
          {[1, 2, 3, 4, 5].map((n) => (
            <button
              key={n}
              type="button"
              onClick={() => setRating(n)}
              className={`inline-flex items-center gap-1 rounded-xl px-3 py-2 text-sm font-bold ring-1 ${
                rating >= n
                  ? "bg-amber-50 text-amber-700 ring-amber-200"
                  : "bg-paper text-muted ring-line"
              }`}
            >
              <Star size={14} fill={rating >= n ? "currentColor" : "none"} />
              {n}
            </button>
          ))}
        </div>
      </div>
      <div>
        <FieldLabel>留言（選填）</FieldLabel>
        <textarea
          name="comment"
          rows={2}
          className={fieldClass()}
          placeholder="太鹹、偏油、溫度…"
        />
      </div>
      <div>
        <FieldLabel>照片（選填，最多 4 張）</FieldLabel>
        <p className="mb-2 text-xs text-muted">菜色外觀／份量可拍照給體衛組參考</p>
        <div className="flex flex-wrap gap-2">
          <button
            type="button"
            onClick={() => setCameraOpen(true)}
            disabled={photos.length >= 4}
            className="btn-block px-3 py-2 text-sm disabled:opacity-40"
          >
            拍照
          </button>
          <button
            type="button"
            onClick={() => albumRef.current?.click()}
            disabled={photos.length >= 4}
            className="btn-block px-3 py-2 text-sm disabled:opacity-40"
          >
            相簿
          </button>
          <input
            ref={albumRef}
            type="file"
            accept="image/*"
            multiple
            className="hidden"
            onChange={(e) => {
              if (e.target.files?.length) void addFiles(e.target.files);
              e.target.value = "";
            }}
          />
        </div>
        {photos.length > 0 ? (
          <div className="mt-2 flex flex-wrap gap-2">
            {photos.map((p) => (
              <button
                key={p.id}
                type="button"
                className="relative h-16 w-16 overflow-hidden rounded-lg ring-1 ring-line"
                onClick={() => {
                  URL.revokeObjectURL(p.preview);
                  setPhotos((prev) => prev.filter((x) => x.id !== p.id));
                }}
                title="點擊移除"
              >
                {/* eslint-disable-next-line @next/next/no-img-element */}
                <img src={p.preview} alt="" className="h-full w-full object-cover" />
              </button>
            ))}
          </div>
        ) : null}
      </div>
      <button type="submit" disabled={loading} className="btn-block btn-primary w-full py-3 disabled:opacity-50">
        {loading ? <Loader2 className="mx-auto animate-spin" size={18} /> : "送出口味評價"}
      </button>
      <BurstCamera
        open={cameraOpen}
        title="口味佐證"
        remaining={4 - photos.length}
        onClose={() => setCameraOpen(false)}
        onCapture={async (file) => {
          await addFiles([file]);
        }}
        onFallback={() => {
          setCameraOpen(false);
          albumRef.current?.click();
        }}
      />
    </form>
  );
}

function PortionForm({
  className,
  classId,
  dishHint,
  menuDate,
  onDone,
}: {
  className: string;
  classId: string;
  dishHint?: string | null;
  menuDate?: string;
  onDone?: () => void;
}) {
  const [loading, setLoading] = useState(false);
  const [done, setDone] = useState(false);
  const [notifyOk, setNotifyOk] = useState(true);
  const [portion, setPortion] = useState<"too_little" | "ok" | "too_much">(
    "too_little",
  );
  const [targets, setTargets] = useState<string[]>(() =>
    dishHint ? [dishHint] : ["飯", "主菜"],
  );

  const targetOptions = dishHint
    ? [dishHint, "飯", "主菜", "配菜", "湯"].filter(
        (v, i, arr) => arr.indexOf(v) === i,
      )
    : ["飯", "主菜", "配菜", "湯"];

  async function handleSubmit(e: React.FormEvent<HTMLFormElement>) {
    e.preventDefault();
    if (targets.length === 0) {
      alert("請至少勾選一項");
      return;
    }
    setLoading(true);
    const formData = new FormData(e.currentTarget);
    const resolved = resolveLunchClass(
      String(formData.get("classId") || classId),
      String(formData.get("class") || className),
    );
    if (!resolved) {
      alert("請先選擇正確班級");
      setLoading(false);
      return;
    }
    const comment = String(formData.get("comment") || "");
    try {
      const row = await createLunchReport({
        kind: "portion",
        classId: resolved.classId,
        className: resolved.className,
        dish: dishHint,
        dishes: targets,
        portion,
        comment,
        menuDate,
      });
      rememberClassFromReport({
        classId: resolved.classId,
        className: resolved.className,
      });
      setNotifyOk(await notifyLunch(row));
      setDone(true);
    } catch {
      alert("提交失敗，請稍後再試");
    } finally {
      setLoading(false);
    }
  }

  if (done) {
    return (
      <SuccessBlock title="份量回報已送出" onAgain={() => setDone(false)} onClose={onDone}>
        {portion === "too_little"
          ? "已存檔：本班飯菜量不足。"
          : "已存檔，體衛組會參考調整。"}
        {notifyOk
          ? " 已通知體衛組，開會可於「回報」頁查閱。"
          : " 推播可能未送達，請至「回報」確認紀錄。"}
      </SuccessBlock>
    );
  }

  return (
    <form className="space-y-4" onSubmit={handleSubmit}>
      <WaitOverlay
        open={loading}
        message="請稍候，系統處理中…"
        detail="份量回報送出中，請勿關閉頁面"
      />
      <ClassField className={className} classId={classId} />
      <div>
        <FieldLabel>飯菜量如何？</FieldLabel>
        <div className="grid grid-cols-3 gap-2">
          {(
            [
              { id: "too_little" as const, label: "不足" },
              { id: "ok" as const, label: "剛好" },
              { id: "too_much" as const, label: "過多" },
            ] as const
          ).map((opt) => (
            <button
              key={opt.id}
              type="button"
              onClick={() => setPortion(opt.id)}
              className={`rounded-xl px-2 py-3 text-center text-sm font-bold ring-1 ${
                portion === opt.id
                  ? "bg-orange-50 text-orange-900 ring-orange-300"
                  : "bg-paper text-muted ring-line"
              }`}
            >
              {opt.label}
            </button>
          ))}
        </div>
      </div>
      <div>
        <FieldLabel>哪些不足／過多？（可複選）</FieldLabel>
        <div className="flex flex-wrap gap-2">
          {targetOptions.map((name) => (
            <button
              key={name}
              type="button"
              onClick={() =>
                setTargets((prev) =>
                  prev.includes(name)
                    ? prev.filter((x) => x !== name)
                    : [...prev, name],
                )
              }
              className={`rounded-xl px-3 py-2 text-sm font-bold ring-1 ${
                targets.includes(name)
                  ? "bg-ink text-paper ring-ink"
                  : "bg-paper text-muted ring-line"
              }`}
            >
              {name}
            </button>
          ))}
        </div>
      </div>
      <div>
        <FieldLabel>補充說明（選填）</FieldLabel>
        <textarea name="comment" rows={2} className={fieldClass()} />
      </div>
      <button type="submit" disabled={loading} className="btn-block btn-primary w-full py-3 disabled:opacity-50">
        {loading ? <Loader2 className="mx-auto animate-spin" size={18} /> : "送出份量回報"}
      </button>
    </form>
  );
}

function SafetyForm({
  className,
  classId,
  dishHint,
  menuDate,
  onDone,
}: {
  className: string;
  classId: string;
  dishHint?: string | null;
  menuDate?: string;
  onDone?: () => void;
}) {
  const [loading, setLoading] = useState(false);
  const [done, setDone] = useState(false);
  const [notifyOk, setNotifyOk] = useState(true);
  const [cameraOpen, setCameraOpen] = useState(false);
  const [photos, setPhotos] = useState<{ id: string; file: File; preview: string }[]>(
    [],
  );
  const albumRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    return () => {
      photos.forEach((p) => URL.revokeObjectURL(p.preview));
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  async function addFiles(files: FileList | File[]) {
    const list = Array.from(files).slice(0, 4 - photos.length);
    for (const raw of list) {
      const file = await ensureInspectionPhotoSize(raw);
      setPhotos((prev) => [
        ...prev,
        { id: `${Date.now()}_${Math.random()}`, file, preview: URL.createObjectURL(file) },
      ]);
    }
  }

  async function handleSubmit(e: React.FormEvent<HTMLFormElement>) {
    e.preventDefault();
    setLoading(true);
    const formData = new FormData(e.currentTarget);
    const resolved = resolveLunchClass(
      String(formData.get("classId") || classId),
      String(formData.get("class") || className),
    );
    if (!resolved) {
      alert("請先選擇正確班級");
      setLoading(false);
      return;
    }
    const issueType = String(formData.get("type") || "其他");
    const description = String(formData.get("description") || "");
    try {
      const photoUrls: string[] = [];
      for (const photo of photos) {
        const url = await uploadFixPhoto(photo.file, resolved.classId);
        photoUrls.push(url);
      }
      const row = await createLunchReport({
        kind: "safety",
        classId: resolved.classId,
        className: resolved.className,
        dish: dishHint,
        comment: `${issueType}：${description}`.slice(0, 400),
        photoUrls,
        menuDate,
      });
      rememberClassFromReport({
        classId: resolved.classId,
        className: resolved.className,
      });
      setNotifyOk(await notifyLunch(row));
      setDone(true);
    } catch (err) {
      alert(err instanceof Error ? err.message : "提交失敗，請稍後再試");
    } finally {
      setLoading(false);
    }
  }

  if (done) {
    return (
      <SuccessBlock title="食安通報已送出" onAgain={() => setDone(false)} onClose={onDone}>
        已存檔至午餐回報。
        {notifyOk
          ? " 體衛組已收到通知；必要時請同步校護／學務。"
          : " 推播可能未送達，請至「回報」確認紀錄。"}
      </SuccessBlock>
    );
  }

  return (
    <form className="space-y-4" onSubmit={handleSubmit}>
      <WaitOverlay
        open={loading}
        message="請稍候，系統處理中…"
        detail="食安通報送出中，請勿關閉頁面"
      />
      <ClassField className={className} classId={classId} />
      <div>
        <FieldLabel>異常類型</FieldLabel>
        <select name="type" className={fieldClass()} defaultValue="異物">
          <option value="異物">異物</option>
          <option value="異味">異味／變質</option>
          <option value="身體不適">身體不適</option>
          <option value="其他">其他</option>
        </select>
      </div>
      <div>
        <FieldLabel>說明</FieldLabel>
        <textarea name="description" required rows={3} className={fieldClass()} placeholder="請簡述狀況…" />
      </div>
      <div>
        <FieldLabel>佐證照片（選填，最多 4 張）</FieldLabel>
        <div className="flex flex-wrap gap-2">
          <button
            type="button"
            onClick={() => setCameraOpen(true)}
            className="btn-block px-3 py-2 text-sm"
          >
            連拍
          </button>
          <button
            type="button"
            onClick={() => albumRef.current?.click()}
            className="btn-block px-3 py-2 text-sm"
          >
            相簿
          </button>
          <input
            ref={albumRef}
            type="file"
            accept="image/*"
            multiple
            className="hidden"
            onChange={(e) => {
              if (e.target.files?.length) void addFiles(e.target.files);
              e.target.value = "";
            }}
          />
        </div>
        {photos.length > 0 ? (
          <div className="mt-2 flex flex-wrap gap-2">
            {photos.map((p) => (
              <button
                key={p.id}
                type="button"
                className="relative h-16 w-16 overflow-hidden rounded-lg ring-1 ring-line"
                onClick={() => {
                  URL.revokeObjectURL(p.preview);
                  setPhotos((prev) => prev.filter((x) => x.id !== p.id));
                }}
                title="點擊移除"
              >
                {/* eslint-disable-next-line @next/next/no-img-element */}
                <img src={p.preview} alt="" className="h-full w-full object-cover" />
              </button>
            ))}
          </div>
        ) : null}
      </div>
      <button type="submit" disabled={loading} className="btn-block btn-primary w-full py-3 disabled:opacity-50">
        {loading ? <Loader2 className="mx-auto animate-spin" size={18} /> : "送出食安通報"}
      </button>
      <BurstCamera
        open={cameraOpen}
        title="食安佐證"
        remaining={4 - photos.length}
        onClose={() => setCameraOpen(false)}
        onCapture={async (file) => {
          await addFiles([file]);
        }}
        onFallback={() => {
          setCameraOpen(false);
          albumRef.current?.click();
        }}
      />
    </form>
  );
}

import officialMenusJson from "@/data/menus_115_09_10.json";
import { taiwanDateString } from "@/lib/time/taiwan";
import type { LunchMealType, LunchMenuDoc } from "@/lib/types";

type DemoMenu = {
  date: string;
  type?: string;
  dishes: string[];
  methods?: string[];
  nutrition?: LunchMenuDoc["nutrition"];
};

function toLunchDocs(rows: DemoMenu[], prefix: string): LunchMenuDoc[] {
  return rows.map((m, i) => {
    const type = (m.type === "Dinner" ? "Dinner" : "Lunch") as LunchMealType;
    const date = normalizeRocDate(m.date);
    const methods = (m.methods ?? [])
      .map((x) => String(x ?? "").trim())
      .slice(0, m.dishes.length);
    while (methods.length < m.dishes.length) methods.push("");
    return {
      menu_id: `${prefix}_${i}_${date}_${type}`,
      date,
      type,
      dishes: m.dishes,
      methods,
      nutrition: m.nutrition,
    };
  });
}

/** 正式內建菜單（核定 Excel）；不含八月演示假資料 */
const BUILTIN_MENUS: LunchMenuDoc[] = toLunchDocs(
  officialMenusJson as DemoMenu[],
  "menu",
);

/** 以台灣日曆轉民國年月日，避免 UTC 錯日 */
export function todayRocParts() {
  const iso = taiwanDateString();
  const [gy, m, d] = iso.split("-").map(Number);
  return { y: gy - 1911, m, d };
}

export function parseRocDate(
  raw: string,
): { y: number; m: number; d: number } | null {
  const m = raw
    .trim()
    .match(/^(\d{2,3})\s*[/.-]\s*(\d{1,2})\s*[/.-]\s*(\d{1,2})$/);
  if (!m) return null;
  return { y: Number(m[1]), m: Number(m[2]), d: Number(m[3]) };
}

/** 統一成 115/9/1（去掉月日前導零），避免雲端／內建對不到 */
export function normalizeRocDate(raw: string): string {
  const p = parseRocDate(raw);
  if (!p) return raw.trim();
  return `${p.y}/${p.m}/${p.d}`;
}

export function formatRocDisplay(p: { y: number; m: number; d: number }) {
  return `${p.y}/${p.m}/${p.d}`;
}

export function todayRocString() {
  return formatRocDisplay(todayRocParts());
}

export function weekdayFromRoc(raw: string): string {
  const p = parseRocDate(raw);
  if (!p) return "";
  const g = new Date(p.y + 1911, p.m - 1, p.d);
  return ["日", "一", "二", "三", "四", "五", "六"][g.getDay()];
}

export function weekdayLabel() {
  const iso = taiwanDateString();
  const [y, m, d] = iso.split("-").map(Number);
  const g = new Date(y, m - 1, d);
  return ["日", "一", "二", "三", "四", "五", "六"][g.getDay()];
}

export function isWeekendLabel(label: string) {
  return label === "六" || label === "日";
}

export function isTodayWeekend() {
  return isWeekendLabel(weekdayLabel());
}

export function isWeekendRoc(raw: string) {
  return isWeekendLabel(weekdayFromRoc(raw));
}

export function rocSortKey(raw: string): number {
  const p = parseRocDate(raw);
  if (!p) return 0;
  return p.y * 10000 + p.m * 100 + p.d;
}

export function isSameRocDay(
  a: { y: number; m: number; d: number },
  b: { y: number; m: number; d: number },
) {
  return a.y === b.y && a.m === b.m && a.d === b.d;
}

export function mealKey(m: Pick<LunchMenuDoc, "date" | "type">) {
  const date = normalizeRocDate(m.date);
  return `${date}__${m.type === "Dinner" ? "Dinner" : "Lunch"}`;
}

function normalizeMenuDoc(m: LunchMenuDoc): LunchMenuDoc {
  const date = normalizeRocDate(m.date);
  const type = (m.type === "Dinner" ? "Dinner" : "Lunch") as LunchMealType;
  return { ...m, date, type };
}

/** 合併內建＋雲端；同日可同時有 Lunch／Dinner */
export function mergeLunchMenus(live: LunchMenuDoc[]): LunchMenuDoc[] {
  const byKey = new Map<string, LunchMenuDoc>();
  for (const m of BUILTIN_MENUS) {
    byKey.set(mealKey(m), m);
  }
  for (const raw of live) {
    const m = normalizeMenuDoc(raw);
    const key = mealKey(m);
    const prev = byKey.get(key);
    // 雲端空菜色不蓋掉內建核定菜單
    if (prev && prev.dishes.length > 0 && m.dishes.length === 0) continue;
    const liveMethods = m.methods ?? [];
    const hasLiveMethods = liveMethods.some((x) => String(x).trim());
    byKey.set(key, {
      ...m,
      menu_id: m.menu_id || prev?.menu_id || key,
      methods: hasLiveMethods ? liveMethods : (prev?.methods ?? liveMethods),
    });
  }
  return Array.from(byKey.values()).sort((a, b) => {
    const d = rocSortKey(a.date) - rocSortKey(b.date);
    if (d !== 0) return d;
    return a.type === "Dinner" && b.type !== "Dinner" ? 1 : -1;
  });
}

/** 在菜單日期區間內，自動補上六／日（無供餐日仍可瀏覽） */
export function listMenuDates(menus: LunchMenuDoc[]): string[] {
  const seen = new Set<string>();
  const dates: string[] = [];
  for (const m of menus) {
    const d = normalizeRocDate(m.date);
    if (seen.has(d)) continue;
    seen.add(d);
    dates.push(d);
  }
  dates.sort((a, b) => rocSortKey(a) - rocSortKey(b));
  if (dates.length === 0) return dates;

  const first = parseRocDate(dates[0]);
  const last = parseRocDate(dates[dates.length - 1]);
  if (!first || !last) return dates;

  const filled: string[] = [];
  const cursor = new Date(first.y + 1911, first.m - 1, first.d);
  const end = new Date(last.y + 1911, last.m - 1, last.d);
  while (cursor.getTime() <= end.getTime()) {
    const y = cursor.getFullYear() - 1911;
    const mo = cursor.getMonth() + 1;
    const d = cursor.getDate();
    const roc = `${y}/${mo}/${d}`;
    const dow = cursor.getDay(); // 0=日 6=六
    if (seen.has(roc) || dow === 0 || dow === 6) {
      if (!filled.includes(roc)) filled.push(roc);
    }
    cursor.setDate(cursor.getDate() + 1);
  }
  return filled;
}

/** 該日為六／日且無菜色 → 無供餐 */
export function isNoServiceDate(
  menus: LunchMenuDoc[],
  date: string | null | undefined,
): boolean {
  if (!date || !isWeekendRoc(date)) return false;
  const { lunch, dinner } = menusForDate(menus, date);
  return !(lunch?.dishes.length || dinner?.dishes.length);
}

export function menusForDate(
  menus: LunchMenuDoc[],
  date: string | null | undefined,
): { lunch: LunchMenuDoc | null; dinner: LunchMenuDoc | null } {
  if (!date) return { lunch: null, dinner: null };
  const want = normalizeRocDate(date);
  let lunch: LunchMenuDoc | null = null;
  let dinner: LunchMenuDoc | null = null;
  for (const m of menus) {
    if (normalizeRocDate(m.date) !== want) continue;
    if (m.type === "Dinner") dinner = m;
    else lunch = m;
  }
  return { lunch, dinner };
}

/**
 * 定位今日菜單日期索引：有今日→該日；否則→即將到來的最近一天；再否則→最後一天。
 * 注意：區間外會跳到最近日，請搭配 getMenuRangeStatus 顯示提示。
 */
export function findTodayDateIndex(dates: string[]): number {
  if (dates.length === 0) return 0;
  const today = todayRocParts();
  const todayKey = today.y * 10000 + today.m * 100 + today.d;

  const exact = dates.findIndex((raw) => {
    const p = parseRocDate(raw);
    return p ? isSameRocDay(p, today) : false;
  });
  if (exact >= 0) return exact;

  for (let i = 0; i < dates.length; i++) {
    if (rocSortKey(dates[i]) >= todayKey) return i;
  }
  return dates.length - 1;
}

export type MenuRangeStatus =
  | { kind: "empty" }
  | { kind: "today"; today: string }
  | {
      kind: "before" | "after" | "gap";
      today: string;
      first: string;
      last: string;
      nearest: string;
    };

/** 判斷今日是否在菜單日期區間內（區間外勿靜默當「今日」） */
export function getMenuRangeStatus(dates: string[]): MenuRangeStatus {
  if (dates.length === 0) return { kind: "empty" };
  const today = todayRocString();
  const todayKey = rocSortKey(today);
  const first = dates[0];
  const last = dates[dates.length - 1];
  const firstKey = rocSortKey(first);
  const lastKey = rocSortKey(last);
  const nearest = dates[findTodayDateIndex(dates)] ?? first;

  if (dates.some((d) => rocSortKey(d) === todayKey)) {
    return { kind: "today", today };
  }
  if (todayKey < firstKey) {
    return { kind: "before", today, first, last, nearest };
  }
  if (todayKey > lastKey) {
    return { kind: "after", today, first, last, nearest };
  }
  return { kind: "gap", today, first, last, nearest };
}

export function menuRangeHint(status: MenuRangeStatus): string | null {
  if (status.kind === "empty") {
    return "目前尚無菜單資料，請稍後再看或請組長更新。";
  }
  if (status.kind === "today") return null;
  if (status.kind === "before") {
    return `今日 ${status.today} 早於菜單區間（${status.first}～${status.last}）。以下為最近可瀏覽日期，可用昨天／明天切換。`;
  }
  if (status.kind === "after") {
    return `今日 ${status.today} 已超過菜單區間（${status.first}～${status.last}）。以下為最近可瀏覽日期，可用昨天／明天切換。`;
  }
  return `今日 ${status.today} 不在菜單列表內（區間 ${status.first}～${status.last}）。以下顯示最近可瀏覽日 ${status.nearest}。`;
}

/** @deprecated 改用 findTodayDateIndex；保留相容 */
export function findTodayMenuIndex(menus: LunchMenuDoc[]): number {
  return findTodayDateIndex(listMenuDates(menus));
}

export function parseDishesText(raw: string): string[] {
  return raw
    .split(/[\n,，、;；]+/)
    .map((s) => s.trim())
    .filter(Boolean)
    .slice(0, 20);
}

export const LUNCH_KIND_LABEL: Record<string, string> = {
  feedback: "口味",
  portion: "份量",
  leftover: "剩食",
  safety: "食安",
};

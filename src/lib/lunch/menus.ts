import officialMenusJson from "@/data/menus_115_09_10.json";
import { taiwanDateString } from "@/lib/time/taiwan";
import type { LunchMealType, LunchMenuDoc } from "@/lib/types";

type DemoMenu = {
  date: string;
  type?: string;
  dishes: string[];
  nutrition?: LunchMenuDoc["nutrition"];
};

function toLunchDocs(rows: DemoMenu[], prefix: string): LunchMenuDoc[] {
  return rows.map((m, i) => ({
    menu_id: `${prefix}_${i}_${m.date}`,
    date: m.date,
    type: (m.type === "Dinner" ? "Dinner" : "Lunch") as LunchMealType,
    dishes: m.dishes,
    nutrition: m.nutrition,
  }));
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

export function mergeLunchMenus(live: LunchMenuDoc[]): LunchMenuDoc[] {
  const byDate = new Map<string, LunchMenuDoc>();
  for (const m of BUILTIN_MENUS) {
    if (m.type === "Dinner") continue;
    byDate.set(m.date, m);
  }
  for (const m of live) {
    if (m.type === "Dinner") continue;
    byDate.set(m.date, m);
  }
  return Array.from(byDate.values()).sort(
    (a, b) => rocSortKey(a.date) - rocSortKey(b.date),
  );
}

/**
 * 定位今日菜單：有今日→該日；否則→即將到來的最近一天；再否則→最後一天。
 */
export function findTodayMenuIndex(menus: LunchMenuDoc[]): number {
  if (menus.length === 0) return 0;
  const today = todayRocParts();
  const todayKey = today.y * 10000 + today.m * 100 + today.d;

  const exact = menus.findIndex((m) => {
    const p = parseRocDate(m.date);
    return p ? isSameRocDay(p, today) : false;
  });
  if (exact >= 0) return exact;

  for (let i = 0; i < menus.length; i++) {
    if (rocSortKey(menus[i].date) >= todayKey) return i;
  }
  return menus.length - 1;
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

/**
 * 台灣（Asia/Taipei）日曆日期 YYYY-MM-DD。
 * 勿用 toISOString().slice(0,10)，UTC 會讓清晨落到「昨天」。
 */
export function taiwanDateString(date: Date = new Date()): string {
  return new Intl.DateTimeFormat("en-CA", {
    timeZone: "Asia/Taipei",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).format(date);
}

/** 將巡察 date 正規成 YYYY-MM-DD（支援 2026-09-05、2026/09/05） */
export function toTaiwanIsoDate(raw: string): string | null {
  const m = raw
    .trim()
    .match(/^(\d{4})\s*[-/.]\s*(\d{1,2})\s*[-/.]\s*(\d{1,2})$/);
  if (!m) return null;
  const y = Number(m[1]);
  const mo = Number(m[2]);
  const d = Number(m[3]);
  if (!y || mo < 1 || mo > 12 || d < 1 || d > 31) return null;
  return `${y}-${String(mo).padStart(2, "0")}-${String(d).padStart(2, "0")}`;
}

/** 該日 12:00 台灣時間對應的 UTC timestamp（台灣無 DST） */
export function taiwanNoonUtc(dateStr: string): number {
  const iso = toTaiwanIsoDate(dateStr) ?? dateStr;
  const [y, m, day] = iso.split("-").map(Number);
  return Date.UTC(y, m - 1, day, 4, 0, 0);
}

export function taiwanAddDays(dateStr: string, days: number): string {
  const iso = toTaiwanIsoDate(dateStr) ?? dateStr;
  return taiwanDateString(new Date(taiwanNoonUtc(iso) + days * 86_400_000));
}

export function taiwanMonthStart(dateStr: string = taiwanDateString()): string {
  return `${dateStr.slice(0, 7)}-01`;
}

export function taiwanMonthEnd(dateStr: string = taiwanDateString()): string {
  const [y, m] = dateStr.split("-").map(Number);
  return taiwanDateString(new Date(Date.UTC(y, m, 0, 4, 0, 0)));
}

/** 台灣學年上學期 8/1～1/31、下學期 2/1～7/31 */
export function taiwanSemesterStart(
  dateStr: string = taiwanDateString(),
): string {
  const [y, m] = dateStr.split("-").map(Number);
  if (m >= 8) return `${y}-08-01`;
  if (m === 1) return `${y - 1}-08-01`;
  return `${y}-02-01`;
}

export function taiwanSemesterEnd(dateStr: string = taiwanDateString()): string {
  const [y, m] = dateStr.split("-").map(Number);
  if (m >= 8) return `${y + 1}-01-31`;
  if (m === 1) return `${y}-01-31`;
  return `${y}-07-31`;
}

/**
 * 改善期限日（該日台灣 12:00 截止）：
 * - 週一～四：巡察翌日中午
 * - 週五／六／日：下週一中午（週末無法到校改善、拍照銷案）
 */
export function fixDeadlineDate(inspectionDate: string): string {
  const iso = toTaiwanIsoDate(inspectionDate) ?? inspectionDate;
  const utc = taiwanNoonUtc(iso);
  const dow = new Date(utc).getUTCDay(); // 0=日 … 5=五 6=六
  // 五→週一(+3)、六→週一(+2)、日→週一(+1)；其餘翌日(+1)
  const days = dow === 5 ? 3 : dow === 6 ? 2 : 1;
  return taiwanAddDays(iso, days);
}

export function isFixOverdue(
  inspectionDate: string,
  status: string,
  now = Date.now(),
): boolean {
  if (status !== "pending_fix") return false;
  const deadline = fixDeadlineDate(inspectionDate);
  return now > taiwanNoonUtc(deadline);
}

export function formatFixDeadlineLabel(inspectionDate: string): string {
  const d = fixDeadlineDate(inspectionDate);
  const iso = toTaiwanIsoDate(d) ?? d;
  const [, m, day] = iso.split("-");
  const utc = taiwanNoonUtc(iso);
  const wd = ["日", "一", "二", "三", "四", "五", "六"][new Date(utc).getUTCDay()];
  return `${Number(m)}/${Number(day)}（${wd}）中午`;
}

/** 台灣週一日期 YYYY-MM-DD */
export function taiwanWeekStart(dateStr: string = taiwanDateString()): string {
  const utc = taiwanNoonUtc(dateStr);
  const dow = new Date(utc).getUTCDay();
  const back = dow === 0 ? 6 : dow - 1;
  return taiwanDateString(new Date(utc - back * 86_400_000));
}

/** 台灣週日日期 YYYY-MM-DD */
export function taiwanWeekEnd(dateStr: string = taiwanDateString()): string {
  const start = taiwanWeekStart(dateStr);
  return taiwanDateString(new Date(taiwanNoonUtc(start) + 6 * 86_400_000));
}

export function isInTaiwanWeek(
  dateStr: string,
  weekOf: string = taiwanDateString(),
): boolean {
  return dateStr >= taiwanWeekStart(weekOf) && dateStr <= taiwanWeekEnd(weekOf);
}

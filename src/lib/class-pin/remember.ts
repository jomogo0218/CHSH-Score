import { CLASS_ROSTER } from "@/lib/constants";
import { resolveClassId } from "@/lib/classes/ids";
import {
  readPinnedClassId,
  sameClass,
  setPinnedClassId,
} from "@/lib/class-pin/storage";

/**
 * 回報送出後記住本班（寫入 localStorage）。
 * 若已記住其他班則不覆寫，避免誤改本班設定。
 */
export function rememberClassFromReport(opts: {
  classId?: string | null;
  className?: string | null;
}): string | null {
  const idRaw = (opts.classId ?? "").trim();
  const nameRaw = (opts.className ?? "").trim();

  let id: string | null = null;
  if (idRaw) {
    id = resolveClassId(idRaw) ?? idRaw;
  } else if (nameRaw) {
    const exact = CLASS_ROSTER.find((c) => c.class_name === nameRaw);
    id = exact?.class_id ?? null;
  }

  if (!id) return null;

  const existing = readPinnedClassId();
  if (existing && !sameClass(existing, id)) {
    return existing;
  }
  if (!existing) setPinnedClassId(id);
  return id;
}

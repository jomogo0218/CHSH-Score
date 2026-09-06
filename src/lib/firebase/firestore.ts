import {
  addDoc,
  collection,
  deleteDoc,
  deleteField,
  doc,
  getDoc,
  getDocs,
  limit,
  onSnapshot,
  orderBy,
  query,
  setDoc,
  updateDoc,
  where,
  writeBatch,
  type DocumentData,
  type Unsubscribe,
} from "firebase/firestore";
import { invalidateCache } from "@/lib/cache/ttl";
import { classIdAliases } from "@/lib/classes/ids";
import { getFirestoreDb, isFirebaseConfigured } from "@/lib/firebase/client";
import { computeInspectionTotal } from "@/lib/constants/scoring-rubric";
import { countDeficiencies, deficiencyCountOf } from "@/lib/scoring/deficiency";
import { taiwanDateString } from "@/lib/time/taiwan";
import type {
  ClassDoc,
  CommentDoc,
  InspectionDoc,
  InspectionItemDoc,
  InspectionStatus,
  LunchMealType,
  LunchMenuDoc,
  LunchReportDoc,
  LunchReportKind,
  LunchReportStatus,
  SupplyRequestDoc,
  SupplyStatus,
  UserDoc,
  UserRole,
} from "@/lib/types";

/** 大廳／看板預設最多讀取筆數（控 Firestore 讀取，略增以涵蓋本週累計） */
export const LATEST_INSPECTIONS_LIMIT = 50;
/** 學期榜：自學期初起，上限避免一次掃太多 */
export const SEMESTER_INSPECTIONS_LIMIT = 500;
/** 班級頁巡檢＋歷史檔案上限 */
export const CLASS_INSPECTIONS_LIMIT = 40;

function requireDb() {
  const db = getFirestoreDb();
  if (!db) throw new Error("Firestore 尚未設定");
  return db;
}

export async function fetchClass(classId: string): Promise<ClassDoc | null> {
  const db = requireDb();
  const snap = await getDoc(doc(db, "classes", classId));
  if (!snap.exists()) return null;
  return { class_id: snap.id, ...(snap.data() as DocumentData) } as ClassDoc;
}

function mapInspectionDocs(
  docs: Array<{ id: string; data: () => DocumentData }>,
): InspectionDoc[] {
  return docs.map((d) => ({ inspection_id: d.id, ...d.data() }) as InspectionDoc);
}

export async function fetchInspectionsByClass(
  classId: string,
  max = CLASS_INSPECTIONS_LIMIT,
): Promise<InspectionDoc[]> {
  const db = requireDb();
  const aliases = classIdAliases(classId);

  try {
    const q = query(
      collection(db, "inspections"),
      where("class_id", "in", aliases),
      orderBy("date", "desc"),
      limit(max),
    );
    const snap = await getDocs(q);
    return mapInspectionDocs(snap.docs);
  } catch {
    // 缺 in+date 索引時：各別名分開查，絕不掃全表
    const snaps = await Promise.all(
      aliases.map((id) =>
        getDocs(
          query(
            collection(db, "inspections"),
            where("class_id", "==", id),
            orderBy("date", "desc"),
            limit(max),
          ),
        ).catch(() =>
          getDocs(
            query(
              collection(db, "inspections"),
              where("class_id", "==", id),
              limit(Math.min(max * 3, 40)),
            ),
          ),
        ),
      ),
    );
    const map = new Map<string, InspectionDoc>();
    for (const snap of snaps) {
      for (const d of snap.docs) {
        map.set(d.id, { inspection_id: d.id, ...d.data() } as InspectionDoc);
      }
    }
    return [...map.values()]
      .sort((a, b) => b.date.localeCompare(a.date))
      .slice(0, max);
  }
}

export async function fetchLatestInspections(
  max = LATEST_INSPECTIONS_LIMIT,
): Promise<InspectionDoc[]> {
  const db = requireDb();
  const q = query(
    collection(db, "inspections"),
    orderBy("created_at", "desc"),
    limit(max),
  );
  const snap = await getDocs(q);
  return snap.docs.map(
    (d) => ({ inspection_id: d.id, ...d.data() }) as InspectionDoc,
  );
}

export async function fetchInspectionsSince(
  startDate: string,
  max = SEMESTER_INSPECTIONS_LIMIT,
): Promise<InspectionDoc[]> {
  const db = requireDb();
  try {
    const q = query(
      collection(db, "inspections"),
      where("date", ">=", startDate),
      orderBy("date", "desc"),
      limit(max),
    );
    const snap = await getDocs(q);
    return mapInspectionDocs(snap.docs);
  } catch {
    return fetchLatestInspections(Math.min(max, 200));
  }
}

export async function fetchInspection(
  inspectionId: string,
): Promise<InspectionDoc | null> {
  if (!isFirebaseConfigured()) return null;
  const db = requireDb();
  const snap = await getDoc(doc(db, "inspections", inspectionId));
  if (!snap.exists()) return null;
  return { inspection_id: snap.id, ...snap.data() } as InspectionDoc;
}

/** 今日巡察：同時嘗試 j101 與舊碼 101 文件 ID */
export async function fetchTodayInspection(
  classId: string,
): Promise<InspectionDoc | null> {
  const date = taiwanDateString();
  for (const id of classIdAliases(classId)) {
    const found = await fetchInspection(`${date}_${id}`);
    if (found) return found;
  }
  return null;
}

export async function fetchInspectionItems(
  inspectionId: string,
): Promise<InspectionItemDoc[]> {
  const db = requireDb();
  const q = query(
    collection(db, "inspection_items"),
    where("inspection_id", "==", inspectionId),
    limit(40),
  );
  const snap = await getDocs(q);
  return snap.docs.map(
    (d) => ({ item_id: d.id, ...d.data() }) as InspectionItemDoc,
  );
}

export async function fetchComments(
  inspectionId: string,
): Promise<CommentDoc[]> {
  const db = requireDb();
  const q = query(
    collection(db, "comments"),
    where("inspection_id", "==", inspectionId),
    limit(50),
  );
  const snap = await getDocs(q);
  return snap.docs.map(
    (d) => ({ comment_id: d.id, ...d.data() }) as CommentDoc,
  );
}

/** 哪些巡察已有導師改善拍照（reply_photo_url） */
export async function fetchInspectionIdsWithFixPhotos(
  inspectionIds: string[],
): Promise<string[]> {
  if (!isFirebaseConfigured()) return [];
  const ids = [...new Set(inspectionIds.map((id) => id.trim()).filter(Boolean))];
  if (ids.length === 0) return [];
  const db = requireDb();
  const found = new Set<string>();
  for (let i = 0; i < ids.length; i += 30) {
    const chunk = ids.slice(i, i + 30);
    const q = query(
      collection(db, "comments"),
      where("inspection_id", "in", chunk),
      limit(120),
    );
    const snap = await getDocs(q);
    for (const d of snap.docs) {
      const data = d.data() as { inspection_id?: string; reply_photo_url?: string };
      if (String(data.reply_photo_url ?? "").trim()) {
        found.add(String(data.inspection_id ?? ""));
      }
    }
  }
  return [...found].filter(Boolean);
}

export async function fetchUserProfile(uid: string): Promise<UserDoc | null> {
  const db = requireDb();
  const snap = await getDoc(doc(db, "users", uid));
  if (!snap.exists()) return null;
  return snap.data() as UserDoc;
}

export async function isAdminUser(uid: string): Promise<boolean> {
  const profile = await fetchUserProfile(uid);
  return profile?.role === "admin";
}

export interface PublishInspectionInput {
  classId: string;
  inspectorId: string;
  summaryBlog: string;
  categories: Array<{
    category: string;
    /** 可為正分或負分；欄位名沿用 score_deduction */
    score_deduction: number;
    /** 是否已點選標準（含選 0 分） */
    scored?: boolean;
    note: string;
    /** 同一項目可多張；發布時拆成多筆 inspection_items */
    photo_urls?: string[];
  }>;
  coverPhotoUrl?: string;
  /**
   * append：同日追加照片／評分，保留舊細項
   * replace：整筆覆寫（刪除舊細項）
   */
  mode?: "append" | "replace";
}

export async function publishInspection(
  input: PublishInspectionInput,
): Promise<InspectionDoc> {
  if (!isFirebaseConfigured()) {
    throw new Error("Firebase 尚未設定");
  }
  const db = requireDb();
  const date = taiwanDateString();
  const mode = input.mode ?? "replace";

  let inspectionId = `${date}_${input.classId}`;
  let existing: InspectionDoc | null = null;
  const primarySnap = await getDoc(doc(db, "inspections", inspectionId));
  if (primarySnap.exists()) {
    existing = {
      inspection_id: primarySnap.id,
      ...primarySnap.data(),
    } as InspectionDoc;
  } else {
    for (const alias of classIdAliases(input.classId)) {
      if (alias === input.classId) continue;
      const altId = `${date}_${alias}`;
      const altSnap = await getDoc(doc(db, "inspections", altId));
      if (!altSnap.exists()) continue;
      inspectionId = altId;
      existing = {
        inspection_id: altSnap.id,
        ...altSnap.data(),
      } as InspectionDoc;
      break;
    }
  }

  const newScores = input.categories
    .filter((c) => c.scored === true)
    .map((c) => ({
      category: c.category,
      score: c.score_deduction,
    }));

  let totalScore: number;
  let deficiencyCount: number;
  let status: InspectionStatus;
  let summaryBlog = input.summaryBlog;
  let coverPhotoUrl = input.coverPhotoUrl;
  let createdAt = new Date().toISOString();

  /** 同日已記過缺失的項目（每項每天最多 1 次） */
  let scoreByCat = new Map<string, number>();
  if (mode === "append" && existing) {
    const existingItems = await getDocs(
      query(
        collection(db, "inspection_items"),
        where("inspection_id", "==", inspectionId),
      ),
    );
    for (const d of existingItems.docs) {
      const data = d.data() as {
        category?: string;
        score_deduction?: number;
      };
      if (!data.category) continue;
      const next = data.score_deduction ?? 0;
      const prev = scoreByCat.get(data.category);
      if (prev === undefined) {
        scoreByCat.set(data.category, next);
      } else if (next < 0 || (next !== 0 && prev >= 0)) {
        scoreByCat.set(data.category, next);
      }
    }
  }

  const categoryAlreadyDeficient = (category: string) =>
    (scoreByCat.get(category) ?? 0) < 0;

  const scoresToApply = newScores.filter(
    (s) => !categoryAlreadyDeficient(s.category),
  );

  if (mode === "append" && existing) {
    createdAt = existing.created_at;
    coverPhotoUrl = input.coverPhotoUrl || existing.cover_photo_url;
    if (
      existing.summary_blog &&
      input.summaryBlog &&
      input.summaryBlog !== existing.summary_blog
    ) {
      summaryBlog = `${existing.summary_blog}；${input.summaryBlog}`;
    } else {
      summaryBlog = input.summaryBlog || existing.summary_blog;
    }

    for (const s of scoresToApply) {
      scoreByCat.set(s.category, s.score);
    }
    const merged = [...scoreByCat.values()];
    totalScore = computeInspectionTotal(merged);
    deficiencyCount = countDeficiencies(merged);
    const hasPenalty = merged.some((s) => s < 0);
    const hasNewPenalty = scoresToApply.some((s) => s.score < 0);
    if (hasNewPenalty) {
      status = "pending_fix";
    } else if (hasPenalty) {
      status =
        existing.status === "fixed"
          ? "fixed"
          : existing.status === "pending_fix"
            ? "pending_fix"
            : "pass";
    } else {
      totalScore = existing.total_score;
      deficiencyCount =
        existing.deficiency_count ?? deficiencyCountOf(existing);
      status = existing.status;
    }
  } else {
    scoreByCat = new Map(
      newScores.map((s) => [s.category, s.score] as const),
    );
    const scoresForTotal = newScores.map((s) => s.score);
    totalScore = computeInspectionTotal(scoresForTotal);
    deficiencyCount = countDeficiencies(scoresForTotal);
    status = scoresForTotal.some((s) => s < 0) ? "pending_fix" : "pass";
  }

  const inspection: InspectionDoc = {
    inspection_id: inspectionId,
    date,
    class_id: input.classId,
    inspector_id: input.inspectorId,
    total_score: totalScore,
    deficiency_count: deficiencyCount,
    summary_blog: summaryBlog,
    status,
    cover_photo_url: coverPhotoUrl,
    created_at: createdAt,
  };

  await setDoc(doc(db, "inspections", inspectionId), inspection);

  if (mode === "replace") {
    const existingItems = await getDocs(
      query(
        collection(db, "inspection_items"),
        where("inspection_id", "==", inspectionId),
      ),
    );
    if (!existingItems.empty) {
      const batch = writeBatch(db);
      existingItems.docs.forEach((d) => batch.delete(d.ref));
      await batch.commit();
    }
  }

  const stamp = new Date().toTimeString().slice(0, 8);
  for (const cat of input.categories) {
    const urls = (cat.photo_urls ?? []).filter(Boolean);
    const scored = cat.scored === true;
    if (!scored && urls.length === 0 && !cat.note) continue;

    const applyPenalty =
      scored &&
      cat.score_deduction < 0 &&
      !categoryAlreadyDeficient(cat.category);

    if (urls.length === 0) {
      await addDoc(collection(db, "inspection_items"), {
        inspection_id: inspectionId,
        category: cat.category,
        score_deduction: applyPenalty ? cat.score_deduction : 0,
        note: cat.note,
        photo_url: "",
        photo_timestamp: stamp,
      });
      continue;
    }

    for (let i = 0; i < urls.length; i++) {
      const multi = urls.length > 1;
      await addDoc(collection(db, "inspection_items"), {
        inspection_id: inspectionId,
        category: cat.category,
        score_deduction: i === 0 && applyPenalty ? cat.score_deduction : 0,
        note: multi ? `${i + 1}/${urls.length}` : (cat.note || ""),
        photo_url: urls[i],
        photo_timestamp: stamp,
      });
    }
  }

  invalidateCache(`class:${input.classId}`);
  invalidateCache("hall:");
  invalidateCache("board:");

  return inspection;
}

export interface PostCommentInput {
  inspectionId: string;
  classId: string;
  authorName: string;
  authorRole: UserRole;
  content: string;
  replyPhotoUrl?: string;
  markFixed?: boolean;
}

export async function postComment(
  input: PostCommentInput,
): Promise<CommentDoc> {
  if (!isFirebaseConfigured()) {
    throw new Error("Firebase 尚未設定");
  }
  const db = requireDb();
  const createdAt = new Date().toISOString();
  const payload = {
    inspection_id: input.inspectionId,
    class_id: input.classId,
    author_role: input.authorRole,
    author_name: input.authorName,
    content: input.content.trim(),
    reply_photo_url: input.replyPhotoUrl ?? "",
    created_at: createdAt,
    marks_fixed: Boolean(input.markFixed),
  };

  const ref = await addDoc(collection(db, "comments"), payload);

  if (input.markFixed) {
    await updateDoc(doc(db, "inspections", input.inspectionId), {
      status: "fixed" satisfies InspectionStatus,
    });
  }

  invalidateCache(`class:${input.classId}`);
  invalidateCache("hall:");
  invalidateCache("board:");

  return { comment_id: ref.id, ...payload };
}

/** 組長確認已改善成功（僅改 status → fixed，不刪照片） */
export async function markInspectionFixed(
  inspectionId: string,
  classId: string,
): Promise<void> {
  if (!isFirebaseConfigured()) {
    throw new Error("Firebase 尚未設定");
  }
  const db = requireDb();
  await updateDoc(doc(db, "inspections", inspectionId), {
    status: "fixed" satisfies InspectionStatus,
  });
  invalidateCache(`class:${classId}`);
  invalidateCache("hall:");
  invalidateCache("board:");
}

/** 依剩餘細項重算巡察分數／缺失／封面 */
async function refreshInspectionAfterPhotoChange(
  inspectionId: string,
  classId: string,
): Promise<InspectionDoc | null> {
  const db = requireDb();
  const inspRef = doc(db, "inspections", inspectionId);
  const inspSnap = await getDoc(inspRef);
  if (!inspSnap.exists()) return null;

  const existing = {
    inspection_id: inspSnap.id,
    ...inspSnap.data(),
  } as InspectionDoc;

  const items = await fetchInspectionItems(inspectionId);
  const scoreByCat = new Map<string, number>();
  for (const item of items) {
    if (!item.category) continue;
    const next = item.score_deduction ?? 0;
    const prev = scoreByCat.get(item.category);
    if (prev === undefined) scoreByCat.set(item.category, next);
    else if (next !== 0) scoreByCat.set(item.category, next);
  }
  const scores = [...scoreByCat.values()];
  const totalScore =
    scores.length > 0 ? computeInspectionTotal(scores) : existing.total_score;
  const deficiencyCount =
    scores.length > 0 ? countDeficiencies(scores) : existing.deficiency_count ?? 0;
  const hasPenalty = scores.some((s) => s < 0);
  let status: InspectionStatus = existing.status;
  if (existing.status !== "fixed") {
    status = hasPenalty ? "pending_fix" : "pass";
  }

  const coverStillValid = items.some(
    (i) => i.photo_url && i.photo_url === existing.cover_photo_url,
  );
  const nextCover =
    coverStillValid && existing.cover_photo_url
      ? existing.cover_photo_url
      : items.find((i) => i.photo_url)?.photo_url || deleteField();

  await updateDoc(inspRef, {
    total_score: totalScore,
    deficiency_count: deficiencyCount,
    status,
    cover_photo_url: nextCover,
  });

  invalidateCache(`class:${classId}`);
  invalidateCache("hall:");
  invalidateCache("board:");

  const coverUrl =
    typeof nextCover === "string"
      ? nextCover
      : items.find((i) => i.photo_url)?.photo_url;

  return {
    ...existing,
    total_score: totalScore,
    deficiency_count: deficiencyCount,
    status,
    cover_photo_url: coverUrl,
  };
}

/** 組長刪除一張巡察細項照片（含資料庫紀錄） */
export async function deleteInspectionItemPhoto(
  itemId: string,
  inspectionId: string,
  classId: string,
): Promise<InspectionDoc | null> {
  if (!isFirebaseConfigured()) throw new Error("Firebase 尚未設定");
  if (!itemId || itemId === "cover") {
    throw new Error("無效的照片項目");
  }
  const db = requireDb();
  await deleteDoc(doc(db, "inspection_items", itemId));
  return refreshInspectionAfterPhotoChange(inspectionId, classId);
}

/** 組長一次刪除多張巡察細項（最後只重算一次） */
export async function deleteInspectionItemPhotosBatch(
  itemIds: string[],
  inspectionId: string,
  classId: string,
): Promise<InspectionDoc | null> {
  if (!isFirebaseConfigured()) throw new Error("Firebase 尚未設定");
  const ids = [...new Set(itemIds.filter((id) => id && id !== "cover"))];
  if (ids.length === 0) {
    return refreshInspectionAfterPhotoChange(inspectionId, classId);
  }
  const db = requireDb();
  const batch = writeBatch(db);
  for (const id of ids) {
    batch.delete(doc(db, "inspection_items", id));
  }
  await batch.commit();
  return refreshInspectionAfterPhotoChange(inspectionId, classId);
}

/** 組長清除巡察封面（無細項時） */
export async function clearInspectionCoverPhoto(
  inspectionId: string,
  classId: string,
): Promise<InspectionDoc | null> {
  if (!isFirebaseConfigured()) throw new Error("Firebase 尚未設定");
  const db = requireDb();
  await updateDoc(doc(db, "inspections", inspectionId), {
    cover_photo_url: deleteField(),
  });
  invalidateCache(`class:${classId}`);
  invalidateCache("hall:");
  invalidateCache("board:");
  const snap = await getDoc(doc(db, "inspections", inspectionId));
  if (!snap.exists()) return null;
  const data = snap.data() as Omit<InspectionDoc, "inspection_id">;
  return {
    inspection_id: snap.id,
    ...data,
    cover_photo_url: undefined,
  };
}

/** 組長刪除改善回報留言（含佐證照網址欄位） */
export async function deleteCommentDoc(commentId: string): Promise<void> {
  if (!isFirebaseConfigured()) throw new Error("Firebase 尚未設定");
  await deleteDoc(doc(requireDb(), "comments", commentId));
}

/** 組長刪除整筆巡察（含細項、留言；R2 照片請先由前端刪除） */
export async function deleteInspectionRecord(
  inspectionId: string,
  classId: string,
): Promise<void> {
  if (!isFirebaseConfigured()) throw new Error("Firebase 尚未設定");
  const db = requireDb();
  const items = await fetchInspectionItems(inspectionId);
  const comments = await fetchComments(inspectionId);
  const batch = writeBatch(db);
  for (const item of items) {
    batch.delete(doc(db, "inspection_items", item.item_id));
  }
  for (const c of comments) {
    batch.delete(doc(db, "comments", c.comment_id));
  }
  batch.delete(doc(db, "inspections", inspectionId));
  await batch.commit();
  invalidateCache(`class:${classId}`);
  invalidateCache("hall:");
  invalidateCache("board:");
}

const SUPPLY_LIMIT = 80;

function mapSupply(id: string, data: DocumentData): SupplyRequestDoc {
  return { request_id: id, ...(data as Omit<SupplyRequestDoc, "request_id">) };
}

export async function createSupplyRequest(input: {
  classId: string;
  itemId: string;
  itemLabel: string;
  quantity: number;
  note?: string;
  applicantName: string;
}): Promise<SupplyRequestDoc> {
  const db = requireDb();
  const createdAt = new Date().toISOString();
  const payload = {
    class_id: input.classId,
    item_id: input.itemId,
    item_label: input.itemLabel,
    quantity: Math.max(1, Math.min(99, Math.floor(input.quantity))),
    note: (input.note ?? "").trim().slice(0, 200),
    applicant_name: input.applicantName.trim().slice(0, 40),
    status: "pending" as const,
    created_at: createdAt,
  };
  const ref = await addDoc(collection(db, "supply_requests"), payload);
  return { request_id: ref.id, ...payload };
}

export async function fetchSupplyRequests(max = SUPPLY_LIMIT): Promise<SupplyRequestDoc[]> {
  const db = requireDb();
  try {
    const q = query(
      collection(db, "supply_requests"),
      orderBy("created_at", "desc"),
      limit(max),
    );
    const snap = await getDocs(q);
    return snap.docs.map((d) => mapSupply(d.id, d.data()));
  } catch {
    const snap = await getDocs(collection(db, "supply_requests"));
    return snap.docs
      .map((d) => mapSupply(d.id, d.data()))
      .sort((a, b) => b.created_at.localeCompare(a.created_at))
      .slice(0, max);
  }
}

export function subscribeSupplyRequests(
  handler: (rows: SupplyRequestDoc[]) => void,
  max = SUPPLY_LIMIT,
): Unsubscribe {
  const db = requireDb();
  const q = query(
    collection(db, "supply_requests"),
    orderBy("created_at", "desc"),
    limit(max),
  );
  return onSnapshot(
    q,
    (snap) => handler(snap.docs.map((d) => mapSupply(d.id, d.data()))),
    () => {
      void fetchSupplyRequests(max).then(handler).catch(() => handler([]));
    },
  );
}

export async function updateSupplyRequestStatus(
  requestId: string,
  status: SupplyStatus,
): Promise<void> {
  const db = requireDb();
  await updateDoc(doc(db, "supply_requests", requestId), {
    status,
    updated_at: new Date().toISOString(),
  });
}

const LUNCH_MENUS_LIMIT = 200;
const LUNCH_REPORTS_LIMIT = 80;

function mapLunchMenu(id: string, data: DocumentData): LunchMenuDoc {
  return {
    menu_id: id,
    date: String(data.date ?? ""),
    type: (data.type === "Dinner" ? "Dinner" : "Lunch") as LunchMealType,
    dishes: Array.isArray(data.dishes)
      ? data.dishes.map((d: unknown) => String(d))
      : [],
    methods: Array.isArray(data.methods)
      ? data.methods.map((m: unknown) => String(m))
      : undefined,
    nutrition: data.nutrition,
  };
}

function mapLunchReport(id: string, data: DocumentData): LunchReportDoc {
  return {
    report_id: id,
    ...(data as Omit<LunchReportDoc, "report_id">),
  };
}

export function subscribeLunchMenus(
  handler: (rows: LunchMenuDoc[]) => void,
  max = LUNCH_MENUS_LIMIT,
): Unsubscribe {
  const db = requireDb();
  const q = query(
    collection(db, "menus"),
    orderBy("date", "desc"),
    limit(max),
  );
  return onSnapshot(
    q,
    (snap) => handler(snap.docs.map((d) => mapLunchMenu(d.id, d.data()))),
    () => handler([]),
  );
}

export async function upsertLunchMenu(input: {
  date: string;
  type?: LunchMealType;
  dishes: string[];
  methods?: string[];
  nutrition?: LunchMenuDoc["nutrition"];
}): Promise<LunchMenuDoc> {
  const db = requireDb();
  const date = input.date.trim();
  const dishes = input.dishes.map((d) => d.trim()).filter(Boolean);
  const methods = (input.methods ?? [])
    .map((m) => String(m).trim())
    .slice(0, dishes.length);
  while (methods.length < dishes.length) methods.push("");
  const type = input.type ?? "Lunch";
  const id = `${date.replace(/[/.\s]+/g, "_")}_${type}`;
  const payload = {
    date,
    type,
    dishes,
    methods,
    ...(input.nutrition ? { nutrition: input.nutrition } : {}),
  };
  await setDoc(doc(db, "menus", id), payload, { merge: true });
  return { menu_id: id, ...payload };
}

export async function createLunchReport(input: {
  kind: LunchReportKind;
  classId?: string;
  className: string;
  dish?: string | null;
  dishes?: string[];
  rating?: number;
  portion?: "too_little" | "ok" | "too_much";
  leftover?: string;
  reason?: string;
  comment?: string;
  cleaning?: boolean;
  photoUrls?: string[];
  menuDate?: string;
}): Promise<LunchReportDoc> {
  const db = requireDb();
  const createdAt = new Date().toISOString();
  const payload = {
    kind: input.kind,
    class_id: (input.classId ?? "").trim().slice(0, 32),
    class_name: input.className.trim().slice(0, 40) || "未填班級",
    dish: (input.dish ?? "").trim().slice(0, 80) || undefined,
    dishes: (input.dishes ?? []).map((d) => d.trim()).filter(Boolean).slice(0, 12),
    rating: input.rating,
    portion: input.portion,
    leftover: input.leftover,
    reason: (input.reason ?? "").trim().slice(0, 200) || undefined,
    comment: (input.comment ?? "").trim().slice(0, 400) || undefined,
    cleaning: input.cleaning,
    photo_urls: (input.photoUrls ?? []).slice(0, 6),
    menu_date: input.menuDate,
    status: "pending" as const,
    source: "score-lunch",
    created_at: createdAt,
  };
  // Firestore 不接受 undefined 欄位
  const clean = Object.fromEntries(
    Object.entries(payload).filter(([, v]) => v !== undefined),
  );
  const ref = await addDoc(collection(db, "lunch_reports"), clean);
  return { report_id: ref.id, ...(clean as Omit<LunchReportDoc, "report_id">) };
}

export function subscribeLunchReports(
  handler: (rows: LunchReportDoc[]) => void,
  max = LUNCH_REPORTS_LIMIT,
): Unsubscribe {
  const db = requireDb();
  const q = query(
    collection(db, "lunch_reports"),
    orderBy("created_at", "desc"),
    limit(max),
  );
  return onSnapshot(
    q,
    (snap) => handler(snap.docs.map((d) => mapLunchReport(d.id, d.data()))),
    () => handler([]),
  );
}

export async function updateLunchReportStatus(
  reportId: string,
  status: LunchReportStatus,
): Promise<void> {
  const db = requireDb();
  await updateDoc(doc(db, "lunch_reports", reportId), {
    status,
    updated_at: new Date().toISOString(),
  });
}

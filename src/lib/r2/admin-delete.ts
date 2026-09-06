import { getFirebaseAuth } from "@/lib/firebase/client";
import { fetchWithTimeout } from "@/lib/net/fetch-timeout";

/** 呼叫組長 API 刪除 R2 檔案（可一次多張） */
export async function deleteR2PhotosByUrls(photoUrls: string[]): Promise<void> {
  const urls = [...new Set(photoUrls.map((u) => u.trim()).filter(Boolean))];
  if (urls.length === 0) return;

  const headers: HeadersInit = { "Content-Type": "application/json" };
  const auth = getFirebaseAuth();
  const user = auth?.currentUser;
  if (!user) throw new Error("請先以組長帳號登入");
  headers.Authorization = `Bearer ${await user.getIdToken()}`;

  const res = await fetchWithTimeout("/api/admin/delete-photo", {
    method: "POST",
    headers,
    body: JSON.stringify(
      urls.length === 1 ? { photoUrl: urls[0] } : { photoUrls: urls },
    ),
    timeoutMs: 45_000,
  });
  if (!res.ok) {
    const text = await res.text();
    let message = text || "刪除照片失敗";
    try {
      const json = JSON.parse(text) as { error?: string };
      if (json.error) message = json.error;
    } catch {
      /* keep */
    }
    throw new Error(message);
  }
}

export async function deleteR2PhotoByUrl(photoUrl: string): Promise<void> {
  await deleteR2PhotosByUrls([photoUrl]);
}

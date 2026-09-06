/** 前端事件通知（失敗不擋主流程；回傳 API 是否受理） */
export async function pushNotify(
  payload: Record<string, unknown>,
): Promise<boolean> {
  try {
    const res = await fetch("/api/notify-staff", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(payload),
    });
    if (!res.ok) return false;
    const data = (await res.json().catch(() => null)) as { ok?: boolean } | null;
    return data?.ok !== false;
  } catch {
    return false;
  }
}

/** @deprecated 使用 pushNotify */
export const pushStaffNotify = pushNotify;

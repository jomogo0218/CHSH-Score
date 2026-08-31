import { NextRequest, NextResponse } from "next/server";
import {
  AuthRequiredError,
  ForbiddenError,
  requireAdminIfConfigured,
} from "@/lib/firebase/verify-id-token";
import {
  deleteR2Object,
  hasR2Credentials,
  r2KeyFromPublicUrl,
} from "@/lib/r2/server";

/**
 * 組長刪除 R2 照片檔（可一次多張）。
 * POST { photoUrl?: string, photoUrls?: string[] }
 */
export async function POST(request: NextRequest) {
  try {
    await requireAdminIfConfigured(request);

    const body = (await request.json()) as {
      photoUrl?: string;
      photoUrls?: string[];
    };
    const urls = [
      ...((body.photoUrls ?? []).map((u) => String(u ?? "").trim())),
      String(body.photoUrl ?? "").trim(),
    ].filter(Boolean);
    const unique = [...new Set(urls)].slice(0, 40);

    if (unique.length === 0) {
      return NextResponse.json({ error: "缺少 photoUrl" }, { status: 400 });
    }

    const results: Array<{
      photoUrl: string;
      ok: boolean;
      key?: string;
      skippedR2?: boolean;
      error?: string;
    }> = [];

    for (const photoUrl of unique) {
      if (photoUrl.startsWith("data:")) {
        results.push({ photoUrl, ok: true, skippedR2: true });
        continue;
      }
      const key = r2KeyFromPublicUrl(photoUrl);
      if (!key) {
        results.push({
          photoUrl,
          ok: false,
          error: "無法辨識照片網址（非本站 R2）",
        });
        continue;
      }
      try {
        if (hasR2Credentials()) {
          await deleteR2Object(key);
          results.push({ photoUrl, ok: true, key });
        } else {
          results.push({ photoUrl, ok: true, key, skippedR2: true });
        }
      } catch (err) {
        results.push({
          photoUrl,
          ok: false,
          key,
          error: err instanceof Error ? err.message : "刪除失敗",
        });
      }
    }

    const failed = results.filter((r) => !r.ok);
    if (failed.length === unique.length) {
      return NextResponse.json(
        { error: failed[0]?.error || "刪除失敗", results },
        { status: 400 },
      );
    }

    return NextResponse.json({
      ok: true,
      deleted: results.filter((r) => r.ok).length,
      failed: failed.length,
      results,
    });
  } catch (err) {
    if (err instanceof AuthRequiredError) {
      return NextResponse.json({ error: err.message }, { status: 401 });
    }
    if (err instanceof ForbiddenError) {
      return NextResponse.json({ error: err.message }, { status: 403 });
    }
    console.error("[admin/delete-photo]", err);
    return NextResponse.json(
      { error: err instanceof Error ? err.message : "刪除失敗" },
      { status: 500 },
    );
  }
}

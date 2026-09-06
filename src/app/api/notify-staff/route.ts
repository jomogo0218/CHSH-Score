import { NextRequest, NextResponse } from "next/server";
import { isValidClassId, resolveClassId } from "@/lib/classes/ids";
import { displayClassName } from "@/lib/classes/resolve-id";
import { SITE_ORIGIN } from "@/lib/constants";
import {
  AuthRequiredError,
  ForbiddenError,
  requireAdminIfConfigured,
} from "@/lib/firebase/verify-id-token";
import { buildTelegramDigest } from "@/lib/notify/telegram-digest";
import { buildInspectReminderText } from "@/lib/notify/inspect-reminder";
import {
  ensureTelegramWebhook,
  routeTelegramNotify,
  sendTelegramMessage,
} from "@/lib/notify/telegram";
import { classPageUrl } from "@/lib/share/line-text";
import { supplyItemById } from "@/lib/supply/catalog";
import { formatFixDeadlineLabel } from "@/lib/time/taiwan";

type NotifyType =
  | "supply"
  | "fix"
  | "inspection"
  | "supply_ready"
  | "supply_rejected"
  | "fixed"
  | "digest"
  | "inspect_reminder"
  | "lunch";

type Body = {
  test?: boolean | string;
  type?: NotifyType;
  classId?: string;
  className?: string;
  itemId?: string;
  itemLabel?: string;
  quantity?: number;
  applicantName?: string;
  authorName?: string;
  note?: string;
  photoUrls?: unknown;
  inspectionId?: string;
  deficiencyCount?: number;
  summary?: string;
  deadlineLabel?: string;
  date?: string;
  kind?: string;
  dish?: string;
  dishes?: unknown;
  menuDate?: string;
  reportId?: string;
};

function validClass(id: string) {
  return isValidClassId(id) || Boolean(resolveClassId(id));
}

function photoUrlList(raw: unknown) {
  if (!Array.isArray(raw)) return [];
  return raw
    .map((u) => String(u).trim())
    .filter((u) => /^https?:\/\//i.test(u))
    .slice(0, 10);
}

async function pushLine(text: string) {
  const token = process.env.LINE_CHANNEL_ACCESS_TOKEN;
  const to = process.env.LINE_STAFF_USER_ID;
  if (!token || !to) return { skipped: true as const };

  const res = await fetch("https://api.line.me/v2/bot/message/push", {
    method: "POST",
    headers: {
      Authorization: `Bearer ${token}`,
      "Content-Type": "application/json",
    },
    body: JSON.stringify({
      to,
      messages: [{ type: "text", text }],
    }),
  });
  if (!res.ok) {
    const err = await res.text();
    throw new Error(err || "LINE 推播失敗");
  }
  return { skipped: false as const };
}

async function pushWebhook(payload: Record<string, unknown>) {
  const url = process.env.STAFF_NOTIFY_WEBHOOK;
  if (!url) return { skipped: true as const };
  const res = await fetch(url, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(payload),
  });
  if (!res.ok) {
    const err = await res.text();
    throw new Error(err || "webhook 失敗");
  }
  return { skipped: false as const };
}

function channelResult(
  result:
    | { skipped: boolean; chatId?: string; sent?: string[] }
    | { skipped: boolean; error: string },
) {
  if ("error" in result) return result;
  return {
    ok: !result.skipped,
    skipped: result.skipped,
    chatId: result.chatId,
    sent: result.sent,
  };
}

async function deliver(input: {
  staffText?: string;
  teacherText?: string;
  teacherClassId?: string;
  photoUrls?: string[];
  extra: Record<string, unknown>;
}) {
  const telegram = await routeTelegramNotify({
    staffText: input.staffText,
    teacherText: input.teacherText,
    teacherClassId: input.teacherClassId,
    photoUrls: input.photoUrls,
  }).catch((err: unknown) => ({
    skipped: false as const,
    sent: [] as string[],
    error: err instanceof Error ? err.message : "Telegram 失敗",
  }));

  const line = input.staffText
    ? await pushLine(input.staffText).catch((err: unknown) => ({
        skipped: false as const,
        error: err instanceof Error ? err.message : "LINE 失敗",
      }))
    : { skipped: true as const };

  const webhook = input.staffText
    ? await pushWebhook({ ...input.extra, text: input.staffText }).catch(
        (err: unknown) => ({
          skipped: false as const,
          error: err instanceof Error ? err.message : "webhook 失敗",
        }),
      )
    : { skipped: true as const };

  return {
    ok: true,
    telegram: channelResult(telegram),
    line: channelResult(line),
    webhook: channelResult(webhook),
  };
}

async function requireAdmin(request: NextRequest) {
  try {
    await requireAdminIfConfigured(request);
  } catch (err) {
    const status =
      err instanceof AuthRequiredError || err instanceof ForbiddenError
        ? err.status
        : 401;
    return NextResponse.json(
      { error: err instanceof Error ? err.message : "需要組長登入" },
      { status },
    );
  }
  return null;
}

/**
 * 領用／改善照／巡察缺失／銷案／可領取 → Telegram（@terry_stock_bot）
 */
export async function POST(request: NextRequest) {
  try {
    const body = (await request.json()) as Body;
    const type: NotifyType | "test" =
      body.test === true || body.test === "test"
        ? "test"
        : body.test === "digest" || body.type === "digest"
          ? "digest"
          : body.type === "inspect_reminder"
            ? "inspect_reminder"
          : body.type === "fix" || (Array.isArray(body.photoUrls) && !body.itemId && !body.type)
            ? "fix"
            : body.type ?? "supply";

    if (type === "test") {
      const denied = await requireAdmin(request);
      if (denied) return denied;
      await ensureTelegramWebhook().catch(() => undefined);
      const text =
        "【嘉華體衛組】Telegram 通知測試成功。\n之後會傳到這裡：領用、打掃回報、巡察缺失、每日 8 點早報、每天 07:30／12:30 巡察提醒。";
      const telegram = await sendTelegramMessage(text).catch((err: unknown) => ({
        skipped: false as const,
        error: err instanceof Error ? err.message : "Telegram 失敗",
      }));
      return NextResponse.json({
        ok: !("error" in telegram) && !telegram.skipped,
        telegram: channelResult(telegram),
      });
    }

    if (type === "digest") {
      const denied = await requireAdmin(request);
      if (denied) return denied;
      const digest = await buildTelegramDigest();
      return NextResponse.json(
        await deliver({
          staffText: digest.text,
          extra: { type: "digest", ...digest },
        }),
      );
    }

    if (type === "inspect_reminder") {
      const denied = await requireAdmin(request);
      if (denied) return denied;
      const text = buildInspectReminderText();
      return NextResponse.json(
        await deliver({
          staffText: text,
          extra: { type: "inspect_reminder" },
        }),
      );
    }

    if (type === "lunch") {
      const kindRaw = String(body.kind ?? "feedback");
      const kindLabel =
        kindRaw === "portion"
          ? "份量"
          : kindRaw === "leftover"
            ? "剩食"
            : kindRaw === "safety"
              ? "食安"
              : "口味";
      const classIdRaw = String(body.classId ?? "").trim();
      const className =
        String(body.className ?? "").trim() ||
        (validClass(classIdRaw) ? displayClassName(classIdRaw) : "未填班級");
      const dish = String(body.dish ?? "").trim().slice(0, 80);
      const dishes = Array.isArray(body.dishes)
        ? body.dishes.map((d) => String(d).trim()).filter(Boolean).slice(0, 12)
        : [];
      const menuDate = String(body.menuDate ?? "").trim().slice(0, 20);
      const reportId = String(body.reportId ?? "").trim().slice(0, 64);
      const note =
        String(body.note ?? "").trim().slice(0, 280) || "導師午餐回報";
      const photoUrls = photoUrlList(body.photoUrls);
      const inbox = `${SITE_ORIGIN}/lunch/inbox`;
      const dishLine =
        dish ||
        (dishes.length > 0 ? dishes.join("、") : "");
      const staffText = [
        `【嘉華午餐｜${kindLabel}】${className}`,
        dishLine ? `菜色：${dishLine}` : null,
        menuDate ? `菜單日：${menuDate}` : null,
        note,
        photoUrls.length ? `${photoUrls.length} 張佐證` : null,
        `回報整理（開會查閱）：${inbox}`,
        reportId ? `紀錄編號：${reportId}` : null,
      ]
        .filter(Boolean)
        .join("\n");
      return NextResponse.json(
        await deliver({
          staffText,
          photoUrls,
          extra: {
            type: "lunch_report",
            classId: classIdRaw,
            className,
            kind: kindRaw,
            dish,
            dishes,
            menuDate,
            reportId,
            note,
            photoUrls,
          },
        }),
      );
    }

    const classId = String(body.classId ?? "");
    if (!validClass(classId)) {
      return NextResponse.json({ error: "資料不正確" }, { status: 400 });
    }
    const className = displayClassName(classId);
    const page = classPageUrl(classId, SITE_ORIGIN);

    if (type === "fix") {
      const authorName = String(body.authorName ?? "導師").trim().slice(0, 40) || "導師";
      const note =
        String(body.note ?? "已打掃完成，請複查。").trim().slice(0, 200) ||
        "已打掃完成，請複查。";
      const photoUrls = photoUrlList(body.photoUrls);
      const staffText = [
        `【嘉華改善回報】${className}（${authorName}）`,
        note,
        `${photoUrls.length} 張佐證`,
        page,
      ].join("\n");
      return NextResponse.json(
        await deliver({
          staffText,
          photoUrls,
          extra: {
            type: "fix_report",
            classId,
            className,
            authorName,
            note,
            photoUrls,
            inspectionId: body.inspectionId ? String(body.inspectionId) : "",
          },
        }),
      );
    }

    if (type === "inspection") {
      const count = Math.max(0, Math.floor(Number(body.deficiencyCount) || 0));
      if (count <= 0) {
        return NextResponse.json({ ok: true, skipped: true, reason: "無缺失不通知" });
      }
      const deadline =
        String(body.deadlineLabel ?? "").trim() ||
        (body.date ? formatFixDeadlineLabel(String(body.date)) : "");
      const summary = String(body.summary ?? "").trim().slice(0, 200);
      const photoUrls = photoUrlList(body.photoUrls);
      const staffText = [
        `【嘉華巡察】${className} 缺失 ${count} 次`,
        deadline ? `請於${deadline}前回報` : "請盡快回報改善",
        summary,
        page,
      ]
        .filter(Boolean)
        .join("\n");
      return NextResponse.json(
        await deliver({
          staffText,
          photoUrls,
          extra: {
            type: "inspection",
            classId,
            className,
            deficiencyCount: count,
            photoUrls,
          },
        }),
      );
    }

    if (type === "fixed" || type === "supply_ready" || type === "supply_rejected") {
      return NextResponse.json({
        ok: true,
        skipped: true,
        reason: "導師不綁定 Telegram，此類通知僅顯示於網頁",
      });
    }

    const itemId = String(body.itemId ?? "");
    const item = supplyItemById(itemId);
    const quantity = Math.max(1, Math.min(99, Math.floor(Number(body.quantity) || 1)));
    const applicantName = String(body.applicantName ?? "導師").trim().slice(0, 40);
    const note = String(body.note ?? "").trim().slice(0, 200);
    if (!item) {
      return NextResponse.json({ error: "申請資料不正確" }, { status: 400 });
    }

    const staffText = [
      `【嘉華領用】${className}（${applicantName}）申請${item.label} ×${quantity}，請至學務處處理。`,
      note ? `留言：${note}` : null,
      `${SITE_ORIGIN}/supply`,
    ]
      .filter(Boolean)
      .join("\n");
    return NextResponse.json(
      await deliver({
        staffText,
        extra: {
          type: "supply_request",
          classId,
          className,
          itemId: item.id,
          itemLabel: item.label,
          quantity,
          applicantName,
          note,
        },
      }),
    );
  } catch (err) {
    console.error("[notify-staff]", err);
    return NextResponse.json(
      { error: err instanceof Error ? err.message : "通知失敗" },
      { status: 500 },
    );
  }
}

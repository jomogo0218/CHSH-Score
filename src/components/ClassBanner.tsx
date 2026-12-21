import type { ClassDoc } from "@/lib/types";

export function ClassBanner({
  classDoc,
  needsFix = false,
}: {
  classDoc: ClassDoc;
  /** 有待改善時班名後顯示紅字閃爍 */
  needsFix?: boolean;
}) {
  return (
    <section className="panel flex items-center gap-2.5 px-2.5 py-2">
      {classDoc.avatar_url ? (
        <div
          className="class-avatar-art h-10 w-10 shrink-0 rounded-lg border border-line bg-cover bg-center bg-panel"
          style={{ backgroundImage: `url(${classDoc.avatar_url})` }}
          aria-hidden
        />
      ) : (
        <div
          className="flex h-10 w-10 shrink-0 items-center justify-center rounded-lg border border-line bg-panel font-[family-name:var(--font-display)] text-base font-extrabold text-mint"
          aria-hidden
        >
          {classDoc.class_name.slice(0, 1)}
        </div>
      )}
      <div className="min-w-0 flex-1">
        <h1 className="flex flex-wrap items-baseline gap-x-1 gap-y-0 font-[family-name:var(--font-display)] text-lg font-extrabold leading-tight sm:text-xl">
          <span className="text-ink">{classDoc.class_name}</span>
          {needsFix ? (
            <span className="blink-please-fix text-[15px] font-extrabold text-[#dc2626] sm:text-lg">
              (請改善)
            </span>
          ) : null}
        </h1>
        <p className="mt-0.5 truncate text-xs text-muted">
          導師 {classDoc.homeroom_teacher}
          {classDoc.motto ? ` · ${classDoc.motto}` : ""}
        </p>
      </div>
    </section>
  );
}

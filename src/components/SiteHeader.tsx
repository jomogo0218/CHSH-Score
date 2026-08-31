"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";
import { useEffect, useState } from "react";
import { logoutAdmin, subscribeAuth } from "@/lib/firebase/auth";
import { isFirebaseConfigured } from "@/lib/firebase/client";
import { fetchUserProfile } from "@/lib/firebase/firestore";
import {
  HeaderClassRoster,
  inspectRouteFromPath,
} from "@/components/HeaderClassRoster";
import { NavMoreMenu } from "@/components/NavMoreMenu";
import { CLASS_ROSTER } from "@/lib/constants";
import { usePinnedClass } from "@/lib/class-pin/use-pinned-class";
import { onSupplyPendingCount } from "@/lib/live/supply-events";
import { onLunchPendingCount } from "@/lib/live/lunch-events";
import { rosterChipLabel } from "@/lib/roster/labels";
import {
  LUNCH_LABEL,
  SITE_NAME,
  SITE_TAGLINE,
  TEACHER_ZONE_LABEL,
} from "@/lib/constants";

type NavLink = { href: string; label: string; badge?: number };

const TEACHER_PRIMARY: NavLink[] = [
  { href: "/", label: TEACHER_ZONE_LABEL },
  { href: "/lunch", label: LUNCH_LABEL },
  { href: "/supply", label: "領用" },
];

const TEACHER_MORE: NavLink[] = [{ href: "/recycle", label: "回收" }];

const STAFF_PRIMARY: NavLink[] = [
  { href: "/", label: TEACHER_ZONE_LABEL },
  { href: "/inspect", label: "巡察" },
  { href: "/lunch/inbox", label: "收件" },
  { href: "/board", label: "看板" },
];

function classIdFromPath(pathname: string): string | null {
  const m = /^\/classes\/([^/]+)/.exec(pathname);
  return m ? decodeURIComponent(m[1]) : null;
}

function rosterButtonLabel(classId: string | undefined): string {
  if (!classId) return "選班";
  const row = CLASS_ROSTER.find((c) => c.class_id === classId);
  if (!row) return "選班";
  return rosterChipLabel(row.class_name, row.grade);
}

export function SiteHeader() {
  const pathname = usePathname() ?? "/";
  const [isAdmin, setIsAdmin] = useState(false);
  const [authReady, setAuthReady] = useState(!isFirebaseConfigured());
  const { classId: pinnedClassId, pin } = usePinnedClass();
  const [pendingSupply, setPendingSupply] = useState(0);
  const [pendingLunch, setPendingLunch] = useState(0);
  const [rosterOpen, setRosterOpen] = useState(false);

  const inspectRoute = inspectRouteFromPath(pathname);
  const rosterClassId =
    inspectRoute.classId ??
    pinnedClassId ??
    classIdFromPath(pathname) ??
    undefined;

  useEffect(() => {
    if (pathname === "/inspect" && !pinnedClassId && !inspectRoute.classId) {
      setRosterOpen(true);
    }
  }, [pathname, pinnedClassId, inspectRoute.classId]);

  useEffect(() => onSupplyPendingCount(setPendingSupply), []);
  useEffect(() => onLunchPendingCount(setPendingLunch), []);

  useEffect(() => {
    if (!isFirebaseConfigured()) {
      setAuthReady(true);
      return;
    }
    return subscribeAuth((user) => {
      if (!user) {
        setIsAdmin(false);
        setAuthReady(true);
        return;
      }
      void fetchUserProfile(user.uid)
        .then((profile) => {
          setIsAdmin(profile?.role === "admin");
        })
        .catch(() => {
          setIsAdmin(false);
        })
        .finally(() => {
          setAuthReady(true);
        });
    });
  }, []);

  const classId = classIdFromPath(pathname);
  const myClassId = pinnedClassId ?? classId;

  const primaryLinks: NavLink[] = isAdmin
    ? STAFF_PRIMARY.map((link) =>
        link.href === "/lunch/inbox"
          ? { ...link, badge: pendingLunch }
          : link,
      )
    : [
        ...TEACHER_PRIMARY,
        ...(myClassId
          ? [{ href: `/classes/${myClassId}`, label: "本班" } satisfies NavLink]
          : []),
      ];

  const moreLinks: NavLink[] = isAdmin
    ? [
        { href: "/recycle", label: "回收" },
        { href: "/supply", label: "領用", badge: pendingSupply },
        { href: "/lunch", label: LUNCH_LABEL },
        { href: "/usage", label: "用量" },
      ]
    : TEACHER_MORE;

  async function onLogout() {
    try {
      await logoutAdmin();
    } catch {
      // ignore
    }
  }

  const showRosterButton = true;

  const rosterContext = {
    selectedId: rosterClassId,
    afterPinPath: inspectRoute.onInspect
      ? (id: string) => `/inspect/${id}`
      : undefined,
  };

  return (
    <header className="site-header sticky top-0 z-40 border-b border-line/70 bg-paper/90 backdrop-blur-md">
      <div className="site-shell flex items-center justify-between gap-2 py-2">
        <Link href="/" className="min-w-0 shrink">
          <span className="block truncate font-[family-name:var(--font-display)] text-base font-bold leading-tight tracking-wide text-mint sm:text-lg">
            {SITE_NAME}
          </span>
          <span className="hidden text-[11px] text-muted sm:block">
            {SITE_TAGLINE}
          </span>
        </Link>
        <nav className="flex shrink-0 items-center gap-1.5 text-xs sm:gap-2 sm:text-sm">
          {primaryLinks.map((link) => {
            const active =
              link.href === "/"
                ? pathname === "/"
                : pathname === link.href || pathname.startsWith(`${link.href}/`);
            return (
              <Link
                key={`${link.href}-${link.label}`}
                href={link.href}
                className={`btn-block btn-nav ${active ? "is-active" : ""}`}
              >
                {link.label}
                {link.badge && link.badge > 0 ? ` ${link.badge}` : ""}
              </Link>
            );
          })}
          {showRosterButton ? (
            <button
              type="button"
              onClick={() => setRosterOpen((v) => !v)}
              className={`btn-block btn-nav max-w-[5.5rem] truncate sm:max-w-none ${
                rosterOpen ? "is-active" : ""
              }`}
              aria-expanded={rosterOpen}
              title={
                rosterClassId
                  ? `${CLASS_ROSTER.find((c) => c.class_id === rosterClassId)?.class_name ?? rosterClassId}｜點擊換班`
                  : "選擇班級"
              }
            >
              {rosterButtonLabel(rosterClassId)}
            </button>
          ) : null}
          <NavMoreMenu
            pathname={pathname}
            items={moreLinks}
            showLogout={authReady && isAdmin}
            onLogout={() => void onLogout()}
            showLogin={authReady && !isAdmin}
          />
        </nav>
      </div>
      <HeaderClassRoster
        open={rosterOpen}
        onClose={() => setRosterOpen(false)}
        context={rosterContext}
        onPinClass={pin}
      />
    </header>
  );
}

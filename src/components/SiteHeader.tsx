"use client";

import Link from "next/link";
import { usePathname, useRouter } from "next/navigation";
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
import {
  LUNCH_LABEL,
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
  { href: "/lunch/inbox", label: "回報" },
  { href: "/board", label: "複查" },
];

function classIdFromPath(pathname: string): string | null {
  const m = /^\/classes\/([^/]+)/.exec(pathname);
  return m ? decodeURIComponent(m[1]) : null;
}

export function SiteHeader() {
  const pathname = usePathname() ?? "/";
  const router = useRouter();
  const [isAdmin, setIsAdmin] = useState(false);
  const [authReady, setAuthReady] = useState(!isFirebaseConfigured());
  const { classId: pinnedClassId, pin } = usePinnedClass();
  const [pendingSupply, setPendingSupply] = useState(0);
  const [pendingLunch, setPendingLunch] = useState(0);
  const [rosterState, setRosterState] = useState<{ path: string; open: boolean } | null>(null);

  const inspectRoute = inspectRouteFromPath(pathname);
  const rosterClassId =
    inspectRoute.classId ??
    pinnedClassId ??
    classIdFromPath(pathname) ??
    undefined;

  // 切頁自動收合：開合狀態綁 pathname，換頁即回到預設（巡察未選班時自動展開）
  const rosterOpen =
    rosterState?.path === pathname
      ? rosterState.open
      : pathname === "/inspect" && !pinnedClassId && !inspectRoute.classId;
  const setRosterOpen = (open: boolean) =>
    setRosterState({ path: pathname, open });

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

  useEffect(() => {
    const hrefs = [
      ...(isAdmin ? STAFF_PRIMARY : TEACHER_PRIMARY).map((l) => l.href),
      ...(isAdmin
        ? ["/recycle", "/supply", "/lunch", "/usage"]
        : TEACHER_MORE.map((l) => l.href)),
      ...(myClassId ? [`/classes/${myClassId}`] : []),
    ];
    for (const href of new Set(hrefs)) {
      try {
        router.prefetch(href);
      } catch {
        // ignore
      }
    }
  }, [isAdmin, myClassId, router]);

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
      <div className="site-shell py-2">
        <nav className="flex w-full items-stretch gap-1 sm:gap-1.5">
          {primaryLinks.map((link) => {
            const active =
              link.href === "/"
                ? pathname === "/"
                : pathname === link.href || pathname.startsWith(`${link.href}/`);
            return (
              <Link
                key={`${link.href}-${link.label}`}
                href={link.href}
                prefetch
                className={`btn-block btn-nav min-w-0 flex-1 px-0.5 ${active ? "is-active" : ""}`}
              >
                {link.label}
                {link.badge && link.badge > 0 ? ` ${link.badge}` : ""}
              </Link>
            );
          })}
          {showRosterButton ? (
            <button
              type="button"
              onClick={() => setRosterOpen(!rosterOpen)}
              className={`btn-block btn-nav min-w-0 flex-1 px-0.5 ${
                rosterOpen ? "is-active" : ""
              }`}
              aria-expanded={rosterOpen}
              title={
                rosterClassId
                  ? `${CLASS_ROSTER.find((c) => c.class_id === rosterClassId)?.class_name ?? rosterClassId}｜點擊換班`
                  : "選擇班級"
              }
            >
              選班
            </button>
          ) : null}
          <NavMoreMenu
            pathname={pathname}
            items={moreLinks}
            showLogout={authReady && isAdmin}
            onLogout={() => void onLogout()}
            showLogin={authReady && !isAdmin}
            equalWidth
            onOpenChange={(open) => { if (open) setRosterOpen(false); }}
          />
        </nav>
      </div>
      <HeaderClassRoster
        open={rosterOpen}
        onClose={() => setRosterOpen(false)}
        context={rosterContext}
        onPinClass={pin}
        skipConfirm={isAdmin}
      />
    </header>
  );
}

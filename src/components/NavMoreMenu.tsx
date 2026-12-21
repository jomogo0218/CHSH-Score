"use client";

import Link from "next/link";
import { useCallback, useEffect, useRef, useState } from "react";
import { ThemeSwitcher } from "@/components/ThemeSwitcher";

export type NavMoreItem = {
  href: string;
  label: string;
  badge?: number;
};

type Props = {
  pathname: string;
  items: NavMoreItem[];
  showLogout?: boolean;
  onLogout?: () => void;
  showLogin?: boolean;
  /** 導覽列等寬時包一層 flex-1 */
  equalWidth?: boolean;
  onOpenChange?: (open: boolean) => void;
};

export function NavMoreMenu({
  pathname,
  items,
  showLogout,
  onLogout,
  showLogin,
  equalWidth = false,
  onOpenChange,
}: Props) {
  const [openState, setOpenState] = useState<{ path: string; open: boolean } | null>(null);
  const open = openState?.path === pathname ? openState.open : false;
  const setOpen = useCallback((next: boolean) => setOpenState({ path: pathname, open: next }), [pathname]);
  const rootRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!open) return;
    function onPointer(event: MouseEvent) {
      if (!rootRef.current?.contains(event.target as Node)) setOpen(false);
    }
    function onKey(event: KeyboardEvent) {
      if (event.key === "Escape") setOpen(false);
    }
    document.addEventListener("mousedown", onPointer);
    document.addEventListener("keydown", onKey);
    return () => {
      document.removeEventListener("mousedown", onPointer);
      document.removeEventListener("keydown", onKey);
    };
  }, [open, setOpen]);

  if (items.length === 0 && !showLogout && !showLogin) return null;

  return (
    <div
      ref={rootRef}
      className={`relative ${equalWidth ? "min-w-0 flex-1" : ""}`}
    >
      <button
        type="button"
        aria-expanded={open}
        aria-haspopup="menu"
        onClick={() => { const next = !open; setOpen(next); onOpenChange?.(next); }}
        className={`btn-block btn-nav ${equalWidth ? "w-full px-0.5" : ""} ${open ? "is-active" : ""}`}
      >
        更多
      </button>
      {open ? (
        <div
          role="menu"
          className="absolute right-0 z-50 mt-2 w-[min(14rem,calc(100vw-2rem))] rounded-lg border border-line bg-paper p-2 shadow-md"
        >
          <div className="flex flex-col gap-1">
            {items.map((item) => {
              const active =
                pathname === item.href ||
                pathname.startsWith(`${item.href}/`);
              return (
                <Link
                  key={item.href}
                  href={item.href}
                  prefetch
                  role="menuitem"
                  onClick={() => setOpen(false)}
                  className={`btn-block btn-nav w-full justify-start px-2.5 py-2 text-sm ${
                    active ? "is-active" : ""
                  }`}
                >
                  {item.label}
                  {item.badge && item.badge > 0 ? ` ${item.badge}` : ""}
                </Link>
              );
            })}
            {showLogin ? (
              <Link
                href="/login"
                role="menuitem"
                onClick={() => setOpen(false)}
                className="btn-block btn-nav w-full justify-start px-2.5 py-2 text-sm"
              >
                組長登入
              </Link>
            ) : null}
            {showLogout ? (
              <button
                type="button"
                role="menuitem"
                onClick={() => {
                  setOpen(false);
                  onLogout?.();
                }}
                className="btn-block btn-nav w-full justify-start px-2.5 py-2 text-sm"
              >
                登出
              </button>
            ) : null}
          </div>
          <ThemeSwitcher inline />
        </div>
      ) : null}
    </div>
  );
}

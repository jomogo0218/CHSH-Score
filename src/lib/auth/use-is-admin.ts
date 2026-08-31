"use client";

import { useEffect, useState } from "react";
import { subscribeAuth } from "@/lib/firebase/auth";
import { isFirebaseConfigured } from "@/lib/firebase/client";
import { fetchUserProfile } from "@/lib/firebase/firestore";

/** 目前是否為已登入組長（admin） */
export function useIsAdmin(): { ready: boolean; isAdmin: boolean } {
  const [ready, setReady] = useState(!isFirebaseConfigured());
  const [isAdmin, setIsAdmin] = useState(false);

  useEffect(() => {
    if (!isFirebaseConfigured()) {
      setReady(true);
      setIsAdmin(false);
      return;
    }
    return subscribeAuth((user) => {
      if (!user) {
        setIsAdmin(false);
        setReady(true);
        return;
      }
      setReady(false);
      void fetchUserProfile(user.uid)
        .then((profile) => setIsAdmin(profile?.role === "admin"))
        .catch(() => setIsAdmin(false))
        .finally(() => setReady(true));
    });
  }, []);

  return { ready, isAdmin };
}

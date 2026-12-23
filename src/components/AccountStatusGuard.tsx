"use client";

import { createContext, useContext, useEffect, useState, type ReactNode } from "react";
import { navigationRole, type AccountRole } from "@/lib/role-access";
import { onIdTokenChanged, signOut, User } from "firebase/auth";
import { auth } from "@/lib/firebase-auth";
import { rememberSessionNotice, type SessionNotice } from "@/lib/session-notice";

// Firebase refreshes ID tokens automatically, so a token's `exp` cannot be
// used as a session deadline. `authTime` remains tied to the original sign-in.
const SESSION_MAX_AGE_MS = 8 * 60 * 60 * 1000;

// undefined = restoring auth, null = public navigation.
const NavigationRole = createContext<AccountRole | null | undefined>(undefined);
export function useNavigationRole() { return useContext(NavigationRole); }

export default function AccountStatusGuard({ children }: { children: ReactNode }) {
  const [role, setRole] = useState<AccountRole | null>();
  useEffect(() => {
    let stopUserDocument = () => {};
    let expiryTimer: number | undefined;
    let endingSession = false;
    let tokenCheck = 0;
    let disposed = false;

    const clearExpiryTimer = () => {
      if (expiryTimer !== undefined) {
        window.clearTimeout(expiryTimer);
        expiryTimer = undefined;
      }
    };

    const isCurrentCheck = (user: User, check: number) =>
      !disposed && check === tokenCheck && auth.currentUser === user;

    const endSession = async (user: User, check: number, reason: SessionNotice) => {
      if (!isCurrentCheck(user, check) || endingSession) return;
      endingSession = true;
      clearExpiryTimer();
      stopUserDocument();
      stopUserDocument = () => {};
      try {
        await signOut(auth);
      } catch (error) {
        console.error("Unable to end the session:", error);
      } finally {
        endingSession = false;
      }
      if (disposed || (auth.currentUser && auth.currentUser !== user)) return;
      try {
        rememberSessionNotice(window.sessionStorage, reason);
      } catch {
        // Restricted browser storage must not prevent sign-in.
      }
      window.location.replace("/login");
    };

    const scheduleSessionExpiry = async (user: User, check: number) => {
      try {
        const tokenResult = await user.getIdTokenResult();
        const authenticatedAt = Date.parse(tokenResult.authTime);
        const remaining = authenticatedAt + SESSION_MAX_AGE_MS - Date.now();

        if (!isCurrentCheck(user, check)) return;
        if (!Number.isFinite(authenticatedAt) || remaining <= 0) {
          const reason = Number.isFinite(authenticatedAt) ? "session-expired" : "session-unverified";
          void endSession(user, check, reason);
          return;
        }

        expiryTimer = window.setTimeout(() => {
          void endSession(user, check, "session-expired");
        }, remaining);
      } catch (error) {
        if (!isCurrentCheck(user, check)) return;
        console.error("Unable to verify the session lifetime:", error);
        void endSession(user, check, "session-unverified");
      }
    };

    const stopAuthentication = onIdTokenChanged(auth, (user) => {
      const check = ++tokenCheck;
      clearExpiryTimer();
      stopUserDocument();
      stopUserDocument = () => {};
      if (disposed) return;
      setRole(user ? undefined : null);
      if (!user) return;

      void scheduleSessionExpiry(user, check);

      void import("@/lib/account-document").then(({ accountDocument, onSnapshot }) => {
        if (!isCurrentCheck(user, check) || endingSession) return;
        stopUserDocument = onSnapshot(accountDocument(user.uid), { includeMetadataChanges: true }, async (snapshot) => {
          if (!isCurrentCheck(user, check) || endingSession) return;
          if (snapshot.metadata.fromCache && !snapshot.exists()) return;
          const account = snapshot.data();
          setRole(navigationRole(account));
          if (account?.accountStatus !== "inactive") return;
          try {
            await signOut(auth);
          } finally {
            window.location.replace("/login?reason=deactivated");
          }
        }, (error) => {
          if (isCurrentCheck(user, check)) setRole(null);
          console.error("Unable to monitor account status:", error);
        });
      }).catch(() => void endSession(user, check, "session-unverified"));
    });

    return () => {
      disposed = true;
      clearExpiryTimer();
      stopUserDocument();
      stopAuthentication();
    };
  }, []);

  return <NavigationRole.Provider value={role}>{children}</NavigationRole.Provider>;
}

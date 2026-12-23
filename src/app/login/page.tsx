"use client";

import { useEffect, useRef, useState } from "react";
import { useRouter } from "next/navigation";
import Link from "next/link";
import {
  sendPasswordResetEmail,
  signInWithEmailAndPassword,
  signOut,
} from "firebase/auth";
import { auth } from "@/lib/firebase-auth";
import { useNavigationRole } from "@/components/AccountStatusGuard";
import { afterLogin } from "@/lib/role-access";
import HomeLink from "@/components/HomeLink";
import AppLogo from "@/components/AppLogo";
import { consumeSessionNotice } from "@/lib/session-notice";
import AuthBackdrop from "@/components/AuthBackdrop";
import { ThemeToggle } from "@/components/ThemeController";
import { Eye, EyeOff } from "lucide-react";

export default function LoginPage() {
  const router = useRouter();
  const role = useNavigationRole();
  const signingIn = useRef(false);
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [showPassword, setShowPassword] = useState(false);
  const [loading, setLoading] = useState(false);
  const [resettingPassword, setResettingPassword] = useState(false);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const [sessionMessage, setSessionMessage] = useState("");

  useEffect(() => {
    // Defer consumption until the Effect survives the development remount.
    const timer = window.setTimeout(() => {
      const reason = new URLSearchParams(window.location.search).get("reason");
      if (reason === "deactivated") {
        setError("This account has been deactivated. Contact an administrator if you believe this is a mistake.");
        return;
      }
      try {
        const sessionNotice = consumeSessionNotice(window.sessionStorage);
        if (sessionNotice === "session-expired") {
          setSessionMessage("Your session expired after eight hours. Please sign in again.");
        } else if (sessionNotice === "session-unverified") {
          setSessionMessage("We couldn’t verify your previous session. Please sign in again.");
        }
      } catch {
        // Sign-in is still available when browser storage is restricted.
      }
    }, 0);
    return () => window.clearTimeout(timer);
  }, []);

  useEffect(() => {
    if (role && !signingIn.current && !new URLSearchParams(window.location.search).has("reason")) {
      router.replace(afterLogin(role, window.location.search));
    }
  }, [role, router]);

  const login = async () => {
    if (signingIn.current) return;
    setError("");
    setNotice("");
    setSessionMessage("");

    if (!email.trim()) {
      setError("Enter your email address.");
      return;
    }
    if (!password) {
      setError("Enter your password.");
      return;
    }

    let redirecting = false;
    try {
      signingIn.current = true;
      setLoading(true);

      const userCredential =
        await signInWithEmailAndPassword(
          auth,
          email.trim(),
          password
        );

      const user = userCredential.user;

      const { getDoc, accountDocument } = await import("@/lib/account-document");
      const userDoc = await getDoc(accountDocument(user.uid));

      const userData = userDoc.data();

      if (userData?.accountStatus === "inactive") {
        await signOut(auth);
        setError("This account has been deactivated. Contact an administrator if you believe this is a mistake.");
        return;
      }

      const destination = afterLogin(userData?.role, window.location.search);
      if (destination.startsWith("/login")) {
        await signOut(auth);
        setError("Could not verify your account. Please try again.");
        return;
      }
      router.replace(destination);
      // The profile listener can resolve before navigation commits.
      // Keep this submission in charge of the redirect until unmount.
      redirecting = true;
    } catch (error: unknown) {
      const code = typeof error === "object" && error && "code" in error ? String(error.code) : "";
      setError(
        code === "auth/invalid-credential" || code === "auth/user-not-found" || code === "auth/wrong-password"
          ? "The email or password is incorrect."
          : code === "auth/too-many-requests"
            ? "Too many attempts. Please wait a moment and try again."
            : code === "auth/network-request-failed"
              ? "We could not connect. Check your internet connection and try again."
              : "We could not sign you in. Please try again."
      );
    } finally {
      if (!redirecting) {
        signingIn.current = false;
        setLoading(false);
      }
    }
  };

  const resetPassword = async () => {
    setError("");
    setNotice("");
    setSessionMessage("");
    if (!email.trim()) {
      setError("Enter your email address first, then select “Forgot password?”.");
      return;
    }
    try {
      setResettingPassword(true);
      await sendPasswordResetEmail(auth, email.trim());
      setNotice("Password reset instructions were sent to your email.");
    } catch {
      setError("We could not send the reset email. Check the address and try again.");
    } finally {
      setResettingPassword(false);
    }
  };

  return (
    <div className="auth-layout">
      <AuthBackdrop showTour />
      <main className="auth-main">
        <div className="auth-topline"><HomeLink className="auth-mobile-brand"><AppLogo className="h-10 w-10 object-contain" alt="" /><span>LiBot</span></HomeLink><ThemeToggle /></div>
        <div className="auth-form-wrap">
          <h1 className="auth-title">Sign in to LiBot</h1>
          <p className="mb-5 mt-2 text-slate-600 sm:mb-8 sm:mt-3">Access your account to continue.</p>

          {sessionMessage && <p role="status" className="mb-6 rounded-xl border border-slate-200 bg-slate-50 px-4 py-3 text-sm leading-relaxed text-slate-700">{sessionMessage}</p>}
          {error && <p id="login-error" role="alert" className="mb-6 rounded-xl border border-red-100 bg-red-50 px-4 py-3 text-sm leading-relaxed text-red-700">{error}</p>}
          {notice && <p role="status" className="mb-6 rounded-xl border border-emerald-100 bg-emerald-50 px-4 py-3 text-sm leading-relaxed text-emerald-700">{notice}</p>}

          <form className="space-y-4 sm:space-y-6" onSubmit={(event) => { event.preventDefault(); void login(); }} aria-busy={loading}>
            <div>
              <label htmlFor="email" className="mb-2 block text-sm font-medium text-slate-800">Email address</label>
              <input
                id="email"
                type="email"
                name="email"
                autoComplete="email"
                autoCapitalize="none"
                spellCheck={false}
                required
                aria-describedby={error ? "login-error" : undefined}
                placeholder="you@example.com"
                value={email}
                onChange={(event) => setEmail(event.target.value)}
                disabled={loading || resettingPassword}
                className="h-13 w-full rounded-xl border border-slate-200 bg-slate-50 px-4 text-slate-900 placeholder:text-slate-400 focus:border-slate-600 focus:bg-white focus:outline-none focus:ring-4 focus:ring-slate-100 disabled:cursor-not-allowed disabled:opacity-50"
              />
            </div>
            <div>
              <div className="mb-2 flex items-center justify-between gap-3">
                <label htmlFor="password" className="block text-sm font-medium text-slate-800">Password</label>
                <button type="button" onClick={() => void resetPassword()} disabled={loading || resettingPassword} className="text-sm font-medium text-blue-700 hover:underline disabled:opacity-50">
                  {resettingPassword ? "Sending…" : "Forgot password?"}
                </button>
              </div>
              <div className="relative">
                <input
                  id="password"
                  type={showPassword ? "text" : "password"}
                  name="password"
                  autoComplete="current-password"
                  required
                  aria-describedby={error ? "login-error" : undefined}
                  placeholder="Enter your password"
                  value={password}
                  onChange={(event) => setPassword(event.target.value)}
                  disabled={loading}
                  className="h-13 w-full rounded-xl border border-slate-200 bg-slate-50 pl-4 pr-14 text-slate-900 placeholder:text-slate-400 focus:border-slate-600 focus:bg-white focus:outline-none focus:ring-4 focus:ring-slate-100 disabled:cursor-not-allowed disabled:opacity-50"
                />
                <button
                  type="button"
                  onClick={() => setShowPassword((visible) => !visible)}
                  disabled={loading}
                  aria-label={showPassword ? "Hide password" : "Show password"}
                  aria-pressed={showPassword}
                  className="absolute right-1 top-1/2 flex h-11 w-11 -translate-y-1/2 items-center justify-center text-slate-400 hover:text-slate-600 disabled:cursor-not-allowed"
                >
                  {showPassword ? <EyeOff size={16} aria-hidden="true" /> : <Eye size={16} aria-hidden="true" />}
                </button>
              </div>
            </div>
            <button type="submit" disabled={loading || resettingPassword} className="ui-button ui-button-primary h-13 w-full text-base">
              {loading ? "Signing in…" : "Sign in"}
            </button>
          </form>
          <div className="mt-8 border-t border-slate-100 pt-7 text-center">
            <p className="text-sm text-slate-600">
              New to LiBot? <Link prefetch={false} href="/register/choose" onClick={(event) => {
                if (new URLSearchParams(window.location.search).get("study") === "1") {
                  event.preventDefault();
                  router.push("/register?role=buyer&study=1");
                }
              }} className="font-semibold text-slate-900 hover:underline">Create an account</Link>
            </p>
            <Link prefetch={false} href="/install" className="mt-5 inline-block text-xs text-slate-500 hover:underline">Install LiBot</Link>
          </div>
        </div>
      </main>
    </div>
  );
}

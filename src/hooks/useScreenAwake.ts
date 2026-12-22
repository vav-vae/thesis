"use client";

import { useEffect } from "react";

// A best-effort enhancement. Low battery, browser policy or a hidden tab
// may prevent the lock. Camera and generation must still work in that case.
export function useScreenAwake(active: boolean) {
  useEffect(() => {
    if (!active || !navigator.wakeLock) return;
    let current: WakeLockSentinel | undefined;
    let disposed = false;
    let pending = false;

    const sync = async () => {
      if (disposed || document.visibilityState !== "visible" || pending ||
          (current && !current.released)) return;
      pending = true;
      try {
        const lock = await navigator.wakeLock.request("screen");
        if (disposed || document.visibilityState !== "visible") await lock.release();
        else current = lock;
      } catch {
        // Use the existing keep-awake instructions when unavailable.
      } finally {
        pending = false;
      }
    };

    void sync();
    document.addEventListener("visibilitychange", sync);
    return () => {
      disposed = true;
      document.removeEventListener("visibilitychange", sync);
      void current?.release().catch(() => {});
    };
  }, [active]);
}

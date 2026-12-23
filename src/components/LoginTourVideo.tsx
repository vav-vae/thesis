"use client";

import { useEffect, useState } from "react";

export default function LoginTourVideo() {
  const [enabled, setEnabled] = useState(false);
  const [failed, setFailed] = useState(false);

  useEffect(() => {
    const query = window.matchMedia("(min-width: 1024px) and (prefers-reduced-motion: no-preference)");
    const connection = (navigator as Navigator & { connection?: EventTarget & { saveData?: boolean } }).connection;
    const sync = () => setEnabled(document.readyState === "complete" && query.matches && !connection?.saveData);
    window.addEventListener("load", sync, { once: true });
    sync();
    query.addEventListener("change", sync);
    connection?.addEventListener("change", sync);
    return () => {
      window.removeEventListener("load", sync);
      query.removeEventListener("change", sync);
      connection?.removeEventListener("change", sync);
    };
  }, []);

  if (!enabled || failed) return null;

  return (
    <video
      className="auth-tour-video"
      src="/new-backround.mp4"
      autoPlay
      muted
      loop
      playsInline
      aria-hidden="true"
      onError={() => setFailed(true)}
    />
  );
}

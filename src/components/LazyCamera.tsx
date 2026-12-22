"use client";

import dynamic from "next/dynamic";

const LazyCamera = dynamic(() => import("./PhoneCameraCapture"), {
  ssr: false,
  loading: () => <div role="status" className="fixed inset-0 z-[100] grid place-items-center bg-slate-950 text-white">Opening camera…</div>,
});

export default LazyCamera;

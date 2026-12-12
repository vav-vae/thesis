"use client";

import { useEffect, useRef, useState } from "react";
import { panoramaImageHref } from "@/lib/panorama-image-link";

type PanoramaStatus = "loading" | "slow" | "ready" | "error";
type PanoramaViewerProps = {
  panorama: string;
  caption?: string;
  fullScreen?: boolean;
  flush?: boolean;
  inspectImage?: boolean;
};

export default function PanoramaViewer({ panorama, caption, fullScreen = false, flush = false, inspectImage = false }: PanoramaViewerProps) {
  const containerRef = useRef<HTMLDivElement>(null);
  const [attempt, setAttempt] = useState(0);
  const [load, setLoad] = useState<{ panorama: string; attempt: number; status: PanoramaStatus } | null>(null);
  const imageHref = panoramaImageHref(panorama);
  const status = load?.panorama === panorama && load.attempt === attempt ? load.status : "loading";

  useEffect(() => {
    const container = containerRef.current;
    if (!container) return;

    let viewer: import("marzipano").Viewer | undefined;
    let textures: import("marzipano").TextureStore | undefined;
    let resizeObserver: ResizeObserver | undefined;
    let cancelled = false;
    const updateStatus = (status: PanoramaStatus) => {
      if (!cancelled) setLoad({ panorama, attempt, status });
    };
    const slowTimer = window.setTimeout(() => updateStatus("slow"), 15_000);
    const onLoaded = () => {
      window.clearTimeout(slowTimer);
      updateStatus("ready");
    };
    const onError = () => {
      window.clearTimeout(slowTimer);
      updateStatus("error");
    };

    void import("marzipano").then((Marzipano) => {
      if (cancelled) return;
      viewer = new Marzipano.Viewer(container);
      if (typeof ResizeObserver !== "undefined") {
        resizeObserver = new ResizeObserver(() => viewer?.updateSize());
        resizeObserver.observe(container);
      }
      const source = Marzipano.ImageUrlSource.fromString(panorama);
      const geometry = new Marzipano.EquirectGeometry([{ width: 4096 }]);
      const limiter = Marzipano.RectilinearView.limit.traditional(4096, (100 * Math.PI) / 180);
      const view = new Marzipano.RectilinearView({ yaw: 0, pitch: 0, fov: (85 * Math.PI) / 180 }, limiter);
      const scene = viewer.createScene({ source, geometry, view });

      // An active scene may still be blank until its texture is loaded.
      textures = scene.layer().textureStore();
      textures.addEventListener("textureLoad", onLoaded);
      textures.addEventListener("textureError", onError);
      scene.switchTo({ transitionDuration: 0 });
    }).catch(onError);

    return () => {
      cancelled = true;
      window.clearTimeout(slowTimer);
      textures?.removeEventListener("textureLoad", onLoaded);
      textures?.removeEventListener("textureError", onError);
      resizeObserver?.disconnect();
      viewer?.destroy();
    };
  }, [panorama, attempt]);

  return (
    <figure className={fullScreen ? "h-full" : undefined}>
      <div className={`relative isolate w-full overflow-hidden bg-slate-950 ${fullScreen ? `h-full ${flush ? "" : "rounded-xl"}` : "h-[28rem] rounded-2xl"}`}>
        <div ref={containerRef} role="img" aria-label={caption || "Interactive panorama"} aria-busy={status === "loading" || status === "slow"} className="absolute inset-0 cursor-grab active:cursor-grabbing" />
        {status !== "ready" && (
          <div className="absolute inset-0 z-10 flex items-center justify-center bg-slate-950 px-5 text-center text-white">
            <div>
              <div role="status">
                {(status === "loading" || status === "slow") && <span aria-hidden="true" className="mx-auto mb-3 block h-7 w-7 rounded-full border-2 border-white/35 border-t-white motion-safe:animate-spin" />}
                <p className="text-sm font-semibold">
                  {status === "error" ? "Couldn’t open the interactive view." : status === "slow" ? "This panorama is taking longer than expected." : "Loading panorama…"}
                </p>
              </div>
              {(status === "slow" || status === "error") && (
                <div className="mt-3 flex flex-wrap justify-center gap-2">
                  <button type="button" onClick={() => setAttempt((current) => current + 1)} className="min-h-11 rounded-lg border border-white/60 px-4 text-sm font-semibold hover:bg-white/10 focus-visible:outline-2 focus-visible:outline-teal-300">
                    Try again
                  </button>
                  {imageHref && <a href={imageHref} target="_blank" rel="noopener noreferrer" className="inline-flex min-h-11 items-center rounded-lg bg-white px-4 text-sm font-semibold text-slate-900 focus-visible:outline-2 focus-visible:outline-teal-300">Open image instead</a>}
                </div>
              )}
            </div>
          </div>
        )}
      </div>
      {!fullScreen && (caption || (inspectImage && imageHref)) && (
        <figcaption className="mt-2 flex flex-wrap items-center justify-center gap-x-3 gap-y-1 text-center text-xs text-slate-500">
          {caption && <span>{caption}{status === "ready" ? " · Drag to look around" : ""}</span>}
          {inspectImage && imageHref && <a href={imageHref} target="_blank" rel="noopener noreferrer" className="inline-flex min-h-8 items-center font-semibold text-blue-700 underline">Inspect full stitched image</a>}
        </figcaption>
      )}
    </figure>
  );
}

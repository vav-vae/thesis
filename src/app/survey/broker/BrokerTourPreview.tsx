"use client";

import { useState } from "react";
import PanoramaViewer from "@/components/PanoramaViewer";

export default function BrokerTourPreview() {
  const [open, setOpen] = useState(false);
  return (
    <section aria-labelledby="sample-property" className="rounded-2xl border border-slate-400/30 p-4 sm:p-6">
      <h2 id="sample-property" className="text-xl font-semibold">Jaro Sample Apartment</h2>
      <div className="mt-4 flex flex-wrap items-center justify-between gap-4">
        <div>
          <h3 className="font-medium">Living room</h3>
          <p className="text-sm">Interactive 360° sample</p>
        </div>
        <button
          type="button"
          aria-expanded={open}
          aria-controls="broker-tour-preview"
          onClick={() => setOpen((value) => !value)}
          className="min-h-11 rounded-xl bg-blue-700 px-5 py-2 text-sm font-semibold text-white hover:bg-blue-800 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-blue-600"
        >
          {open ? "Close preview" : "Preview"}
        </button>
      </div>
      <div id="broker-tour-preview" hidden={!open} className="mt-5">
        {open && <PanoramaViewer panorama="/survey/living-room.jpg" caption="Jaro Sample Apartment · Living room" />}
      </div>
    </section>
  );
}

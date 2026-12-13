"use client";

import { ChevronDown, ChevronUp } from "lucide-react";

export default function OfferAmountInput({ value, onChange }: { value: string; onChange: (value: string) => void }) {
  // Keep centavo precision for typed offers without snapping to a ₱500 grid.
  const cents = Math.round(Number(value) * 100);
  const increment = 500 * 100;
  const adjust = (direction: 1 | -1) => {
    const next = cents + direction * increment;
    if (Number.isSafeInteger(next) && next > 0) onChange(String(next / 100));
  };

  return (
    <div>
      <label htmlFor="offer-amount" className="block text-sm font-semibold text-slate-700">Offer amount (₱)</label>
      <div className="relative mt-2">
        <input
          id="offer-amount" required type="number" min="0.01" step="0.01" inputMode="decimal"
          value={value} onChange={event => onChange(event.target.value)}
          onKeyDown={event => {
            if (event.key !== "ArrowUp" && event.key !== "ArrowDown") return;
            event.preventDefault();
            adjust(event.key === "ArrowUp" ? 1 : -1);
          }}
          className="h-12 w-full rounded-xl border border-slate-200 pl-4 pr-12 text-sm font-normal outline-none focus:border-slate-400 [appearance:textfield] [&::-webkit-inner-spin-button]:appearance-none [&::-webkit-outer-spin-button]:appearance-none"
        />
        <div className="absolute inset-y-0 right-1 grid w-10 grid-rows-2 text-slate-600">
          <button type="button" aria-label="Increase offer by ₱500" onClick={() => adjust(1)}
            className="grid place-items-center rounded-lg hover:bg-slate-100"><ChevronUp size={17} /></button>
          <button type="button" aria-label="Decrease offer by ₱500" onClick={() => adjust(-1)} disabled={cents <= increment}
            className="grid place-items-center rounded-lg hover:bg-slate-100 disabled:opacity-30"><ChevronDown size={17} /></button>
        </div>
      </div>
    </div>
  );
}

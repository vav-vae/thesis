import { parsePriceBasis, priceBasisOptions, type PriceBasis } from "@/lib/property-price-basis";

export default function PriceBasisField({ value, onChange }: { value: PriceBasis | ""; onChange: (value: PriceBasis | "") => void }) {
  return (
    <label className="block text-sm font-semibold text-slate-700">
      Price basis
      <select value={value} onChange={(event) => onChange(parsePriceBasis(event.target.value))} className="mt-2 block h-11 w-full rounded-xl border border-slate-200 bg-white px-4 font-normal text-slate-900 outline-none focus:border-slate-400">
        <option value="">Not specified</option>
        {priceBasisOptions.map(({ value: option, label }) => <option key={option} value={option}>{label}</option>)}
      </select>
    </label>
  );
}

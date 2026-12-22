"use client";

import { useState } from "react";
import OfferAmountInput from "@/components/OfferAmountInput";
import PanoramaViewer from "@/components/PanoramaViewer";

export const groups = ["Prospective property buyer", "Real estate broker", "IT expert", "BSCS faculty member"] as const;
export type Group = typeof groups[number] | "";

const extra = [
  ["Favorites", "favorites"], ["Profile", "profile"], ["Negotiations", "negotiations"], ["Calendar", "calendar"],
];
const link = "inline-flex min-h-11 items-center font-semibold text-[#126354] underline underline-offset-4";

const action = "inline-flex items-center justify-center rounded-full bg-[#126354] px-5 py-3 text-sm font-semibold text-white disabled:opacity-50";
const input = "mt-1 block min-h-12 w-full min-w-0 rounded-xl border border-slate-300 bg-white px-3 text-base";
const card = "my-4 rounded-2xl border border-[#d4e1dc] bg-white p-4 sm:p-6";
const money = (amount: number) => amount.toLocaleString("en-PH", { style: "currency", currency: "PHP" });

export function Explore({ group, choose }: { group: Group; choose: (value: Group) => void }) {
  return <>
    <h1 className="text-3xl font-semibold tracking-tight">Explore a property</h1>
    <div className={card}>
      <label className="block font-semibold">Your survey group (optional)
        <select className={input} value={group} onChange={e => choose(e.target.value as Group)}>
          <option value="">General walkthrough</option>
          {groups.map(name => <option key={name}>{name}</option>)}
        </select>
      </label>
      <p className="mt-2 text-sm">This only changes suggested tasks. Everyone can try live capture.</p>
      <ol className="my-5 list-decimal space-y-2 pl-5 leading-6">
        <li>Search by location or price. Open a listing with a 360° tour.</li>
        <li>Drag to look around. {group === "Real estate broker" ? "Check how the photos and asking price appear to buyers."
          : group === "IT expert" ? "Try switching rooms and check how quickly the viewer responds."
          : group === "BSCS faculty member" ? "Check whether the navigation and room labels are clear."
          : "Tap the heart to save a favorite. Tap again to remove it."}</li>
        <li>Return to this tab for live capture.</li>
      </ol>
      <a href="/buyer/properties" target="_blank" rel="noopener noreferrer" className={action}>Browse properties ↗</a>
      <p className="mt-3 text-sm leading-5">These are real listings. Favorites are saved to your account. Use step 3 for offers and visits.</p>
      <details className="mt-4 border-t border-[#d4e1dc] pt-3">
        <summary className="cursor-pointer py-2 font-semibold">More buyer tools (optional)</summary>
        <p className="text-sm">Compare two listings on the properties page or explore your account.</p>
        <div className="flex flex-wrap gap-x-5 text-sm">{extra.map(([label, path]) =>
          <a key={path} href={"/buyer/" + path} target="_blank" rel="noopener noreferrer" className={link}>{label} ↗</a>)}</div>
      </details>
    </div>
  </>;
}

export default function SurveyTasks({ group, visible, finish }: { group: Group; visible: boolean; finish: () => void }) {
  const [attempt, setAttempt] = useState(0);
  const [both, setBoth] = useState(false);
  const mode = both ? "both" : group === "Real estate broker" ? "broker" : "buyer";
  return <section hidden={!visible}>
    <h1 className="text-3xl font-semibold tracking-tight">Practice a transaction</h1>
    <p className="mt-2 text-sm leading-6">This simulation stays in this tab. No listing, message or booking goes live.</p>
    <Practice key={mode + attempt} mode={mode} visible={visible} finish={finish} reset={() => setAttempt(n => n + 1)} />
    <button className={link} onClick={() => setBoth(!both)}>{both ? "Restart short practice" : "Restart with both roles (optional)"}</button>
  </section>;
}

const steps = ["Prepare a listing", "Make an offer", "Reply with a counteroffer", "Review the reply", "Request a viewing", "Confirm the visit", "Check your appointment"];
const roles = ["Broker", "Buyer", "Broker", "Buyer", "Buyer", "Broker", "Buyer"];

function Practice({ reset, mode, visible, finish }: {
  reset: () => void; mode: "buyer" | "broker" | "both"; visible: boolean; finish: () => void;
}) {
  const path = mode === "broker" ? [0, 2, 5, 6] : mode === "buyer" ? [1, 3, 4, 6] : [0, 1, 2, 3, 4, 5, 6];
  const [index, setIndex] = useState(0);
  const step = path[index];
  const [name, setName] = useState("Jaro Sample Apartment");
  const [price, setPrice] = useState("2500000");
  const [amount, setAmount] = useState("2450000");
  const [counter, setCounter] = useState("");
  const [message, setMessage] = useState("Is the price negotiable?");
  const [visit, setVisit] = useState("");
  const [preview, setPreview] = useState(false);
  const [notice, setNotice] = useState("");
  const appointment = visit && new Date(visit).toLocaleString("en-PH", { dateStyle: "medium", timeStyle: "short" });

  function advance() {
    if (step === 6) return;
    if (step === 0 && !name.trim()) return setNotice("Enter a sample listing name.");
    if (mode === "broker" && step === 0) {
      setAmount(String(Math.max(1, Math.round(Number(price) * 0.98))));
      setCounter(price);
    }
    if (mode === "broker" && step === 2) {
      const tomorrow = new Date();
      tomorrow.setDate(tomorrow.getDate() + 1);
      tomorrow.setHours(10, 0, 0, 0);
      setVisit(tomorrow.toISOString());
    }
    if (step === 1) setCounter(String(Math.round((Number(amount) + Number(price)) * 50) / 100));
    if ((step === 4 || step === 5) && !(Date.parse(visit) > Date.now())) {
      setIndex(mode === "broker" ? 1 : path.indexOf(4));
      return setNotice(mode === "broker" ? "Resend the counteroffer for a new viewing time." : "Pick a future date and time.");
    }
    setNotice("");
    setPreview(false);
    setIndex(index + 1);
  }

  return <div className={card}>
    <div aria-live="polite" aria-atomic="true">
      <p className="text-sm font-semibold text-[#126354]">{step === 6 ? "Complete" : "Practice " + (index + 1) + " of " + (path.length - 1)} · {mode === "broker" ? "Broker" : roles[step]}</p>
      <h3 className="mt-1 text-xl font-semibold">{steps[step]}</h3>
    </div>
    <form key={step} className="mt-4 space-y-4 text-sm" onSubmit={event => { event.preventDefault(); advance(); }}>
      {step === 0 ? <>
        <label className="block">Listing name<input required maxLength={70} className={input} value={name} onChange={e => setName(e.target.value)} /></label>
        <label className="block">Asking price (₱)<input required className={input} type="number" min="1" step=".01" value={price} onChange={e => setPrice(e.target.value)} /></label>
        {visible && preview && <PanoramaViewer panorama="/survey/living-room.jpg" caption="Sample living room" />}
      </> : <div className="break-words rounded-xl bg-[#edf6f2] p-3 leading-6">
        <strong>{name}</strong><p>Asking price · {money(Number(price))}</p>
        {step >= 2 && <p>Buyer offered {money(Number(amount))} · {message}</p>}
        {step >= 3 && <p>Broker countered with {money(Number(counter))}</p>}
        {step >= 5 && <p>{step === 5 ? "Requested" : "Confirmed"} · {appointment}</p>}
      </div>}
      {step === 1 && <>
        <OfferAmountInput value={amount} onChange={setAmount} />
        <label className="block">Message to broker<input className={input} required maxLength={180} value={message} onChange={e => setMessage(e.target.value)} /></label>
      </>}
      {step === 2 && <OfferAmountInput value={counter} onChange={setCounter} />}
      {step === 4 && <label className="block">Viewing date and time (your local time)<input className={input} type="datetime-local" required value={visit} onChange={e => setVisit(e.target.value)} /></label>}
      {mode === "broker" && step === 5 && <p>The sample buyer accepted your counteroffer and requested a visit.</p>}
      {notice && <p role="alert" className="text-red-800">{notice}</p>}
      <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
        {step === 0 && <button type="button" className="min-h-11 font-semibold underline underline-offset-4" aria-expanded={preview} onClick={() => setPreview(!preview)}>{preview ? "Close tour" : "Preview sample tour"}</button>}
        {step < 6 ? <button type="submit" className={action}>{["Save practice listing", "Send practice offer", "Send counteroffer", "Accept practice offer", "Request visit", "Confirm visit"][step]}</button>
          : <button type="button" className={action} onClick={finish}>Continue to feedback</button>}
        {index > 0 && <button type="button" className="min-h-11 shrink-0 underline underline-offset-4" onClick={reset}>Reset practice</button>}
      </div>
    </form>
  </div>;
}

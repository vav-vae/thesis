"use client";

import { useState } from "react";
import OfferAmountInput from "@/components/OfferAmountInput";
import PanoramaViewer from "@/components/PanoramaViewer";

const tasks = [
  ["Find and compare homes", "Search by location or price. Clear the filters, add two homes to the comparison and compare their prices and features.", "Browse properties", "properties"],
  ["Explore a listing", "Open a home with a 360° tour. Check the photos, location and price. Drag the tour and switch rooms if available. Tap the heart to save the home.", "Find a tour", "properties"],
  ["Check your favorites", "Find the home you saved. Remove the heart if you don’t want to keep it. Favorites change your actual account.", "Open favorites", "favorites"],
  ["Explore your account", "Check your profile and find your preferences. Return here without changing any personal details.", "View profile", "profile"],
  ["Find your conversations", "Find where you would read a broker’s reply. Your inbox may be empty. Use the practice activity below to try an offer.", "Open negotiations", "negotiations"],
  ["Check your calendar", "Find the date you would prefer for a viewing. You’ll try requesting a visit in practice.", "Open calendar", "calendar"],
];

const action = "inline-flex items-center justify-center rounded-full bg-[#126354] px-5 py-3 text-sm font-semibold text-white disabled:opacity-50";
const input = "mt-1 block min-h-12 w-full min-w-0 rounded-xl border border-slate-300 bg-white px-3 text-base";
const card = "my-4 rounded-2xl border border-[#d4e1dc] bg-white p-4 sm:p-6";
const money = (amount: number) => amount.toLocaleString("en-PH", { style: "currency", currency: "PHP" });

export default function SurveyTasks() {
  const [attempt, setAttempt] = useState(0);
  const [done, setDone] = useState<string[]>([]);
  return <section aria-labelledby="more-tasks" className="mt-8">
    <h2 id="more-tasks" className="text-2xl font-semibold">Try the buyer tools</h2>
    <p className="mt-2 text-sm leading-6">Each link opens a new tab. Return here after each task and tick what you tried. Skip anything unavailable.</p>
    <p className="mt-2 text-sm font-semibold">These are live listings. Save offers, messages and viewing requests for the practice activity below.</p>
    <div className={card}>
      <p aria-live="polite" className="text-sm font-semibold text-[#126354]">{done.length} of {tasks.length} tried</p>
      <ol className="divide-y divide-[#d4e1dc]">
        {tasks.map(([title, description, label, path]) => <li key={path + title} className="py-4 last:pb-0">
          <label className="flex min-h-10 items-center gap-3 font-semibold">
            <input type="checkbox" className="size-5 shrink-0 accent-[#126354]" checked={done.includes(title)}
              onChange={() => setDone(list => list.includes(title) ? list.filter(t => t !== title) : [...list, title])} />
            {title}
          </label>
          <p className="mb-2 text-sm leading-6">{description}</p>
          <a href={"/buyer/" + path} target="_blank" rel="noopener noreferrer" className="inline-flex min-h-11 items-center font-semibold text-[#126354] underline underline-offset-4">{label} ↗</a>
        </li>)}
      </ol>
    </div>
    <h2 id="practice" className="mt-8 text-2xl font-semibold">Practice both roles</h2>
    <p className="mt-2 text-sm leading-6">Use a fictional listing to try an offer and a visit. This simulation stays in this tab. It never publishes a listing, contacts anyone or books a real visit.</p>
    <Practice key={attempt} reset={() => setAttempt(n => n + 1)} />
    <p className="text-sm">Your checklist and practice activity clear when you reload. Submit feedback separately below.</p>
  </section>;
}

const steps = ["Prepare a listing", "Make an offer", "Reply with a counteroffer", "Review the reply", "Request a viewing", "Confirm the visit", "Check your appointment"];
const roles = ["Broker", "Buyer", "Broker", "Buyer", "Buyer", "Broker", "Buyer"];

function Practice({ reset }: { reset: () => void }) {
  const [step, setStep] = useState(0);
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
    if (step === 0 && !name.trim()) return setNotice("Enter a sample listing name.");
    if (step === 1) setCounter(String(Math.round((Number(amount) + Number(price)) * 50) / 100));
    if ((step === 4 || step === 5) && !(Date.parse(visit) > Date.now())) {
      setStep(4);
      return setNotice("Pick a future date and time.");
    }
    setNotice("");
    setPreview(false);
    setStep(step + 1);
  }

  return <div className={card}>
    <div aria-live="polite" aria-atomic="true">
      <p className="text-sm font-semibold text-[#126354]">Practice {step + 1} of {steps.length} · {roles[step]}</p>
      <h3 className="mt-1 text-xl font-semibold">{steps[step]}</h3>
    </div>
    <form key={step} className="mt-4 space-y-4 text-sm" onSubmit={event => { event.preventDefault(); advance(); }}>
      {step === 0 ? <>
        <label className="block">Listing name<input required maxLength={70} className={input} value={name} onChange={e => setName(e.target.value)} /></label>
        <label className="block">Asking price (₱)<input required className={input} type="number" min="1" step=".01" value={price} onChange={e => setPrice(e.target.value)} /></label>
        {preview && <PanoramaViewer panorama="/survey/living-room.jpg" caption="Sample living room" />}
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
      {notice && <p role="alert" className="text-red-800">{notice}</p>}
      <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
        {step === 0 && <button type="button" className="min-h-11 font-semibold underline underline-offset-4" aria-expanded={preview} onClick={() => setPreview(!preview)}>{preview ? "Close tour" : "Preview sample tour"}</button>}
        {step < 6 ? <button type="submit" className={action}>{["Save practice listing", "Send practice offer", "Send counteroffer", "Accept practice offer", "Request visit", "Confirm visit"][step]}</button>
          : <p role="status">Practice complete. Continue to the questionnaire below.</p>}
        {step > 0 && <button type="button" className="min-h-11 shrink-0 underline underline-offset-4" onClick={reset}>Reset practice</button>}
      </div>
    </form>
  </div>;
}

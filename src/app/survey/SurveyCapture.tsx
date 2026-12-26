"use client";

import { useEffect, useRef, useState } from "react";
import { onAuthStateChanged, signOut } from "firebase/auth";
import { Camera, LoaderCircle } from "lucide-react";
import { auth } from "@/lib/firebase-auth";
import { canAccessRole } from "@/lib/role-access";
import { HttpResponseError } from "@/lib/http-response";
import { CAPTURE_STEPS, RECOMMENDED_CAPTURE_IMAGES, captureStepId, type CaptureStepId, type CaptureView } from "@/lib/capture-guide";
import PhoneCameraCapture from "@/components/LazyCamera";
import { useScreenAwake } from "@/hooks/useScreenAwake";
import SurveyTasks, { Explore, type Group } from "./SurveyTasks";
import PanoramaViewer from "@/components/PanoramaViewer";
import { cameraJpeg, previous, remember, surveyRequest, type Session, type Status } from "./session";

const primary = "inline-flex min-h-12 items-center justify-center gap-2 rounded-full bg-[#126354] px-6 py-3 font-semibold text-white disabled:opacity-50";
const secondary = "inline-flex min-h-12 items-center justify-center rounded-full border border-[#98b7ad] px-5 py-3 font-semibold";
const panel = "mt-5 space-y-4 rounded-3xl border border-[#d4e1dc] bg-white p-5 sm:p-7";
const form = "https://docs.google.com/forms/d/e/1FAIpQLSc6eUao2Jm1h3tvvqnRbULTFTRyid5Eh-dGiiy16JRF_orlYQ/viewform";

export default function SurveyCapture() {
  const [account, setAccount] = useState<{ uid?: string; error?: string } | null>(null);
  useEffect(() => {
    let revision = 0;
    const stop = onAuthStateChanged(auth, async user => {
      const current = ++revision;
      setAccount(null);
      if (!user) { setAccount({}); return; }
      try {
        const { getDoc, accountDocument } = await import("@/lib/account-document");
        const profile = (await getDoc(accountDocument(user.uid))).data();
        if (revision !== current) return;
        setAccount(profile && canAccessRole("buyer", profile) ? { uid: user.uid }
          : { error: "This study uses an active buyer account. Sign out to switch accounts." });
      } catch {
        if (revision === current) setAccount({ error: "Could not check your account. Check your connection and reload." });
      }
    });
    return () => { revision++; stop(); };
  }, []);

  if (!account) return <p role="status">Checking your sign-in…</p>;
  if (account.uid) return <Study key={account.uid} uid={account.uid} />;
  return <>
    <h1 className="text-3xl font-semibold tracking-tight">Try LiBot on your phone</h1>
    <p className="mt-3 leading-6">Explore a property, capture a private tour, practice a transaction and share feedback. Allow about 11–19 minutes. Participation is voluntary and you can skip any activity.</p>
    <div className={panel}>
      {account.error ? <>
        <p role="alert">{account.error}</p>
        <button className={secondary} onClick={() => void signOut(auth)}>Sign out</button>
      </> : <>
        <h2 className="text-xl font-semibold">Use a buyer account</h2>
        <p>All participants use a buyer account for this task. Choose your actual respondent group in the questionnaire.</p>
        <div className="flex flex-wrap gap-3">
          <a href="/login?study=1" className={primary}>Sign in</a>
          <a href="/register?role=buyer&study=1" className={secondary}>Create buyer account</a>
        </div>
      </>}
    </div>
    <p className="mt-5 text-sm">Open this page in Safari or Chrome on your phone. If using a messaging app, choose Open in browser.</p>
  </>;
}

type Shot = { image: Blob; view: CaptureView; id: CaptureStepId };

function Study({ uid }: { uid: string }) {
  const [shots, setShots] = useState<Shot[]>([]);
  const [view, setView] = useState<CaptureView>("around");
  const [camera, setCamera] = useState(false);
  const [consent, setConsent] = useState(false);
  const [canRetry, setCanRetry] = useState(false);
  const [busy, setBusy] = useState("");
  useScreenAwake(Boolean(busy));
  const [error, setError] = useState("");
  const [message, setMessage] = useState("");
  const [url, setUrl] = useState("");
  const [resume, setResume] = useState(() => previous(uid));
  const [stage, setStage] = useState(resume ? 2 : 1);
  const [group, setGroup] = useState<Group>("");
  const heading = useRef<HTMLParagraphElement>(null);
  function navigate(to: number) {
    if (camera || busy) return;
    setStage(to);
    requestAnimationFrame(() => {
      heading.current?.focus({ preventScroll: true });
      window.scrollTo(0, 0);
    });
  }
  const session = useRef<Session | null>(null);
  const operation = useRef<AbortController | null>(null);
  const progress: Partial<Record<CaptureStepId, number>> = {};
  for (const shot of shots) progress[shot.id] = (progress[shot.id] ?? 0) + 1;
  const covered = CAPTURE_STEPS.every(step => progress[step.id]);
  const next = CAPTURE_STEPS.find(step => (progress[step.id] ?? 0) < step.target);
  useEffect(() => () => operation.current?.abort(), []);
  useEffect(() => () => { if (url) URL.revokeObjectURL(url); }, [url]);

  async function openCamera() {
    if (operation.current) return;
    setError("");
    if (!shots.length) {
      const controller = operation.current = new AbortController();
      setBusy("Checking your connection…");
      try {
        await surveyRequest(uid, "check", "GET", controller.signal);
      } catch (failure) {
        setError(failure instanceof Error ? failure.message : "Check your connection and try again.");
        return;
      } finally {
        setBusy("");
        operation.current = null;
      }
    }
    setView(next?.view ?? view);
    setCamera(true);
  }

  async function generate() {
    if (operation.current) return;
    const controller = operation.current = new AbortController();
    const signal = controller.signal;
    const request = (path: string, method = "GET", body?: FormData) => surveyRequest(uid, path, method, signal, body);
    setCamera(false);
    setError("");
    setBusy("Preparing your tour…");
    try {
      if (!session.current) {
        const key: string = resume || (await (await request("start", "POST")).json()).key;
        session.current = { key, uploaded: 0, submitted: Boolean(resume) };
      }
      const upload = session.current;
      const query = "?key=" + encodeURIComponent(upload.key);
      if (!upload.submitted) {
        while (upload.uploaded < shots.length) {
          const batches: { start: number; body: FormData }[] = [];
          let end = upload.uploaded;
          while (batches.length < 2 && end < shots.length) {
            const body = new FormData();
            const start = end;
            let bytes = 0;
            while (end < shots.length && end - start < 8) {
              const shot = shots[end];
              if (bytes && bytes + shot.image.size > 3500000) break;
              body.append("photos", shot.image, "capture.jpg");
              body.append("views", shot.view);
              bytes += shot.image.size;
              end++;
            }
            batches.push({ start, body });
          }
          setBusy(`Uploading photos ${upload.uploaded + 1}–${end} of ${shots.length}`);
          const results = await Promise.allSettled(batches.map(({ start, body }) =>
            request("photo" + query + "&index=" + start, "POST", body)));
          for (const result of results) {
            if (result.status === "rejected") throw result.reason;
          }
          upload.uploaded = end;
        }
        await request("generate" + query + "&count=" + shots.length, "POST");
        upload.submitted = true;
        remember(uid, upload.key);
      }
      for (let poll = 0; ; poll++) {
        const status: Status = await (await request("status" + query + (poll ? "&wait=true" : ""))).json();
        if (status.state === "failed" || status.state === "uploading") {
          session.current = null;
          remember(uid);
          setResume(null);
          throw new Error(status.message || "Please start a fresh capture.");
        }
        if (status.state === "ready") {
          const result = await (await request("preview" + query)).blob();
          signal.throwIfAborted();
          setUrl(URL.createObjectURL(result));
          setMessage(status.message);
          setShots([]);
          setResume(null);
          return;
        }
        if (status.state === "queued" && status.queue_position) {
          const seconds = Math.ceil(status.estimated_wait_seconds / 5) * 5;
          setBusy(`Queue position ${status.queue_position} · About ${seconds} seconds until stitching starts`);
        } else {
          setBusy(status.attempt === 2 ? "Retrying photo alignment…" : "Stitching your room…");
        }
        await new Promise(resolve => setTimeout(resolve, status.slots ? 400 : 5000));
      }
    } catch (failure) {
      if (failure instanceof HttpResponseError && failure.status === 410) {
        session.current = null;
        remember(uid);
        setResume(null);
      }
      if (!signal.aborted) setError(failure instanceof Error ? failure.message : "Please try again.");
    } finally {
      operation.current = null;
      setCanRetry(Boolean(session.current));
      setBusy("");
    }
  }

  async function clear() {
    const key = session.current?.key || resume;
    if (key) {
      setBusy("Clearing your session…");
      try {
        await surveyRequest(uid, "session?key=" + encodeURIComponent(key), "DELETE", new AbortController().signal);
      } catch (failure) {
        if (!(failure instanceof HttpResponseError && failure.status === 410)) {
          setError("Could not confirm deletion. Check your connection and retry.");
          return;
        }
      } finally { setBusy(""); }
    }
    remember(uid);
    session.current = null;
    setCanRetry(false);
    setResume(null);
    setShots([]);
    setView("around");
    setConsent(false);
    setError("");
    setUrl("");
    setMessage("");
  }

  return <>
    <div className="mb-6">
      <p ref={heading} tabIndex={-1} className="text-sm font-semibold text-[#126354] outline-none" aria-live="polite">
        Step {stage} of 4 · {["Explore", "Live capture", "Practice", "Feedback"][stage - 1]}
      </p>
      <div aria-hidden="true" className="mt-2 flex gap-1.5">
        {[1, 2, 3, 4].map(n => <span key={n} className={"h-1.5 flex-1 rounded-full " + (n <= stage ? "bg-[#126354]" : "bg-[#d4e1dc]")} />)}
      </div>
    </div>
    {stage === 1 && <Explore group={group} choose={setGroup} />}
    {stage === 2 && <>
    <h1 id="capture" className="text-3xl font-semibold tracking-tight">{url ? "Explore your tour" : "Capture one room"}</h1>
    {error && <p role="alert" className="mt-4 rounded-xl bg-red-50 p-4 text-red-900">{error}</p>}
    {busy ? <section className={panel} aria-live="polite">
      <LoaderCircle className="animate-spin" />
      <p className="font-semibold">{busy}</p>
      <p>Keep this tab open and your phone awake.</p>
    </section> : url ? <section className={panel}>
      <PanoramaViewer panorama={url} caption="Private survey preview" />
      <p>Drag to find the door. Look up at the ceiling and down at the floor.</p>
      <p className="text-sm">{message}</p>
      <button className={secondary} onClick={clear}>Delete preview</button>
    </section> : resume || canRetry ? <section className={panel}>
      <p>{resume ? "Your last session may still be available." : "Your photos are still on this phone."}</p>
      <div className="flex flex-wrap gap-3">
        <button className={primary} onClick={generate}>{resume ? "Resume tour" : "Retry"}</button>
        <button className={secondary} onClick={clear}>Discard session</button>
      </div>
    </section> : <section className={panel}>
      {!shots.length ? <>
        {!camera && <details>
          <summary className="cursor-pointer py-2 font-semibold text-[#126354]">Watch the 90-second capture guide</summary>
          <video className="mt-2 aspect-video w-full rounded-xl bg-black" controls playsInline preload="none" aria-label="Live capture tutorial with on-screen instructions" src="/survey/live-capture.mp4" />
        </details>}
        <p>Choose a room you have permission to photograph. Clear the floor, keep people and private items out of view, and check mirrors.</p>
        <p>Hold your phone sideways. Keep the lens over one spot and follow the guide for about {RECOMMENDED_CAPTURE_IMAGES} photos. Allow camera access and motion guidance when prompted.</p>
        <p className="text-sm">Keep this tab open. Reloading during capture clears your photos. When you generate, photos go to LiBot for processing. They are cleared after processing. Unfinished uploads and private previews expire after 30 minutes. Nothing is published.</p>
        <label className="flex items-start gap-3"><input type="checkbox" className="mt-1 size-5 shrink-0" checked={consent} onChange={e => setConsent(e.target.checked)} />I agree to participate and have the room photos processed. I can stop at any time.</label>
      </> : <>
        <p className="text-lg font-semibold">{shots.length} photos saved on this phone</p>
        <p>{next ? "Next suggested row · " + next.label : "Check your room coverage before generating."}</p>
        <ul>{CAPTURE_STEPS.map(step => <li className="flex justify-between py-1" key={step.id}>{step.label}<span>{progress[step.id] ?? 0} / {step.target}</span></li>)}</ul>
      </>}
      <div className="flex flex-wrap gap-3">
        <button disabled={!consent} className={primary} onClick={openCamera}><Camera size={19} />{shots.length ? "Continue capture" : "Open camera"}</button>
        {covered && <button className={secondary} onClick={generate}>Generate tour</button>}
        {shots.length > 0 && <button className={secondary} onClick={() => {
          if (window.confirm("Discard these photos and start again?")) void clear();
        }}>Start over</button>}
        {shots.length > 0 && <button className={secondary} onClick={() => {
          setView(shots[shots.length - 1].view);
          setShots(shots.slice(0, -1));
        }}>Undo last photo</button>}
      </div>
    </section>}
    </>}
    <SurveyTasks group={group} visible={stage === 3} finish={() => navigate(4)} />
    {stage === 4 && <section className={panel}>
      <h1 className="text-2xl font-semibold">Share your experience</h1>
      <p>Choose {group ? <strong>{group}</strong> : "your actual group"} in the form. Rate what you tried and mention any difficulties or simulated tasks.</p>
      <p className="text-sm">The form opens in a new tab. Tap Submit there to finish, even if capture failed.</p>
      <a className={primary} href={form} target="_blank" rel="noopener noreferrer">Open questionnaire ↗</a>
      <button type="button" className="block min-h-11 font-semibold underline" onClick={() => navigate(2)}>Return to live capture</button>
    </section>}
    {!busy && !camera && <nav aria-label="Survey activities" className="mt-6 flex flex-wrap items-center justify-between gap-3 border-t border-[#ceded8] py-5">
      {stage > 1 && <button className={secondary} onClick={() => navigate(stage - 1)}>Back</button>}
      {stage < 4 && <button className="min-h-12 px-2 font-semibold underline underline-offset-4" onClick={() => navigate(stage + 1)}>Skip</button>}
      {stage < 3 && <button className={primary} onClick={() => navigate(stage + 1)}>{stage === 1 ? "Continue to live capture" : "Continue"}</button>}
    </nav>}
    {shots.length > 0 && !busy && !camera && <p className="text-sm">Your photos stay in this tab as you move between steps. Reloading or closing it clears them.</p>}
    {camera && <PhoneCameraCapture imageNumber={shots.length + 1} captureView={view} initialPhase={next?.phase}
      captureProgress={progress} onCaptureViewChange={setView} onClose={() => setCamera(false)}
      onFinish={covered ? generate : undefined}
      onCapture={async (file, _, context, liveFrame) => {
        if (!context) return false;
        const image = liveFrame ? file : await cameraJpeg(file);
        if (image.size > 3500000) return false;
        const id = captureStepId(context.view, context.phase);
        setShots(current => [...current, { image, view: context.view, id }]);
        return true;
      }} />}
  </>;
}

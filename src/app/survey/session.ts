import { auth } from "@/lib/firebase-auth";
import { panoramaApiFetch, panoramaApiError } from "@/lib/panorama-api";
import { liveFrameSize } from "@/lib/live-frame";

export type Session = { key: string; uploaded: number; submitted: boolean };
export type Status = { state: "uploading" | "queued" | "processing" | "ready" | "failed"; message: string; queue_position: number; estimated_wait_seconds: number; attempt: number; slots: number };

export function remember(uid: string, key?: string) {
  try {
    if (key) sessionStorage.setItem("survey:" + uid, key);
    else sessionStorage.removeItem("survey:" + uid);
  } catch { /* Storage is optional. */ }
}

export function previous(uid: string) {
  try { return sessionStorage.getItem("survey:" + uid); }
  catch { return null; }
}

export async function surveyRequest(uid: string, path: string, method: string, signal: AbortSignal, body?: FormData) {
  for (let retry = 0; ; retry++) {
    signal.throwIfAborted();
    if (auth.currentUser?.uid !== uid) throw new Error("Sign in again to continue.");
    let response: Response;
    const timeout = new AbortController();
    const cancel = () => timeout.abort();
    const timer = window.setTimeout(cancel, 60000);
    signal.addEventListener("abort", cancel, { once: true });
    try {
      response = await panoramaApiFetch("/survey/" + path, { method, body, signal: timeout.signal });
    } catch {
      if (retry >= 2 || signal.aborted || path === "start") throw new Error("Connection interrupted. Keep this tab open and retry.");
      await new Promise(resolve => setTimeout(resolve, 2000));
      continue;
    } finally {
      window.clearTimeout(timer);
      signal.removeEventListener("abort", cancel);
    }
    if (response.ok) return response;
    if ((response.status === 429 || (path !== "start" && [502, 503, 504].includes(response.status))) && retry < 3) {
      const delay = Math.min(65, Math.max(2, Number(response.headers.get("Retry-After")) || 10));
      await new Promise(resolve => setTimeout(resolve, delay * 1000));
      continue;
    }
    throw await panoramaApiError(response, "Could not complete this step. Please retry.");
  }
}

// The native camera fallback can provide large files with location metadata.
// Canvas export retains only the oriented image pixels.
export async function cameraJpeg(file: File) {
  const image = new Image();
  const url = URL.createObjectURL(file);
  try {
    image.src = url;
    await image.decode();
    if (image.naturalWidth < image.naturalHeight) throw new Error("Turn your phone sideways and retake the photo.");
    const canvas = document.createElement("canvas");
    const size = liveFrameSize(image.naturalWidth, image.naturalHeight, false);
    canvas.width = size.width;
    canvas.height = size.height;
    const ctx = canvas.getContext("2d");
    if (!ctx) throw new Error("Camera unavailable.");
    ctx.drawImage(image, 0, 0, size.width, size.height);
    return await new Promise<Blob>((resolve, reject) => canvas.toBlob(blob =>
      blob ? resolve(blob) : reject(new Error("Photo could not be saved.")), "image/jpeg", .92));
  } finally { URL.revokeObjectURL(url); }
}

"use client";

/* eslint-disable @next/next/no-img-element -- The review image is a temporary local blob URL. */

import { useCallback, useEffect, useRef, useState, type ChangeEvent } from "react";
import { ArrowDown, ArrowLeft, ArrowRight, ArrowUp, Camera, Check, ChevronUp, Compass, LoaderCircle, Maximize2, Minimize2, MoreHorizontal, RefreshCcw, RotateCcw, SwitchCamera, Upload, X } from "lucide-react";
import { CAPTURE_GUIDE, CAPTURE_VIEWS, CAPTURE_STEPS, MIN_CAPTURE_IMAGES, RECOMMENDED_CAPTURE_IMAGES, captureTurnStep, captureStepId, captureAlignment, guidedRow, steadyLens, type LensSample, retakeAlignment, rearCameraHeading, rearCameraPitch, type CaptureShotContext, type CaptureStepId, type CapturePhase, type CaptureView } from "@/lib/capture-guide";
import { useScreenAwake } from "@/hooks/useScreenAwake";
import styles from "./PhoneCameraCapture.module.css";
import CapturedPhotoPreview, { LocalCaptureImage } from "./CapturedPhotoPreview";
import { inspectLiveFrame, liveFrameSize } from "@/lib/live-frame";

type PhoneCameraCaptureProps = {
  imageNumber: number;
  replacement?: { total: number; phase: CapturePhase; original: File; target?: CaptureShotContext };
  initialPhase?: CapturePhase;
  captureView?: CaptureView;
  onCaptureViewChange?: (view: CaptureView) => void;
  onCapture: (file: File, heading?: number, context?: CaptureShotContext, liveFrame?: boolean) => void | boolean | Promise<void | boolean>;
  captureProgress?: Partial<Record<CaptureStepId, number>>;
  onClose: () => void;
  onFinish?: () => void;
  onDebug?: (message: string, detail?: string) => void;
};

function cameraMessage(error: unknown) {
  const name = error instanceof DOMException ? error.name : "";
  if (!window.isSecureContext) return "Live camera requires HTTPS. Open the deployed HTTPS site on your phone, or use “Use phone camera” below.";
  if (name === "NotAllowedError" || name === "SecurityError") return "Camera access is blocked. Allow camera permission in your browser or site settings, then retry.";
  if (name === "NotFoundError" || name === "DevicesNotFoundError") return "No camera was found on this device.";
  if (name === "NotReadableError" || name === "TrackStartError") return "The camera is already in use by another app. Close it there, then retry.";
  if (name === "OverconstrainedError") return "This camera does not support the requested mode. Retry with another camera.";
  return "The live camera could not start. Retry or use your phone’s native camera.";
}

export default function PhoneCameraCapture({ initialPhase, imageNumber, captureView = "around", onCaptureViewChange, onCapture, onClose, onFinish, onDebug, captureProgress = {}, replacement }: PhoneCameraCaptureProps) {
  const dialogRef = useRef<HTMLDivElement>(null);
  const videoRef = useRef<HTMLVideoElement>(null);
  const streamRef = useRef<MediaStream | null>(null);
  const cameraRequestRef = useRef(0);
  const previewUrlRef = useRef("");
  const captureBusyRef = useRef(false);
  const [starting, setStarting] = useState(true);
  const [saving, setSaving] = useState(false);
  const [cameraError, setCameraError] = useState("");
  const [captureError, setCaptureError] = useState("");
  const [reviewHint, setReviewHint] = useState("");
  const [motionError, setMotionError] = useState("");
  const [samples, setSamples] = useState<LensSample[]>([]);
  const orientation = samples.at(-1);
  const [videoAspect, setVideoAspect] = useState(0);
  const [sensorClock, setSensorClock] = useState(0);
  const [guidedShots, setGuidedShots] = useState<CaptureShotContext[]>([]);
  const [capturePhase, setCapturePhase] = useState<CapturePhase>(replacement?.phase ?? initialPhase ?? "bridge");
  const [rearFacing, setRearFacing] = useState(true);
  const [motionEnabled, setMotionEnabled] = useState(false);
  const [isLandscape, setIsLandscape] = useState(false);
  const [isFullscreen, setIsFullscreen] = useState(false);
  const [devices, setDevices] = useState<MediaDeviceInfo[]>([]);
  const [deviceIndex, setDeviceIndex] = useState(0);
  const [preview, setPreview] = useState<{ file: File; url: string; heading: number | null; pitch: number | null; absoluteHeading: boolean } | null>(null);
  const [reviewEveryPhoto, setReviewEveryPhoto] = useState(false);
  const [savedMessage, setSavedMessage] = useState("");
  const [savedPhoto, setSavedPhoto] = useState<{ file: File; number: number; view: CaptureView; phase: CapturePhase } | null>(null);
  const [showOverlap, setShowOverlap] = useState(true);
  const [savedPreviewOpen, setSavedPreviewOpen] = useState(false);
  const [cameraReady, setCameraReady] = useState(false);
  const [activeStream, setActiveStream] = useState<MediaStream | null>(null);
  const [panel, setPanel] = useState<"guide" | "options" | null>(null);
  const panelRef = useRef<HTMLDialogElement>(null);
  const onDebugRef = useRef(onDebug);
  useEffect(() => { onDebugRef.current = onDebug; }, [onDebug]);

  const sensorFresh = motionEnabled && rearFacing && orientation != null && sensorClock - orientation.time < 1500;
  const heading = sensorFresh ? orientation.heading : null;
  const pitch = sensorFresh ? orientation.pitch : null;
  const phase = captureView === "around" ? "ring" : capturePhase;
  const row = !replacement && sensorFresh && heading != null ? guidedRow(captureView, phase, guidedShots) : null;
  const alignment = replacement
    ? retakeAlignment(captureView, phase, pitch, heading, replacement.target, orientation?.absoluteHeading ?? false)
    : captureAlignment(captureView, phase, pitch, heading, null, row?.target);
  const steady = sensorFresh && sensorClock - orientation.time < 400 && steadyLens(samples, phase === "pole");
  const angleReady = alignment.ready && steady;
  const positionHint = alignment.ready
    ? steady ? "Steady · tap to capture" : "Hold still for a moment"
    : alignment.message;
  const savedCount = replacement?.total ?? imageNumber - 1;
  const stepIndex = CAPTURE_STEPS.findIndex((step) => step.id === captureStepId(captureView, phase));
  const currentStep = CAPTURE_STEPS[stepIndex];
  const nextStep = CAPTURE_STEPS[stepIndex + 1];
  const rowCount = captureProgress[currentStep.id] ?? 0;
  const rowComplete = row ? row.next === -1
    : rowCount >= currentStep.target && (!motionEnabled || phase === "pole" || !guidedShots.length);
  const turnStep = captureTurnStep(captureView, phase);
  const canCompare = !replacement && savedPhoto && savedPhoto.view === captureView && savedPhoto.phase === phase && phase !== "pole";
  const completedRowMessage = !replacement && rowComplete
    ? nextStep ? "Row target reached · check overlap, then tap Next row" : "Final row target reached · check coverage before finishing"
    : null;
  const guideMessage = replacement ? (!motionEnabled ? "Match the original photo" : !rearFacing ? "Switch to the rear camera to match the original" : !sensorFresh ? "Waiting for motion data · match the original photo visually" : positionHint) : !motionEnabled ? (captureView === "around" ? "Keep level · overlap by 30–50%"
    : phase === "pole" ? `Point ${captureView === "top" ? "directly overhead" : "directly below"}`
    : `Tilt ${captureView === "top" ? "up" : "down"} ${Math.abs(alignment.targetPitch)}° · overlap by 30–50%`)
    : !rearFacing ? "Switch to the rear camera for angle guidance"
    : !sensorFresh || pitch == null ? "Waiting for motion data · follow the visual overlap guide"
    : positionHint;

  useScreenAwake(Boolean(activeStream));

  const resetHeadings = () => {
    setGuidedShots([]);
    setSamples([]);
  };

  useEffect(() => {
    const dialog = panelRef.current;
    if (!panel || !dialog) return;
    dialog.showModal();
    return () => dialog.close();
  }, [panel]);

  const stopCamera = useCallback(() => {
    cameraRequestRef.current += 1;
    streamRef.current?.getTracks().forEach((track) => track.stop());
    streamRef.current = null;
    setActiveStream(null);
    if (videoRef.current) videoRef.current.srcObject = null;
    setCameraReady(false);
  }, []);

  const clearPreview = useCallback(() => {
    if (previewUrlRef.current) URL.revokeObjectURL(previewUrlRef.current);
    previewUrlRef.current = "";
    setPreview(null);
    setReviewHint("");
  }, []);

  const startCamera = useCallback(async (requestedDeviceId?: string) => {
    stopCamera();
    const request = cameraRequestRef.current;
    setStarting(true);
    setCameraError("");
    setCaptureError("");
    if (!window.isSecureContext || !navigator.mediaDevices?.getUserMedia) {
      onDebugRef.current?.("Live camera is unavailable in this browser context.", `secureContext=${window.isSecureContext}; getUserMedia=${Boolean(navigator.mediaDevices?.getUserMedia)}; userAgent=${navigator.userAgent}`);
      setCameraError(!window.isSecureContext
        ? "Live camera requires HTTPS. Open the deployed HTTPS site on your phone, or use “Use phone camera” below."
        : "Live camera is unavailable in this browser. Use your phone’s native camera below.");
      setStarting(false);
      return;
    }
    try {
      const videoConstraints: MediaTrackConstraints = requestedDeviceId
        ? { deviceId: { exact: requestedDeviceId }, aspectRatio: { ideal: 4 / 3 }, width: { ideal: 1920 }, height: { ideal: 1440 } }
        : { facingMode: { ideal: "environment" }, aspectRatio: { ideal: 4 / 3 }, width: { ideal: 1920 }, height: { ideal: 1440 } };
      const stream = await navigator.mediaDevices.getUserMedia({ audio: false, video: videoConstraints });
      if (request !== cameraRequestRef.current) {
        stream.getTracks().forEach((track) => track.stop());
        return;
      }
      streamRef.current = stream;
      setRearFacing(stream.getVideoTracks()[0]?.getSettings().facingMode !== "user");
      setActiveStream(stream);
      let available: MediaDeviceInfo[] = [];
      if (navigator.mediaDevices.enumerateDevices) {
        try {
          available = (await navigator.mediaDevices.enumerateDevices()).filter((device) => device.kind === "videoinput");
        } catch (error) {
          // Some mobile browsers permit capture but do not expose the device list.
          console.warn("Camera list is unavailable:", error);
        }
      }
      if (request !== cameraRequestRef.current) return;
      setDevices(available);
      const activeId = stream.getVideoTracks()[0]?.getSettings().deviceId;
      const activeIndex = available.findIndex((device) => device.deviceId === activeId);
      if (activeIndex >= 0) setDeviceIndex(activeIndex);
    } catch (error) {
      if (request !== cameraRequestRef.current) return;
      streamRef.current?.getTracks().forEach((track) => track.stop());
      streamRef.current = null;
      console.error("Unable to start phone camera:", error);
      onDebugRef.current?.("Live camera failed to start.", error instanceof Error ? `${error.name}: ${error.message}\n${error.stack || ""}` : String(error));
      setCameraError(cameraMessage(error));
      setStarting(false);
    }
  }, [stopCamera]);

  useEffect(() => {
    if (!activeStream || !videoRef.current) return;
    const video = videoRef.current;
    const request = cameraRequestRef.current;
    let cancelled = false;
    const measureVideo = () => {
      if (video.videoHeight) setVideoAspect(video.videoWidth / video.videoHeight);
    };
    video.addEventListener("resize", measureVideo);
    video.srcObject = activeStream;
    void video.play().then(() => {
      if (cancelled || request !== cameraRequestRef.current) return;
      measureVideo();
      setCameraReady(true);
      setStarting(false);
    }).catch((error) => {
      if (cancelled || request !== cameraRequestRef.current) return;
      console.error("Unable to play phone camera preview:", error);
      onDebugRef.current?.("Live camera preview playback failed.", error instanceof Error ? `${error.name}: ${error.message}\n${error.stack || ""}` : String(error));
      setCameraError(cameraMessage(error));
      stopCamera();
      setStarting(false);
    });
    return () => {
      cancelled = true;
      video.removeEventListener("resize", measureVideo);
      if (video.srcObject === activeStream) video.srcObject = null;
    };
  }, [activeStream, stopCamera]);

  useEffect(() => {
    const timer = window.setTimeout(() => void startCamera(), 0);
    return () => {
      window.clearTimeout(timer);
      stopCamera();
      if (previewUrlRef.current) URL.revokeObjectURL(previewUrlRef.current);
    };
  }, [startCamera, stopCamera]);

  useEffect(() => {
    const updateOrientation = () => setIsLandscape(window.innerWidth > window.innerHeight || window.matchMedia("(orientation: landscape)").matches);
    const updateFullscreen = () => setIsFullscreen(document.fullscreenElement === dialogRef.current);
    updateOrientation();
    window.addEventListener("resize", updateOrientation);
    window.addEventListener("orientationchange", updateOrientation);
    document.addEventListener("fullscreenchange", updateFullscreen);
    return () => {
      window.removeEventListener("resize", updateOrientation);
      window.removeEventListener("orientationchange", updateOrientation);
      document.removeEventListener("fullscreenchange", updateFullscreen);
    };
  }, []);

  useEffect(() => {
    if (!motionEnabled) return;
    let lastUpdate = 0;
    let absolute: boolean | undefined;
    const updateHeading = (event: DeviceOrientationEvent) => {
      const now = Date.now();
      if (now - lastUpdate < 100) return;
      const sample = { heading: rearCameraHeading(event.alpha, event.beta, event.gamma),
        pitch: rearCameraPitch(event.beta, event.gamma), absoluteHeading: event.absolute === true, time: now };
      if (absolute !== undefined && (absolute !== sample.absoluteHeading || (!absolute && now - lastUpdate > 1500))) {
        setGuidedShots([]);
      }
      absolute = sample.absoluteHeading;
      lastUpdate = now;
      setSamples(previous => [...previous.filter(item => now - item.time <= 500), sample]);
      setSensorClock(now);
    };
    const timer = window.setInterval(() => setSensorClock(Date.now()), 200);
    window.addEventListener("deviceorientation", updateHeading, true);
    return () => {
      window.clearInterval(timer);
      window.removeEventListener("deviceorientation", updateHeading, true);
    };
  }, [motionEnabled]);

  const enableMotionGuide = async () => {
    setMotionError("");
    try {
      if (typeof DeviceOrientationEvent === "undefined") throw new Error("Motion sensors are unavailable on this device.");
      const orientationApi = DeviceOrientationEvent as typeof DeviceOrientationEvent & { requestPermission?: () => Promise<"granted" | "denied"> };
      if (orientationApi.requestPermission && await orientationApi.requestPermission() !== "granted") throw new Error("Motion permission was denied.");
      resetHeadings();
      setMotionEnabled(true);
    } catch (error) {
      setMotionError(error instanceof Error ? error.message : "The angle guide is unavailable.");
      onDebugRef.current?.("Motion guide could not be enabled.", error instanceof Error ? `${error.name}: ${error.message}` : String(error));
    }
  };

  const toggleMotion = () => {
    if (!motionEnabled) void enableMotionGuide();
    else {
      setMotionEnabled(false);
      setMotionError("");
      resetHeadings();
    }
  };

  const createPreview = (file: File, capturedHeading: number | null = null, capturedPitch: number | null = null, absoluteHeading = false) => {
    setPanel(null);
    clearPreview();
    const url = URL.createObjectURL(file);
    previewUrlRef.current = url;
    setPreview({ file, url, heading: capturedHeading, pitch: capturedPitch, absoluteHeading });
  };

  const liveFrames = useRef(new WeakSet<File>());

  const useNativePhoto = (event: ChangeEvent<HTMLInputElement>) => {
    const file = event.currentTarget.files?.[0];
    if (file) createPreview(file);
    event.currentTarget.value = "";
  };

  const savePhoto = async (file: File, capturedHeading: number | null, capturedPitch: number | null, absoluteHeading: boolean) => {
    const accepted = await onCapture(file, capturedHeading ?? undefined, { view: captureView, phase, pitch: capturedPitch, heading: capturedHeading, absoluteHeading }, liveFrames.current.has(file));
    if (accepted === false) throw new Error("This photo was not accepted. Follow the selected view’s capture guide and try again.");
    if (!replacement && phase !== "pole" && capturedHeading != null && capturedPitch != null) {
      setGuidedShots(previous => [...previous, { view: captureView, phase, heading: capturedHeading, pitch: capturedPitch, absoluteHeading }]);
    }
    setSavedMessage(`Photo ${imageNumber} saved`);
    setSavedPhoto({ file, number: imageNumber, view: captureView, phase });
    clearPreview();
  };

  const capture = async (capturedAt: number) => {
    const video = videoRef.current;
    if (captureBusyRef.current) return;
    if (!video || !video.videoWidth || !video.videoHeight) {
      setCaptureError("The camera is still preparing. Wait a moment and try again.");
      return;
    }
    setCaptureError("");
    setSavedMessage("");
    // Snapshot the lens heading before JPEG encoding or review can move it.
    const capturedHeading = sensorFresh && orientation && capturedAt - orientation.time < 1500 ? heading : null;
    const absoluteHeading = orientation?.absoluteHeading === true;
    const capturedPitch = sensorFresh && orientation && capturedAt - orientation.time < 1500 ? pitch : null;
    const request = cameraRequestRef.current;
    captureBusyRef.current = true;
    setSaving(true);
    let capturedFile: File | null = null;
    try {
      const canvas = document.createElement("canvas");
      const rotateToLandscape = isLandscape && video.videoHeight > video.videoWidth;
      const size = liveFrameSize(video.videoWidth, video.videoHeight, rotateToLandscape);
      canvas.width = size.width;
      canvas.height = size.height;
      const context = canvas.getContext("2d");
      if (!context) throw new Error("The camera frame could not be prepared.");
      context.imageSmoothingQuality = "high";
      if (rotateToLandscape) {
        const counterClockwise = screen.orientation?.angle === 270;
        context.translate(canvas.width / 2, canvas.height / 2);
        context.rotate(counterClockwise ? -Math.PI / 2 : Math.PI / 2);
        context.drawImage(video, -canvas.height / 2, -canvas.width / 2, canvas.height, canvas.width);
      } else {
        context.drawImage(video, 0, 0, canvas.width, canvas.height);
      }
      let warning = "";
      try {
        warning = inspectLiveFrame(canvas, phase === "pole");
      } catch {
        // Some mobile browsers restrict canvas readback. Keep capture available.
      }
      const blob = await new Promise<Blob | null>((resolve) => canvas.toBlob(resolve, "image/jpeg", 0.92));
      if (request !== cameraRequestRef.current) return;
      if (!blob) throw new Error("The camera frame could not be saved.");
      capturedFile = new File([blob], `capture-${captureView}-${imageNumber}-${capturedAt}.jpg`, { type: "image/jpeg", lastModified: capturedAt });
      liveFrames.current.add(capturedFile);
      if (replacement || reviewEveryPhoto || warning) {
        createPreview(capturedFile, capturedHeading, capturedPitch, absoluteHeading);
        setReviewHint(warning);
      } else await savePhoto(capturedFile, capturedHeading, capturedPitch, absoluteHeading);
    } catch (error) {
      if (capturedFile) createPreview(capturedFile, capturedHeading, capturedPitch, absoluteHeading);
      onDebugRef.current?.("Live camera photo capture failed.", error instanceof Error ? `${error.name}: ${error.message}\n${error.stack || ""}` : String(error));
      setCaptureError(error instanceof Error ? error.message : "The image could not be captured.");
    } finally {
      captureBusyRef.current = false;
      setSaving(false);
    }
  };

  const acceptPhoto = async () => {
    if (!preview || captureBusyRef.current) return;
    captureBusyRef.current = true;
    try {
      setSaving(true);
      setCaptureError("");
      await savePhoto(preview.file, preview.heading, preview.pitch, preview.absoluteHeading);
    } catch (error) {
      onDebugRef.current?.("Captured photo could not be added to the tour.", error instanceof Error ? `${error.name}: ${error.message}\n${error.stack || ""}` : String(error));
      setCaptureError(error instanceof Error ? error.message : "The photo could not be added.");
    } finally {
      captureBusyRef.current = false;
      setSaving(false);
    }
  };

  const retake = async () => {
    setCaptureError("");
    clearPreview();
    if (!streamRef.current) await startCamera(devices[deviceIndex]?.deviceId);
  };

  const switchCamera = async () => {
    if (devices.length < 2) return;
    const next = (deviceIndex + 1) % devices.length;
    setDeviceIndex(next);
    resetHeadings();
    await startCamera(devices[next].deviceId);
  };

  const finish = () => {
    if (captureBusyRef.current || !onFinish) return;
    stopCamera();
    clearPreview();
    onFinish();
  };

  const close = () => {
    if (captureBusyRef.current) return;
    stopCamera();
    clearPreview();
    onClose();
  };

  const toggleFullscreen = async () => {
    setPanel(null);
    try {
      if (document.fullscreenElement) await document.exitFullscreen();
      else await dialogRef.current?.requestFullscreen();
    } catch {
      setMotionError("Fullscreen is unavailable on this device.");
    }
  };

  return (
    <div ref={dialogRef} className="fixed inset-0 z-[100] flex h-dvh w-screen items-center justify-center bg-black" role="dialog" aria-modal="true" aria-label={`Capture image ${imageNumber}`}>
      <div className={styles.camera}>
        <p className="sr-only" role="status">{saving ? "Saving photo…" : savedMessage}</p>
        <header className={styles.header}>
          <div className={styles.titleBlock}>
            <h2 className={styles.title}>{preview ? "Review photo" : `${replacement ? "Retake photo" : "Photo"} ${imageNumber}`}</h2>
            <p className={styles.savedCount}>{savedCount} saved</p>
          </div>
          <div className={styles.headerActions}>
            {!preview && cameraReady && <button type="button" className={styles.angleAction} aria-pressed={motionEnabled}
              disabled={saving} onClick={toggleMotion} aria-label="Angle guide">
              <Compass size={17} /><span>Angle guide</span>
            </button>}
            {savedPhoto && <button type="button" disabled={saving} aria-label="Preview last photo" title="Preview last photo" onClick={() => setSavedPreviewOpen(true)} className={styles.lastPhoto}><LocalCaptureImage file={savedPhoto.file} alt="" className="size-full object-cover" /></button>}
            <button type="button" onClick={close} disabled={saving || (!replacement && preview != null)} className={styles.doneAction}>{replacement ? "Cancel retake" : "Review photos"}</button>
          </div>
        </header>

        <div className={styles.viewfinder}>
          <video ref={videoRef} playsInline muted autoPlay className={styles.media} style={{ visibility: preview ? "hidden" : "visible" }} />
          {preview && <img src={preview.url} alt="Captured photo preview" className={`${styles.media} absolute inset-0`} />}
          {starting && <div className="absolute inset-0 flex flex-col items-center justify-center gap-3 bg-slate-950"><LoaderCircle className="animate-spin text-blue-300" size={32} /><p className="text-sm text-white/70">Starting camera…</p></div>}
          {!preview && cameraReady && <>
            {replacement && showOverlap && <div className={styles.retakeGuide} aria-hidden="true"><LocalCaptureImage file={replacement.original} alt="" className={styles.retakeImage} /></div>}
            {canCompare && showOverlap && videoAspect > 1 && <div className={styles.overlapGuide}
              style={{ width: `min(100%, ${videoAspect * 100}cqh)`, aspectRatio: videoAspect }} aria-hidden="true"><LocalCaptureImage file={savedPhoto.file} alt="" className={styles.overlapImage} /></div>}
            {row && <div className={styles.bearings} role="img" aria-label={`${row.reached.filter(Boolean).length} of ${row.reached.length} suggested directions captured`}>
              {row.reached.map((hit, index) => <span key={index} data-hit={hit} data-next={index === row.next} />)}
            </div>}
            {!completedRowMessage && motionEnabled && sensorFresh && pitch != null && <div className={styles.alignmentTarget} data-ready={angleReady} aria-hidden="true">
              <span className={styles.targetRing} />
              <span className={styles.targetDot} style={{ transform: `translate(${Math.max(-70, Math.min(70, (alignment.turn ?? 0) * 2))}px, ${Math.max(-70, Math.min(70, -(alignment.pitchError ?? 0) * 2))}px)` }} />
            </div>}
            <div className={styles.hint}>
              {(completedRowMessage && (row || phase === "pole")) || angleReady ? <Check size={18} className="text-emerald-300" /> : alignment.direction === "up" ? <ArrowUp size={18} /> : alignment.direction === "down" ? <ArrowDown size={18} /> : alignment.direction === "right" ? <ArrowRight size={18} /> : alignment.direction === "left" ? <ArrowLeft size={18} /> : null}
              <p>{completedRowMessage ?? guideMessage}</p>
            </div>
          </>}
          {!starting && !preview && !cameraReady && (
            <div className={styles.cameraUnavailable}>
              <div>
                <p role="alert" className="text-red-200">{cameraError}</p>
                <div className={styles.recoveryActions}>
                  <button type="button" onClick={() => void startCamera()} className={styles.optionAction}><RefreshCcw size={17} />Retry live camera</button>
                  <label className={styles.optionAction}><Upload size={18} />Use phone camera<input type="file" accept="image/*" capture="environment" className="sr-only" onChange={useNativePhoto} /></label>
                </div>
              </div>
            </div>
          )}
          {(captureError || reviewHint || (motionError && panel !== "guide")) && <div className={styles.feedback}>
            {reviewHint && !captureError && <p role="status" className="text-amber-200">{reviewHint}</p>}
            {captureError && <p role="alert" className="text-red-200">{captureError}</p>}
            {motionError && <p role="status" className="text-amber-200">{motionError}</p>}
          </div>}
        </div>

        {!preview && <div className={styles.sessionBar}>
          <button type="button" disabled={saving} onClick={() => setPanel("guide")} aria-haspopup="dialog" aria-controls="phone-camera-panel" aria-expanded={panel === "guide"} className={styles.guideTrigger}>
            <span className={styles.guideSummary}>
              <span className={styles.guideLabel}>Capture guide</span>
              <span>{replacement ? `Original tilt ${Math.round(alignment.targetPitch)}°` : `${currentStep.label} · ${rowCount} saved`}</span>
            </span>
            <ChevronUp size={16} aria-hidden="true" />
          </button>
          {!replacement && rowCount > 0 && nextStep && onCaptureViewChange && (
            <button type="button" disabled={saving} className={styles.finishAction} onClick={() => { setCapturePhase(nextStep.phase); onCaptureViewChange(nextStep.view); }}>
              Next row
            </button>
          )}
          {onFinish && <button type="button" disabled={saving} onClick={finish} className={styles.finishAction}>Finish &amp; generate</button>}
        </div>}
        <footer className={styles.controls} data-review={Boolean(preview)}>
          {preview ? <>
            <button type="button" onClick={() => void retake()} disabled={saving} className={styles.secondaryAction}><RotateCcw size={20} /><span>Retake</span></button>
            <button type="button" onClick={() => void acceptPhoto()} disabled={saving} className={styles.acceptAction}>{saving ? <LoaderCircle className="animate-spin" size={24} /> : <Check size={24} />}<span>{saving ? "Saving…" : replacement ? "Replace photo" : "Use & next"}</span></button>
          </> : <>
            <button type="button" disabled={saving} onClick={() => setPanel("options")} aria-haspopup="dialog" aria-expanded={panel === "options"} aria-controls="phone-camera-panel" className={styles.secondaryAction}><MoreHorizontal size={24} /><span>Options</span></button>
            <button type="button" onClick={() => void capture(Date.now())} disabled={starting || saving || !cameraReady} aria-label="Capture photo" className={styles.shutter} data-ready={angleReady && !completedRowMessage}>{saving ? <LoaderCircle className="animate-spin" size={28} /> : <Camera size={28} />}<span className="sr-only">Capture</span></button>
            {devices.length > 1 && <button type="button" onClick={() => void switchCamera()} disabled={starting || saving} aria-label="Switch camera" className={styles.secondaryAction}><SwitchCamera size={24} /><span>Flip</span></button>}
          </>}
        </footer>

        <dialog ref={panelRef} id="phone-camera-panel" aria-labelledby="phone-camera-panel-title" className={styles.panel}
          onCancel={(event) => { event.preventDefault(); setPanel(null); }}
          onClick={(event) => { if (event.target === event.currentTarget) setPanel(null); }}>
          {panel && <>
            <div className={styles.panelHeader}>
              <h3 id="phone-camera-panel-title">{panel === "guide" ? "Capture guide" : "Camera options"}</h3>
              <button type="button" aria-label={panel === "guide" ? "Close capture guide" : "Close camera options"} onClick={() => setPanel(null)} className={styles.iconButton}><X size={20} /></button>
            </div>
            <div className={styles.panelBody}>
              {panel === "guide" ? <>
                {!replacement && <div>
                  <p className={styles.stepLabel}>Step {stepIndex + 1} of {CAPTURE_STEPS.length} · {rowCount} saved in this row ({currentStep.target} suggested) · {RECOMMENDED_CAPTURE_IMAGES} for the full guide</p>
                  <div className={styles.captureTrack} aria-hidden="true">{CAPTURE_STEPS.map((step, index) => <span key={step.id} data-active={index === stepIndex} data-done={(captureProgress[step.id] ?? 0) >= step.target} />)}</div>
                </div>}
                {onCaptureViewChange && <div className={styles.viewChoices} role="group" aria-label="Photo type">
                  {CAPTURE_VIEWS.map((view) => <button key={view} type="button" aria-pressed={captureView === view} onClick={() => { setCapturePhase("bridge"); onCaptureViewChange(view); }}>{CAPTURE_GUIDE[view].label}</button>)}
                </div>}
                {!replacement && captureView !== "around" && <div className={styles.viewChoices} role="group" aria-label="Tilt target">
                  {CAPTURE_STEPS.filter((step) => step.view === captureView).map((step) => (
                    <button key={step.id} type="button" aria-pressed={phase === step.phase} onClick={() => setCapturePhase(step.phase)}>{step.label}</button>
                  ))}
                </div>}
                {nextStep && onCaptureViewChange && <button type="button" className={styles.optionAction} onClick={() => { setCapturePhase(nextStep.phase); onCaptureViewChange(nextStep.view); setPanel(null); }}>Next row · {nextStep.label}<ArrowRight size={16} /></button>}
                <button type="button" className={styles.optionAction} aria-pressed={motionEnabled} onClick={toggleMotion}><Compass size={18} />Angle guide</button>
                {motionError && <p role="status" className="text-amber-200">{motionError}</p>}
                {(canCompare || replacement) && <button type="button" className={styles.optionAction} aria-pressed={showOverlap} onClick={() => setShowOverlap(!showOverlap)}>{replacement ? "Original photo overlay" : "Previous photo overlay"}</button>}
                <p className={styles.panelTip}>{replacement ? "Return to the original lens position and match the photo before choosing Replace photo." : CAPTURE_GUIDE[captureView].direction}</p>
                {!replacement && <p className={styles.panelTip}>Enable Angle guide and turn right around the lens. Center the dot and pause until the shutter turns green. The amber mark shows the next direction. Green marks show saved directions. Check that neighboring photos share visible detail.</p>}
                {!replacement && <p className={styles.panelTip}>{savedCount < MIN_CAPTURE_IMAGES ? `Save at least ${MIN_CAPTURE_IMAGES} photos to start a tour. ` : ""}{turnStep != null && `Turn about ${turnStep}° between photos in this row. `}Check overlap visually and add a photo wherever you need more coverage.</p>}
                {!isLandscape && <p className={styles.panelTip}>Rotate your phone to landscape for a wider photo.</p>}
              </> : <>
                <label className={styles.optionAction}><input type="checkbox" disabled={!!replacement} checked={!!replacement || reviewEveryPhoto} onChange={(event) => setReviewEveryPhoto(event.target.checked)} />Review every photo before saving</label>
                <button type="button" onClick={() => void toggleFullscreen()} className={styles.optionAction}>{isFullscreen ? <Minimize2 size={18} /> : <Maximize2 size={18} />}{isFullscreen ? "Exit fullscreen" : "Enter fullscreen"}</button>
                <label className={styles.optionAction}><Upload size={18} />Use phone camera<input type="file" accept="image/*" capture="environment" className="sr-only" onChange={useNativePhoto} /></label>
              </>}
            </div>
          </>}
        </dialog>
        {savedPreviewOpen && savedPhoto && <CapturedPhotoPreview file={savedPhoto.file} index={savedPhoto.number - 1} total={imageNumber - 1} view={savedPhoto.view} onClose={() => setSavedPreviewOpen(false)} onImageError={() => onDebugRef.current?.("Last photo preview failed.", `Photo ${savedPhoto.number}: ${savedPhoto.file.name}`)} />}
      </div>
    </div>
  );
}

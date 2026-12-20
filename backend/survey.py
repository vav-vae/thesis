"""Private, short-lived survey sessions for a single Railway worker."""
import asyncio
import os
from time import monotonic
from dataclasses import dataclass, field
from uuid import uuid4

import cv2
from fastapi import APIRouter, Depends, File, Form, HTTPException, Request, Response, UploadFile
from fastapi.concurrency import run_in_threadpool

if __package__:
    from .authorization import read_account
    from .services.panorama_service import reconstruct_hybrid_panorama, StitchingError
else:
    from authorization import read_account
    from services.panorama_service import reconstruct_hybrid_panorama, StitchingError

TTL = 30 * 60
MAX_POOL = 192 * 1024 * 1024
MAX_SESSION = 60 * 1024 * 1024


@dataclass
class Session:
    key: str = field(default_factory=lambda: uuid4().hex)
    photos: dict = field(default_factory=dict)
    state: str = "uploading"
    message: str = ""
    preview: bytes = b""
    attempt: int = 0
    started: float = 0
    changed: asyncio.Event = field(default_factory=asyncio.Event)
    timer: asyncio.TimerHandle | None = None

    def size(self):
        return len(self.preview) + sum(len(photo) for photo, _ in self.photos.values())


async def buyer(request: Request):
    claims = getattr(request.state, "firebase_user", None)
    if not claims:
        raise HTTPException(401, "Sign in to join the study.")
    uid = str(claims["sub"])
    account = await read_account(uid, request.headers.get("authorization", ""))
    if account.get("role") != "buyer" or account.get("accountStatus") == "inactive":
        raise HTTPException(403, "Use an active buyer account for the study.")
    return uid


def render(images, views, seed):
    # OpenCV RNG state belongs to the executing thread, which may be reused.
    cv2.setRNGSeed(seed)
    return reconstruct_hybrid_panorama(images, capture_views=views)


def survey_routes(decode, capacity, max_pixels, slots=1):
    router = APIRouter(prefix="/survey")
    sessions = {}
    jobs = {}
    average = 55.0

    def remove(uid, session):
        if sessions.get(uid) is session:
            del sessions[uid]
        if session.timer:
            session.timer.cancel()
        session.changed.set()
        session.photos.clear()
        session.preview = b""

    def expire(uid, session):
        if session.timer:
            session.timer.cancel()
        session.timer = asyncio.get_running_loop().call_later(TTL, remove, uid, session)

    def lookup(uid, key):
        session = sessions.get(uid)
        if not session or session.key != key:
            raise HTTPException(410, "This session expired. Start a new upload.")
        return session

    @router.get("/check")
    async def check(uid: str = Depends(buyer)):
        if os.getenv("SURVEY_DISABLED") == "1":
            raise HTTPException(503, "The study is closed.")
        return {"available": True}

    @router.post("/start")
    async def start(uid: str = Depends(buyer)):
        if os.getenv("SURVEY_DISABLED") == "1":
            raise HTTPException(503, "The study is closed.")
        current = sessions.get(uid)
        if current:
            if current.state in ("queued", "processing"):
                raise HTTPException(409, "Your previous tour is still processing.")
            remove(uid, current)
        if len(sessions) >= 60:
            raise HTTPException(503, "The study is busy. Keep your photos and retry shortly.")
        session = sessions[uid] = Session()
        expire(uid, session)
        return {"key": session.key}

    @router.post("/photo")
    async def photo(key: str, index: int, photos: list[UploadFile] = File(...),
                    views: list[str] = Form(...), uid: str = Depends(buyer)):
        if index < 0 or len(views) != len(photos) or len(photos) > 10 or any(
            v not in ("around", "top", "bottom") for v in views
        ):
            raise HTTPException(422, "Invalid photo group.")
        batch = {}
        for offset, upload in enumerate(photos):
            data = await upload.read()
            if len(data) < 3 or not data.startswith(b"\xff\xd8"):
                raise HTTPException(422, "Use camera JPEG photos.")
            batch[index + offset] = (data, views[offset])
        session = lookup(uid, key)
        if session.state != "uploading":
            raise HTTPException(409, "This upload is closed.")
        extra = sum(len(data) - len(session.photos.get(i, (b"",))[0]) for i, (data, _) in batch.items())
        if session.size() + extra > MAX_SESSION:
            raise HTTPException(413, "Photos exceed the 60 MB survey allowance.")
        if sum(s.size() for s in sessions.values()) + extra > MAX_POOL:
            raise HTTPException(503, "The study is busy. Keep this page open and retry shortly.")
        session.photos.update(batch)
        expire(uid, session)
        return {"saved": len(batch)}

    async def process(uid, session):
        nonlocal average
        try:
            async with capacity:
                if sessions.get(uid) is not session:
                    return
                session.state = "processing"
                session.started = monotonic()
                session.attempt = 1
                session.changed.set()
                count = len(session.photos)
                images, views = [], []
                for i in range(count):
                    if sessions.get(uid) is not session:
                        return
                    data, view = session.photos.pop(i)
                    image, _, _ = await decode(data, f"Photo {i+1}", expected_format="JPEG",
                                               working_pixel_limit=max_pixels // count)
                    images.append(image)
                    views.append(view)
                try:
                    pano, _, report = await run_in_threadpool(render, images, views, 42)
                except StitchingError as exc:
                    if not str(exc).startswith("Photo alignment is inconsistent") or sessions.get(uid) is not session:
                        raise
                    session.attempt = 2
                    session.changed.set()
                    pano, _, report = await run_in_threadpool(render, images, views, 137)
                if sessions.get(uid) is not session:
                    return
                ok, encoded = await run_in_threadpool(cv2.imencode, ".jpg", pano, [cv2.IMWRITE_JPEG_QUALITY, 94])
                if not ok:
                    raise RuntimeError("Encoding failed")
                session.preview = encoded.tobytes()
                if "tile_floor_repair" in report.get("ai_completion_method", ""):
                    session.message = (
                        "Part of the floor was reconstructed to hide a likely photographer and shadow. "
                        "Reconstructed details are estimates. Check the floor before rating the tour."
                    )
                elif report["ai_completion_used"]:
                    session.message = "Some image gaps were filled. Check the preview for estimated details."
                else:
                    session.message = "This preview uses captured photos. Uncaptured areas may appear blank."
                session.state = "ready"
                average = 0.7 * average + 0.3 * (monotonic() - session.started)
        except (HTTPException, StitchingError) as exc:
            session.state = "failed"
            session.message = exc.detail if isinstance(exc, HTTPException) else str(exc)
        except Exception:
            session.state = "failed"
            session.message = "Generation failed. Retry or continue to the questionnaire."
        finally:
            session.changed.set()
            session.photos.clear()
            if sessions.get(uid) is session:
                expire(uid, session)

    @router.post("/generate", status_code=202)
    async def generate(key: str, count: int, uid: str = Depends(buyer)):
        session = lookup(uid, key)
        if session.state != "uploading":
            return {"state": session.state}
        if count < 6 or len(session.photos) != count or max(session.photos) != count - 1:
            raise HTTPException(422, "Upload the complete photo set first.")
        if {view for _, view in session.photos.values()} != {"around", "top", "bottom"}:
            raise HTTPException(422, "Include walls, ceiling and floor.")
        if len(jobs) >= 12:
            raise HTTPException(503, "The queue is full. Keep this page open and retry in a minute.")
        session.state = "queued"
        session.timer.cancel()
        task = asyncio.create_task(process(uid, session))
        jobs[task] = session
        task.add_done_callback(jobs.pop)
        return {"state": session.state}

    @router.get("/status")
    async def status(key: str, wait: bool = False, uid: str = Depends(buyer)):
        session = lookup(uid, key)
        if wait and session.state in ("processing", "queued"):
            session.changed.clear()
            try:
                await asyncio.wait_for(session.changed.wait(), timeout=12)
            except asyncio.TimeoutError:
                pass
            session = lookup(uid, key)
        position = eta = 0
        if session.state == "queued":
            now = monotonic()
            delays = [max(5, average * job.attempt - (now - job.started))
                      for job in jobs.values() if job.state == "processing"]
            delays.extend([0] * (slots - len(delays)))
            for job in jobs.values():
                if job.state != "queued" or not job.photos:
                    continue
                position += 1
                first = delays.index(min(delays))
                if job is session:
                    eta = max(5, round(delays[first]))
                    break
                delays[first] += average
        return {"state": session.state, "message": session.message, "attempt": session.attempt,
                "queue_position": position, "estimated_wait_seconds": eta, "slots": slots}

    @router.get("/preview")
    async def preview(key: str, uid: str = Depends(buyer)):
        session = lookup(uid, key)
        if session.state != "ready":
            raise HTTPException(409, "The preview is not ready.")
        return Response(session.preview, media_type="image/jpeg", headers={"Cache-Control": "private, no-store"})

    @router.delete("/session")
    async def close(key: str, uid: str = Depends(buyer)):
        remove(uid, lookup(uid, key))
        return Response(status_code=204)

    return router

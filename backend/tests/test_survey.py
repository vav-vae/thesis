import asyncio
import unittest
from unittest.mock import patch

import httpx
import numpy as np

from backend.main import app


class SurveyTests(unittest.IsolatedAsyncioTestCase):
    async def asyncSetUp(self):
        self.client = httpx.AsyncClient(transport=httpx.ASGITransport(app=app),
                                        base_url="https://test", headers={"Authorization": "Bearer study.test"})
        self.addAsyncCleanup(self.client.aclose)
        self.verify = self.enterContext(patch("backend.security.FirebaseTokenVerifier.verify", return_value={"sub": "buyer1"}))
        self.account = self.enterContext(patch("backend.survey.read_account", return_value={"role": "buyer"}))

    async def begin(self):
        response = await self.client.post("/survey/start")
        self.assertEqual(response.status_code, 200)
        return "?key=" + response.json()["key"]

    async def batch(self, key, views):
        files = []
        for view in views:
            files.extend([("views", (None, view)), ("photos", ("x.jpg", b"\xff\xd8test", "image/jpeg"))])
        return await self.client.post("/survey/photo" + key + "&index=0", files=files)

    async def test_requires_active_buyer(self):
        self.client.headers.clear()
        self.assertEqual((await self.client.post("/survey/start")).status_code, 401)
        self.client.headers["Authorization"] = "Bearer study.test"
        for profile in [{"role": "buyer", "accountStatus": "inactive"}, {"role": "broker"}, {}]:
            self.account.return_value = profile
            self.assertEqual((await self.client.post("/survey/start")).status_code, 403)

    async def test_study_availability_and_broker_boundary(self):
        import os
        self.assertEqual((await self.client.get("/survey/check")).status_code, 200)
        with patch.dict(os.environ, {"SURVEY_DISABLED": "1"}):
            self.assertEqual((await self.client.get("/survey/check")).status_code, 503)
            self.assertEqual((await self.client.post("/survey/start")).status_code, 503)
        with patch("backend.authorization.read_account", return_value={"role": "buyer"}):
            self.assertEqual((await self.client.post("/reconstruct/hybrid/remote", json={})).status_code, 403)

    async def test_other_buyers_cannot_access_or_clear_session(self):
        key = await self.begin()
        self.verify.return_value = {"sub": "buyer2"}
        for method, route in [("GET", "status"), ("GET", "preview"), ("DELETE", "session")]:
            self.assertEqual((await self.client.request(method, "/survey/" + route + key)).status_code, 410)
        self.verify.return_value = {"sub": "buyer1"}
        self.assertEqual((await self.client.get("/survey/status" + key)).status_code, 200)
        self.assertEqual((await self.client.delete("/survey/session" + key)).status_code, 204)

    async def test_invalid_or_incomplete_capture_stays_out_of_processor(self):
        key = await self.begin()
        self.assertEqual((await self.batch(key, ["invalid"])).status_code, 422)
        self.assertEqual((await self.batch(key, ["around"] * 6)).status_code, 200)
        for count in (6, 7):
            result = await self.client.post("/survey/generate" + key + "&count=" + str(count))
            self.assertEqual(result.status_code, 422)
        await self.client.delete("/survey/session" + key)

    async def test_retry_and_expiry(self):
        with patch("backend.survey.TTL", .1):
            key = await self.begin()
            for _ in range(2):
                self.assertEqual((await self.batch(key, ["around", "bottom", "top"])).status_code, 200)
            await asyncio.sleep(.15)
            self.assertEqual((await self.client.get("/survey/status" + key)).status_code, 410)

    async def test_private_preview_and_removal(self):
        from backend.survey import survey_routes
        from fastapi import FastAPI
        from backend.survey import buyer

        image = np.zeros((16, 32, 3), np.uint8)
        async def decode(*args, **kwargs):
            return image, 1, 512

        app_test = FastAPI()
        app_test.include_router(survey_routes(decode, asyncio.Semaphore(1), 1000000))
        app_test.dependency_overrides[buyer] = lambda: "buyer"
        async with httpx.AsyncClient(transport=httpx.ASGITransport(app=app_test), base_url="https://test") as client:
            self.client = client
            key = await self.begin()
            views = ["around", "top", "bottom"] * 2
            with patch("backend.survey.reconstruct_hybrid_panorama", return_value=(image, None, {"ai_completion_used": False})) as render:
                for _ in range(2):
                    self.assertEqual((await self.batch(key, views)).status_code, 200)
                for _ in range(2):
                    self.assertEqual((await client.post("/survey/generate" + key + "&count=6")).status_code, 202)
                for _ in range(50):
                    if (await client.get("/survey/status" + key)).json()["state"] == "ready":
                        break
                    await asyncio.sleep(.01)
                render.assert_called_once()
                self.assertEqual(render.call_args.kwargs["capture_views"], views)
                response = await client.get("/survey/preview" + key)
                self.assertEqual(response.headers["content-type"], "image/jpeg")
                self.assertIn("no-store", response.headers["cache-control"])
                await client.delete("/survey/session" + key)
                self.assertEqual((await client.get("/survey/preview" + key)).status_code, 410)

    async def test_queue_and_alignment_retry(self):
        from fastapi import FastAPI
        from backend.survey import buyer, survey_routes, StitchingError
        image = np.zeros((16, 32, 3), np.uint8)

        async def decode(*args, **kwargs):
            return image, 1, 512

        gate = asyncio.Semaphore(0)
        api = FastAPI()
        api.include_router(survey_routes(decode, gate, 1000000))
        api.dependency_overrides[buyer] = lambda: uid
        keys = []
        async with httpx.AsyncClient(transport=httpx.ASGITransport(app=api), base_url="https://test") as client:
            self.client = client
            for uid in range(10):
                key = await self.begin()
                keys.append(key)
                await self.batch(key, ["around", "top", "bottom"] * 2)
                await client.post("/survey/generate" + key + "&count=6")
                info = (await client.get("/survey/status" + key)).json()
                self.assertEqual(info["queue_position"], uid + 1)
                self.assertGreater(info["estimated_wait_seconds"], 0)
            for uid in range(9):
                await client.delete("/survey/session" + keys[uid])
            uid = 9
            with patch("backend.survey.reconstruct_hybrid_panorama", side_effect=[
                StitchingError("Photo alignment is inconsistent"),
                (image, None, {"ai_completion_used": False})
            ]) as render:
                gate.release()
                for _ in range(100):
                    info = (await client.get("/survey/status" + key)).json()
                    if info["state"] == "ready":
                        break
                    await asyncio.sleep(.01)
                self.assertEqual(info["state"], "ready")
                self.assertEqual(info["attempt"], 2)
                self.assertEqual(render.call_count, 2)

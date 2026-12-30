import subprocess
import sys
import unittest
from pathlib import Path


class WorkerLoggingTests(unittest.TestCase):
    def test_completion_requires_durable_save_under_uvicorn(self):
        # Exercise Uvicorn's default process logging without assertLogs, which
        # would change the worker's effective level and hide missing records.
        program = """
import asyncio, uvicorn
from contextlib import asynccontextmanager
from fastapi import FastAPI
from uuid import uuid4

class FakeStore:
    async def save(self, key, job):
        if job['status'] == 'completed':
            if key == failed:
                raise RuntimeError('simulated write failure')
            print('saved', key, flush=True)

async def rebuild(progress):
    progress('fixture')
    await asyncio.sleep(.01)
    return {'panorama_url':'private-fixture'}

good, failed = str(uuid4()), str(uuid4())
@asynccontextmanager
async def lifespan(app):
    from panorama_jobs import run_job
    for key in (good, failed):
        try:
            await run_job(FakeStore(), {'id':key,'requestId':str(uuid4())}, rebuild)
        except RuntimeError:
            print('failed-save', key, flush=True)
    server.should_exit = True
    yield

app = FastAPI(lifespan=lifespan)
server = uvicorn.Server(uvicorn.Config(app, host='127.0.0.1', port=0, workers=1,
                        proxy_headers=False, timeout_graceful_shutdown=300))
server.run()
"""
        result = subprocess.run([sys.executable, '-B', '-c', program],
                                cwd=Path(__file__).resolve().parents[1],
                                stdout=subprocess.PIPE, stderr=subprocess.STDOUT,
                                text=True, timeout=30)
        output = result.stdout
        self.assertEqual(result.returncode, 0, output)
        self.assertIn('failed-save ', output)
        self.assertEqual(output.count('panorama_job_complete '), 1, output)
        self.assertLess(output.index('saved '), output.index('panorama_job_complete '))
        saved_id = output.split('saved ')[1].split()[0]
        self.assertIn('panorama_job_complete job_id=' + saved_id, output)
        self.assertNotIn('private-fixture', output)

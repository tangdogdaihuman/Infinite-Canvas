import asyncio
import json
import sys
import tempfile
import unittest
from builtins import open as open_file
from pathlib import Path
from unittest.mock import patch

import httpx

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
import main


class CanvasPersistenceTests(unittest.IsolatedAsyncioTestCase):
    async def asyncSetUp(self):
        temp = tempfile.TemporaryDirectory()
        self.addCleanup(temp.cleanup)
        self.start_patch(patch.object(main, "CANVAS_DIR", temp.name))
        self.start_patch(patch.object(main, "PROJECTS_PATH", str(Path(temp.name) / "projects-store")))
        self.clock = self.start_patch(patch.object(main, "now_ms", return_value=1_000))
        self.client = httpx.AsyncClient(
            transport=httpx.ASGITransport(app=main.app), base_url="http://testserver"
        )
        self.addAsyncCleanup(self.client.aclose)

    def start_patch(self, patcher):
        self.addCleanup(patcher.stop)
        return patcher.start()

    async def create_canvas(self, **fields):
        response = await self.client.post("/api/canvases", json=fields)
        response.raise_for_status()
        return response.json()["canvas"]

    async def test_same_millisecond_save_rejects_the_previous_version(self):
        canvas = await self.create_canvas(title="Original", icon="layers")
        path = f"/api/canvases/{canvas['id']}"
        original_revision = canvas["updated_at"]
        body = {"nodes": [{"id": "saved"}], "base_updated_at": original_revision}

        saved = (await self.client.put(path, json=body)).raise_for_status().json()["canvas"]
        self.assertGreater(saved["updated_at"], original_revision)
        self.assertEqual((saved["title"], saved["icon"]), ("Original", "layers"))
        rejected = await self.client.put(path, json={**body, "nodes": []})

        self.assertEqual(rejected.status_code, 409)
        self.assertEqual(rejected.json()["detail"]["canvas"]["nodes"], [{"id": "saved"}])

    async def test_touch_updates_recent_order_without_invalidating_a_save(self):
        first = await self.create_canvas()
        self.clock.return_value = 2_000
        await self.create_canvas()
        self.clock.return_value = 3_000
        path = f"/api/canvases/{first['id']}"

        touched = (await self.client.post(f"{path}/touch")).raise_for_status().json()
        records = (await self.client.get("/api/canvases")).raise_for_status().json()["canvases"]

        self.assertEqual(touched["updated_at"], first["updated_at"])
        self.assertEqual(records[0]["id"], first["id"])
        self.assertEqual(records[0]["last_activity_at"], 3_000)
        (await self.client.put(path, json={"base_updated_at": first["updated_at"]})).raise_for_status()

    async def test_renaming_prevents_a_stale_save_without_changing_recent_order(self):
        canvas = await self.create_canvas(title="Original")
        self.clock.return_value = 2_000
        path = f"/api/canvases/{canvas['id']}"

        renamed = (await self.client.post(f"{path}/meta", json={"title": "Renamed"})).raise_for_status()
        renamed = renamed.json()["canvas"]
        rejected = await self.client.put(path, json={"title": "Original", "base_updated_at": canvas["updated_at"]})

        self.assertEqual(renamed["last_activity_at"], canvas["last_activity_at"])
        self.assertEqual(rejected.status_code, 409)
        self.assertEqual(rejected.json()["detail"]["canvas"]["title"], "Renamed")

    async def test_failed_replace_preserves_the_saved_canvas(self):
        canvas = await self.create_canvas()
        path = Path(main.canvas_path(canvas["id"]))
        with patch.object(main.os, "replace", side_effect=OSError("interrupted")):
            with self.assertRaises(OSError):
                main.save_canvas({**canvas, "nodes": [{"id": "unsaved"}]})

        self.assertEqual(json.loads(path.read_text(encoding="utf-8")), canvas)
        self.assertEqual(list(path.parent.iterdir()), [path])

    async def test_atomic_save_recovers_from_a_transient_windows_file_lock(self):
        canvas = await self.create_canvas()
        path = Path(main.canvas_path(canvas["id"]))
        replace = main.os.replace
        busy = PermissionError("temporarily locked")
        busy.winerror = 5
        attempts = 0

        def replace_when_released(source, dest):
            nonlocal attempts
            attempts += 1
            if attempts < 3:
                raise busy
            replace(source, dest)

        with patch.object(main.os, "replace", side_effect=replace_when_released):
            main.save_canvas({**canvas, "nodes": [{"id": "retained"}]})
        self.assertEqual(attempts, 3)
        self.assertEqual(json.loads(path.read_text(encoding="utf-8"))["nodes"], [{"id": "retained"}])
        self.assertEqual(list(path.parent.iterdir()), [path])

    async def test_stale_trash_action_cannot_purge_a_restored_canvas(self):
        canvas = await self.create_canvas()
        path = f"/api/canvases/{canvas['id']}"
        (await self.client.delete(path)).raise_for_status()
        (await self.client.post(f"{path}/restore")).raise_for_status()

        self.assertEqual((await self.client.delete(f"{path}/purge")).status_code, 409)
        self.assertEqual((await self.client.get(path)).status_code, 200)

    async def test_interrupted_project_removal_can_be_retried(self):
        created = (await self.client.post("/api/projects", json={"name": "Project"})).raise_for_status()
        project_id = created.json()["project"]["id"]
        path = f"/api/projects/{project_id}"
        canvas = await self.create_canvas(project=project_id)

        with patch.object(main.os, "replace", side_effect=OSError("interrupted")):
            with self.assertRaises(OSError):
                await self.client.delete(path)

        projects = (await self.client.get("/api/projects")).raise_for_status().json()["projects"]
        self.assertIn(project_id, [project["id"] for project in projects])
        (await self.client.delete(path)).raise_for_status()
        saved = (await self.client.get(f"/api/canvases/{canvas['id']}")).raise_for_status().json()["canvas"]
        self.assertEqual(saved["project"], main.DEFAULT_PROJECT_ID)

    async def test_project_is_kept_when_a_canvas_cannot_be_read(self):
        created = (await self.client.post("/api/projects", json={"name": "Project"})).raise_for_status()
        project_id = created.json()["project"]["id"]
        canvas = await self.create_canvas(project=project_id)
        canvas_path = main.canvas_path(canvas["id"])

        def temporarily_unreadable(path, *args, **kwargs):
            if path == canvas_path:
                raise PermissionError("temporary read failure")
            return open_file(path, *args, **kwargs)

        with patch.object(main, "open", temporarily_unreadable, create=True):
            with self.assertRaises(PermissionError):
                await self.client.delete(f"/api/projects/{project_id}")

        projects = (await self.client.get("/api/projects")).raise_for_status().json()["projects"]
        self.assertIn(project_id, [project["id"] for project in projects])

    async def test_canvas_save_succeeds_when_a_watching_socket_closes(self):
        canvas = await self.create_canvas()
        path = f"/api/canvases/{canvas['id']}"
        started, closed = asyncio.Event(), asyncio.Event()

        class ClosingSocket:
            async def accept(self):
                pass

            async def send_text(self, message):
                if json.loads(message)["type"] == "canvas_updated":
                    started.set()
                    await closed.wait()
                    raise OSError("socket closed")

        watcher = ClosingSocket()
        manager = main.ConnectionManager()
        await manager.connect(watcher, "watcher")
        with patch.object(main, "manager", manager):
            saving = asyncio.create_task(self.client.put(path, json={"nodes": [{"id": "saved"}]}))
            try:
                await asyncio.wait_for(started.wait(), timeout=2)
                await manager.disconnect(watcher, "watcher")
            finally:
                closed.set()
            response = await saving

        self.assertEqual(response.status_code, 200)
        self.assertEqual(response.json()["canvas"]["nodes"], [{"id": "saved"}])

import asyncio
import base64
import io
import json
import sys
import tempfile
import unittest
import zipfile
from pathlib import Path
from unittest.mock import AsyncMock, patch

import httpx
from PIL import Image

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
import main


class CanvasStorageTests(unittest.IsolatedAsyncioTestCase):
    async def asyncSetUp(self):
        temporary = tempfile.TemporaryDirectory()
        self.addCleanup(temporary.cleanup)
        root = Path(temporary.name)
        self.assets = root / "assets"
        self.legacy = root / "output"
        self.upload = root / "custom-upload"
        self.generated = root / "custom-generated"
        for folder in (self.assets, self.legacy, self.upload, self.generated):
            folder.mkdir()
        settings = patch.multiple(
            main,
            ASSETS_DIR=str(self.assets),
            OUTPUT_DIR=str(self.legacy),
            OUTPUT_INPUT_DIR=str(self.upload),
            OUTPUT_OUTPUT_DIR=str(self.generated),
        )
        settings.start()
        self.addCleanup(settings.stop)
        self.client = httpx.AsyncClient(
            transport=httpx.ASGITransport(app=main.app), base_url="http://test"
        )
        self.addAsyncCleanup(self.client.aclose)
        self.filename = "result image #1.png"
        self.image = self.generated / self.filename
        with Image.new("RGB", (2, 2), "red") as image:
            image.save(self.image)
        self.image_bytes = self.image.read_bytes()
        self.url = main.output_url_for(self.filename)
        self.node = {"id": "image-node", "images": [{"url": self.url}]}

    def test_legacy_output_lookup_prefers_the_mounted_directory(self):
        legacy = self.legacy / "shared.png"
        legacy.write_bytes(b"legacy")
        (self.generated / "shared.png").write_bytes(b"generated")

        self.assertEqual(main.output_file_from_url("/output/shared.png"), str(legacy))
        self.assertEqual(main.output_file_from_url("/output/result%20image%20%231.png"), str(self.image))

    async def test_custom_storage_assets_are_indexed_and_checked(self):
        self.assertEqual(self.url, "/api/storage-files/generated/result%20image%20%231.png")
        canvas = {"id": "canvas", "nodes": [self.node]}
        self.assertEqual([item["url"] for item in main.extract_canvas_assets(canvas)], [self.url])

        missing = main.output_url_for("missing.png")
        response = await self.client.post("/api/canvas-assets/check", json={"urls": [self.url, missing]})

        self.assertEqual(response.status_code, 200)
        self.assertEqual(response.json(), {"exists": {self.url: True, missing: False}})

    def test_directory_is_not_accepted_as_an_image_reference(self):
        (self.generated / "folder.png").mkdir()
        url = "/api/storage-files/generated/folder.png"

        self.assertFalse(main.is_image_reference_value(url))

    async def test_workflow_round_trip_with_custom_storage(self):
        response = await self.client.post(
            "/api/canvas-workflows/export", json={"nodes": [self.node], "include_resources": True}
        )
        self.assertEqual(response.status_code, 200)
        with zipfile.ZipFile(io.BytesIO(response.content)) as archive:
            workflow = json.loads(archive.read("workflow.json"))
            resource, = workflow["resources"]
            self.assertEqual(resource["url"], self.url)
            self.assertEqual(archive.read(resource["archive"]), self.image_bytes)

        imported = await self.client.post(
            "/api/canvas-workflows/import",
            files={"file": ("workflow.zip", response.content, "application/zip")},
        )
        self.assertEqual(imported.status_code, 200)
        url = imported.json()["nodes"][0]["images"][0]["url"]
        self.assertTrue(url.startswith("/api/storage-files/upload/workflow_import_"), url)
        self.assertTrue(url.endswith("_result%20image%20%231.png"), url)
        asset = await self.client.get(url)
        self.assertEqual(asset.status_code, 200)
        self.assertEqual(asset.content, self.image_bytes)

    async def test_custom_storage_media_resolves_for_provider_inputs(self):
        self.assertEqual(await main.codex_prepare_local_media(self.url), (str(self.image), []))
        self.assertEqual(await main.jimeng_prepare_local_media(self.url), (str(self.image), []))
        self.assertEqual(main.runninghub_local_asset_path(self.url), str(self.image))
        self.assertEqual(main.local_media_path_for_cloud_upload(self.url), str(self.image))
        self.assertEqual(main.openai_video_proxy_local_image_path(self.url), str(self.image))
        self.assertEqual(
            main.media_reference_to_url(self.url),
            "data:image/png;base64," + base64.b64encode(self.image_bytes).decode("ascii"),
        )
        self.assertTrue(main.volcengine_media_reference_url(self.url).startswith("data:image/"))
        self.assertTrue(main.modelscope_image_url(self.url).startswith("data:image/"))

    async def test_converted_image_stays_in_custom_storage(self):
        url = main.convert_output_to_jpg(self.url)
        self.assertEqual(url, "/api/storage-files/generated/result%20image%20%231.jpg")
        response = await self.client.get(url)
        self.assertEqual(response.status_code, 200)
        self.assertEqual(response.headers["content-type"], "image/jpeg")

    async def test_legacy_output_reference_converts_to_a_reachable_url(self):
        url = main.convert_output_to_jpg("/output/result%20image%20%231.png")

        self.assertEqual(url, "/api/storage-files/generated/result%20image%20%231.jpg")
        response = await self.client.get(url)
        self.assertEqual(response.status_code, 200)
        self.assertEqual(response.headers["content-type"], "image/jpeg")

    async def test_legacy_jpeg_reference_uses_its_actual_storage_location(self):
        with Image.new("RGB", (2, 2), "red") as image:
            image.save(self.generated / "previous.jpg")

        url = main.convert_output_to_jpg("/output/previous.jpg")

        self.assertEqual(url, "/api/storage-files/generated/previous.jpg")
        self.assertEqual((await self.client.get(url)).status_code, 200)

    async def assert_asset_additions_survive_overlap(self, slow_batch):
        library_dir = self.assets / "library"
        library_dir.mkdir()
        started, resume = asyncio.Event(), asyncio.Event()

        async def classify(path):
            if Path(path).stem.endswith("_slow"):
                started.set()
                await resume.wait()

        async def add(name, batch=False):
            destination = {"library_id": "default", "category_id": "characters"}
            asset = {"url": self.url, "name": name}
            if batch:
                return await self.client.post("/api/asset-library/items/batch", json={**destination, "items": [asset]})
            return await self.client.post("/api/asset-library/items", json={**destination, **asset})

        with (
            patch.object(main, "DATA_DIR", str(self.assets)),
            patch.object(main, "ASSET_LIBRARY_DIR", str(library_dir)),
            patch.object(main, "ASSET_LIBRARY_PATH", str(self.assets / "library.json")),
            patch.object(main, "classify_asset_image_best_effort", side_effect=classify),
        ):
            slow = asyncio.create_task(add("slow", batch=slow_batch))
            try:
                await asyncio.wait_for(started.wait(), timeout=2)
                (await add("fast", batch=not slow_batch)).raise_for_status()
                renamed = await self.client.patch("/api/asset-library/categories/characters", json={"name": "Renamed"})
                renamed.raise_for_status()
            finally:
                resume.set()
                (await slow).raise_for_status()
            library = (await self.client.get("/api/asset-library")).raise_for_status().json()["library"]

        category = next(category for category in library["categories"] if category["id"] == "characters")
        self.assertEqual(category["name"], "Renamed")
        self.assertCountEqual([item["name"] for item in category["items"]], ["slow", "fast"])
        self.assertEqual(len(list(library_dir.iterdir())), 2)

    async def test_single_asset_save_preserves_concurrent_batch_and_category_rename(self):
        await self.assert_asset_additions_survive_overlap(slow_batch=False)

    async def test_batch_asset_save_preserves_concurrent_single_save_and_category_rename(self):
        await self.assert_asset_additions_survive_overlap(slow_batch=True)

    def asset_library_overrides(self):
        library_dir = self.assets / "library"
        library_dir.mkdir()
        return patch.multiple(
            main,
            DATA_DIR=str(self.assets),
            ASSET_LIBRARY_DIR=str(library_dir),
            ASSET_LIBRARY_PATH=str(self.assets / "library.json"),
            classify_asset_image_best_effort=AsyncMock(return_value=None),
        )

    async def add_library_asset(self, name):
        response = await self.client.post(
            "/api/asset-library/items",
            json={"library_id": "default", "category_id": "characters", "url": self.url, "name": name},
        )
        return response.raise_for_status().json()["item"]

    async def test_asset_classification_preserves_edits_and_does_not_restore_deleted_item(self):
        started, resume = asyncio.Event(), asyncio.Event()
        classification = {"summary": "classified"}

        async def classify(path, *_):
            if Path(path).stem.endswith("_removed"):
                started.set()
                await resume.wait()
            return classification

        with self.asset_library_overrides(), patch.object(main, "classify_image_with_provider", side_effect=classify):
            removed = await self.add_library_asset("removed")
            kept = await self.add_library_asset("kept")
            pending = asyncio.create_task(self.client.post(
                "/api/asset-library/items/classify", json={"ids": [removed["id"], kept["id"]]},
            ))
            try:
                await asyncio.wait_for(started.wait(), timeout=2)
                (await self.client.delete(f"/api/asset-library/items/{removed['id']}")).raise_for_status()
                (await self.client.patch(f"/api/asset-library/items/{kept['id']}", json={"name": "Renamed"})).raise_for_status()
                added = await self.add_library_asset("new")
            finally:
                resume.set()
                result = (await pending).raise_for_status().json()
            library = (await self.client.get("/api/asset-library")).raise_for_status().json()["library"]

        self.assertEqual(result["count"], 1)
        self.assertFalse(result["items"][0]["ok"])
        self.assertIsNone(main.find_asset_item_in_library(library, removed["id"]))
        self.assertIsNotNone(main.find_asset_item_in_library(library, added["id"]))
        saved = main.find_asset_item_in_library(library, kept["id"])
        self.assertEqual((saved["name"], saved["classification"]), ("Renamed", classification))

    async def test_avatar_registration_preserves_edits_made_during_submission(self):
        started, resume = asyncio.Event(), asyncio.Event()

        async def submit(*args, **kwargs):
            started.set()
            await resume.wait()
            return "task-new"

        with self.asset_library_overrides(), patch.multiple(
            main,
            get_api_provider=lambda provider_id: {"id": provider_id, "protocol": "apimart"},
            upload_media_for_apimart=AsyncMock(return_value="https://media.example/image.png"),
            submit_apimart_avatar_asset=submit,
        ):
            target = await self.add_library_asset("portrait")
            item_url = f"/api/asset-library/items/{target['id']}"
            pending = asyncio.create_task(self.client.post(f"{item_url}/register-avatar", json={"provider_id": "mock"}))
            try:
                await asyncio.wait_for(started.wait(), timeout=2)
                (await self.client.patch(item_url, json={"name": "Renamed"})).raise_for_status()
                added = await self.add_library_asset("new")
            finally:
                resume.set()
                result = (await pending).raise_for_status().json()
            library = (await self.client.get("/api/asset-library")).raise_for_status().json()["library"]

        self.assertEqual(result["item"]["name"], "Renamed")
        self.assertEqual(result["item"]["registrations"]["apimart"]["task_id"], "task-new")
        self.assertIsNotNone(main.find_asset_item_in_library(library, added["id"]))

    async def test_avatar_status_does_not_overwrite_a_newer_registration(self):
        started, resume = asyncio.Event(), asyncio.Event()

        async def check(_, task_id):
            if task_id == "task-old":
                started.set()
                await resume.wait()
            return {"status": "Active", "asset_uri": f"asset://{task_id}"}

        with self.asset_library_overrides(), patch.multiple(
            main,
            get_api_provider=lambda provider_id: {"id": provider_id, "protocol": "apimart"},
            upload_media_for_apimart=AsyncMock(return_value="https://media.example/image.png"),
            submit_apimart_avatar_asset=AsyncMock(side_effect=["task-old", "task-new"]),
            check_apimart_avatar_task=check,
        ):
            target = await self.add_library_asset("portrait")
            item_url = f"/api/asset-library/items/{target['id']}"
            payload = {"provider_id": "mock"}
            (await self.client.post(f"{item_url}/register-avatar", json=payload)).raise_for_status()
            pending = asyncio.create_task(self.client.post(f"{item_url}/avatar-status", json=payload))
            try:
                await asyncio.wait_for(started.wait(), timeout=2)
                (await self.client.post(f"{item_url}/register-avatar", json=payload)).raise_for_status()
                (await self.client.patch(item_url, json={"name": "Renamed"})).raise_for_status()
            finally:
                resume.set()
                stale = (await pending).raise_for_status().json()["item"]
            current = (await self.client.post(f"{item_url}/avatar-status", json=payload)).raise_for_status().json()["item"]

        self.assertEqual(stale["name"], "Renamed")
        self.assertEqual(stale["registrations"]["apimart"]["task_id"], "task-new")
        self.assertEqual(stale["registrations"]["apimart"]["status"], "Processing")
        self.assertEqual(current["registrations"]["apimart"]["asset_uri"], "asset://task-new")

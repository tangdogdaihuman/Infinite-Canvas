import base64
import io
import json
import sys
import tempfile
import unittest
import zipfile
from pathlib import Path
from unittest.mock import patch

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

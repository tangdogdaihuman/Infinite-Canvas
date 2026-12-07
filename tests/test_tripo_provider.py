import asyncio
import json
import sys
import tempfile
import unittest
from pathlib import Path
from unittest.mock import AsyncMock, patch

import httpx
from fastapi import HTTPException

# The bundled Windows Python leaves the repository out of sys.path.
sys.path.insert(0, str(Path(__file__).resolve().parents[1]))

from providers.tripo import events, outputs, service, store
from providers.tripo.router import tripo_tasks_query


def mock_client(handler):
    client_class = httpx.AsyncClient
    return patch.object(
        httpx,
        "AsyncClient",
        side_effect=lambda **kwargs: client_class(transport=httpx.MockTransport(handler), **kwargs),
    )


class TripoDownloadTests(unittest.IsolatedAsyncioTestCase):
    async def test_simultaneous_downloads_preserve_both_files(self):
        async def respond(request):
            await asyncio.sleep(0)
            return httpx.Response(200, content=b"glTF" + request.url.path.encode())

        with tempfile.TemporaryDirectory() as folder, mock_client(respond):
            with patch.object(outputs, "TRIPO_OUTPUT_DIR", folder), patch.object(outputs.time, "time", return_value=100):
                first, second = await asyncio.gather(
                    outputs.download_remote("https://cdn.example/one.glb"),
                    outputs.download_remote("https://cdn.example/two.glb"),
                )
            self.assertNotEqual(first["url"], second["url"])
            self.assertEqual(Path(folder, first["name"]).read_bytes(), b"glTF/one.glb")
            self.assertEqual(Path(folder, second["name"]).read_bytes(), b"glTF/two.glb")

    async def test_redirect_preserves_zip_based_model_formats(self):
        def respond(request):
            if request.url.path != "/final.zip":
                return httpx.Response(302, headers={"Location": "/final.zip"})
            return httpx.Response(200, content=b"PK\x03\x04")

        with tempfile.TemporaryDirectory() as folder, mock_client(respond), patch.object(outputs, "TRIPO_OUTPUT_DIR", folder):
            for ext in (".usdz", ".3mf"):
                with self.subTest(ext=ext):
                    result = await outputs.download_remote(f"https://cdn.example/model{ext}?token=value")
                    self.assertEqual(Path(result["name"]).suffix, ext)

    async def test_redirect_is_validated_before_request(self):
        def respond(request):
            self.assertEqual(str(request.url), "https://cdn.example/start")
            return httpx.Response(302, headers={"Location": "https://other.example/final"})

        validate = outputs._assert_public_url

        def validate_redirect(url):
            if url == "https://other.example/final":
                raise HTTPException(status_code=400)
            validate(url)

        with mock_client(respond), patch.object(outputs, "_assert_public_url", side_effect=validate_redirect):
            with self.assertRaises(HTTPException) as raised:
                await outputs.download_remote("https://cdn.example/start")
            self.assertEqual(raised.exception.status_code, 400)


class TripoTaskTests(unittest.IsolatedAsyncioTestCase):
    async def test_upload_rejects_invalid_field_types_and_base64(self):
        def unexpected_request(_):
            self.fail("Invalid upload must fail before an upstream request")

        with mock_client(unexpected_request), patch.dict("os.environ", {"TRIPO_API_KEY": "test-key"}):
            for payload in (
                {"name": 123, "data_base64": "aW1hZ2U="},
                {"data_base64": ["aW1hZ2U="]},
                {"data_base64": "aW!1hZ2U="},
            ):
                with self.subTest(payload=payload):
                    with self.assertRaises(HTTPException) as raised:
                        await service.upload_image(payload)
                    self.assertEqual(raised.exception.status_code, 400)

    async def test_convert_rejects_non_finite_numbers_before_submission(self):
        def unexpected_request(_):
            self.fail("Invalid export parameters must fail before an upstream request")

        with mock_client(unexpected_request), patch.dict("os.environ", {"TRIPO_API_KEY": "test-key"}):
            for value in ("nan", "1e309"):
                with self.subTest(value=value):
                    with self.assertRaises(HTTPException) as raised:
                        await service.submit_capability("convert", {"original_task_id": "task-a", "scale_factor": value})
                    self.assertEqual(raised.exception.status_code, 400)

    async def test_invalid_upstream_body_returns_gateway_error(self):
        with mock_client(lambda _: httpx.Response(200, text="Maintenance")):
            with patch.dict("os.environ", {"TRIPO_API_KEY": "test-key"}):
                with self.assertRaises(HTTPException) as raised:
                    await service.query_task("task-a")
        self.assertEqual(raised.exception.status_code, 502)

    async def test_transport_timeout_returns_gateway_timeout(self):
        def respond(request):
            raise httpx.ReadTimeout("timed out", request=request)

        with mock_client(respond), patch.dict("os.environ", {"TRIPO_API_KEY": "test-key"}):
            with self.assertRaises(HTTPException) as raised:
                await service.balance()
        self.assertEqual(raised.exception.status_code, 504)

    async def test_batch_query_updates_task_archive(self):
        tasks = [{"task_id": "task-a", "status": "success", "progress": 100, "credits_consumed": 5}]

        def respond(request):
            self.assertEqual(request.url.path.split("/")[-2:], ["tasks", "list"])
            self.assertEqual(json.loads(request.content), {"task_ids": ["task-a"]})
            return httpx.Response(200, json={"code": 0, "data": tasks})

        with tempfile.TemporaryDirectory() as folder, mock_client(respond):
            with (
                patch.object(store, "STORE_FILE", str(Path(folder, "tripo_tasks.json"))),
                patch.dict("os.environ", {"TRIPO_API_KEY": "test-key"}),
            ):
                store.record("task-a", "convert")
                result = await tripo_tasks_query({"task_ids": [" task-a ", "task-a", "", None]})
                saved = store.list_recent()[0]

        self.assertEqual(result, {"success": True, "tasks": tasks})
        self.assertEqual((saved["status"], saved["progress"], saved["credits"]), ("success", 100, 5))

    async def test_watch_persists_and_broadcasts_credits(self):
        task = {"status": "success", "progress": 100, "credits_consumed": 0}
        broadcaster = AsyncMock()

        with tempfile.TemporaryDirectory() as folder, mock_client(lambda _: httpx.Response(200, json={"code": 0, "data": task})):
            with (
                patch.object(store, "STORE_FILE", str(Path(folder, "tripo_tasks.json"))),
                patch.object(events, "_broadcaster", broadcaster),
                patch.object(events, "_watch_interval_s", 0),
                patch.dict("os.environ", {"TRIPO_API_KEY": "test-key"}),
            ):
                store.record("task-a", "convert")
                await events.watch_task("task-a")
                store.update("task-a", status="running", progress=40)
                saved = store.list_recent()[0]

        self.assertEqual((saved["status"], saved["progress"], saved["credits"]), ("success", 100, 0))
        broadcaster.assert_awaited_once_with({"task_id": "task-a", "status": "success", "progress": 100, "credits": 0})


class TripoArchiveTests(unittest.TestCase):
    def test_incomplete_write_keeps_existing_archive(self):
        def fail_write(_, stream, **kwargs):
            stream.write("{")
            raise OSError("write interrupted")

        with tempfile.TemporaryDirectory() as folder:
            archive = Path(folder, "tripo_tasks.json")
            with patch.object(store, "STORE_FILE", str(archive)):
                store.record("task-a", "convert")
                with patch.object(store.json, "dump", side_effect=fail_write), patch("builtins.print"):
                    store.record("task-b", "convert")
                self.assertEqual([task["task_id"] for task in store.list_recent()], ["task-a"])
                self.assertEqual(list(Path(folder).iterdir()), [archive])

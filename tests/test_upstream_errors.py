import base64
import sys
import tempfile
import unittest
from pathlib import Path
from unittest.mock import patch

import httpx

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
import main


class ImageProviderErrorTests(unittest.TestCase):
    def test_gateway_status_is_distinguished_from_input_dimensions(self):
        size_error = main.friendly_image_error_detail("invalid size: 502 by 504", status_code=400)
        self.assertIn("尺寸", size_error)
        gateway_error = main.friendly_image_error_detail("", status_code=502)
        self.assertIn("网关", gateway_error)
        self.assertIn("502", gateway_error)

    def test_invalid_json_returns_a_bad_gateway_error(self):
        with self.assertRaises(main.HTTPException) as caught:
            main.image_provider_json(httpx.Response(200, text="<html>Maintenance</html>"))
        self.assertEqual(caught.exception.status_code, 502)

    def test_malformed_image_fields_return_a_bad_gateway_error(self):
        for payload in ({"result": {"images": 42}}, {"data": [None]}, {"data": [{"url": 42}]}):
            with self.subTest(payload=payload):
                with self.assertRaises(main.HTTPException) as caught:
                    main.extract_image(payload)
                self.assertEqual(caught.exception.status_code, 502)


class ImageProviderRequestTests(unittest.IsolatedAsyncioTestCase):
    async def test_non_object_task_submission_response_returns_bad_gateway(self):
        provider = {"id": "mock", "base_url": "https://provider.test", "protocol": "openai"}
        transport = httpx.MockTransport(lambda request: httpx.Response(200, json=[]))
        client = httpx.AsyncClient(transport=transport)
        with (
            patch.object(main, "get_api_provider", return_value=provider),
            patch.object(main, "provider_env_key_value", return_value="mock-key"),
            patch.object(main.httpx, "AsyncClient", return_value=client),
        ):
            with self.assertRaises(main.HTTPException) as caught:
                await main.generate_ai_image("test", "1024x1024", "", "mock-image", provider_id="mock")
        self.assertEqual(caught.exception.status_code, 502)

    async def test_malformed_image_encoding_returns_bad_gateway_without_creating_file(self):
        provider = {"id": "mock", "base_url": "https://provider.test", "protocol": "openai"}
        upstream = httpx.MockTransport(lambda request: httpx.Response(200, json={
            "data": [{"b64_json": "abc"}],
        }))
        transport = httpx.ASGITransport(app=main.app, raise_app_exceptions=False)
        async with httpx.AsyncClient(transport=transport, base_url="http://studio.test") as app:
            with (
                tempfile.TemporaryDirectory() as output_dir,
                patch.object(main, "OUTPUT_OUTPUT_DIR", output_dir),
                patch.object(main, "get_api_provider", return_value=provider),
                patch.object(main, "provider_env_key_value", return_value="mock-key"),
            ):
                upstream_client = httpx.AsyncClient(transport=upstream)
                with patch.object(main.httpx, "AsyncClient", return_value=upstream_client):
                    response = await app.post("/api/online-image", json={
                        "provider_id": "mock", "prompt": "test", "model": "mock-image",
                    })
                self.assertEqual((response.status_code, list(Path(output_dir).iterdir())), (502, []))

    async def test_valid_data_uri_preserves_image_bytes(self):
        encoded = "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jB9sAAAAASUVORK5CYII="
        for value in (encoded, encoded.replace("+", "-").replace("/", "_")):
            with self.subTest(value=value), tempfile.TemporaryDirectory() as output_dir:
                image = main.extract_image({"data": [{"url": "data:image/png;base64," + value}]})
                with patch.object(main, "OUTPUT_OUTPUT_DIR", output_dir):
                    url = await main.save_ai_image_to_output(image)
                saved_file, = Path(output_dir).iterdir()
                self.assertTrue(url.endswith(".png"))
                self.assertEqual(saved_file.read_bytes(), base64.b64decode(encoded))

    async def test_malformed_task_query_returns_bad_gateway(self):
        provider = {"id": "mock", "base_url": "https://provider.test", "protocol": "openai"}
        upstream = httpx.MockTransport(lambda request: httpx.Response(200, json=[]))
        transport = httpx.ASGITransport(app=main.app, raise_app_exceptions=False)
        async with httpx.AsyncClient(transport=transport, base_url="http://studio.test") as app:
            upstream_client = httpx.AsyncClient(transport=upstream)
            with (
                patch.object(main, "get_api_provider", return_value=provider),
                patch.object(main, "provider_env_key_value", return_value="mock-key"),
                patch.object(main.httpx, "AsyncClient", return_value=upstream_client),
            ):
                response = await app.post("/api/image-task-query", json={"provider_id": "mock", "task_id": "task_test"})
        self.assertEqual(response.status_code, 502)

    async def test_task_payload_keeps_supported_pending_and_image_shapes(self):
        provider = {"id": "mock", "base_url": "https://provider.test", "protocol": "openai"}
        for payload in ({"data": {"status": "processing"}}, [{"url": "https://provider.test/image.png"}]):
            with self.subTest(payload=payload):
                upstream = httpx.MockTransport(lambda request: httpx.Response(200, json=payload))
                async with httpx.AsyncClient(transport=upstream) as client:
                    with patch.object(main, "provider_env_key_value", return_value="mock-key"):
                        result = await main.fetch_image_task_payload(client, "task_test", provider)
                self.assertEqual(result, payload)

    async def test_paid_submission_is_not_replayed_after_uncertain_outcome(self):
        for fail_with_gateway_status in (True, False):
            with self.subTest(gateway_status=fail_with_gateway_status):
                submitted = []

                def handler(request):
                    submitted.append(request)
                    if fail_with_gateway_status:
                        return httpx.Response(502)
                    raise httpx.ReadError("connection lost after submission", request=request)

                async with httpx.AsyncClient(transport=httpx.MockTransport(handler)) as client:
                    if fail_with_gateway_status:
                        response = await main.httpx_request_with_transient_retries(client, "POST", "https://provider.test/generate", retry_delay=0)
                        self.assertEqual(response.status_code, 502)
                    else:
                        with self.assertRaises(httpx.ReadError):
                            await main.httpx_request_with_transient_retries(client, "POST", "https://provider.test/generate", retry_delay=0)
                self.assertEqual(len(submitted), 1)

    async def test_read_only_query_retries_a_gateway_error(self):
        statuses = iter((502, 200))
        transport = httpx.MockTransport(lambda request: httpx.Response(next(statuses)))
        async with httpx.AsyncClient(transport=transport) as client:
            response = await main.httpx_request_with_transient_retries(client, "GET", "https://provider.test/task", retry_delay=0)
        self.assertEqual(response.status_code, 200)

    async def test_submission_retries_if_connection_was_never_established(self):
        outcomes = iter((False, True))

        def handler(request):
            if not next(outcomes):
                raise httpx.ConnectError("could not connect", request=request)
            return httpx.Response(200)

        async with httpx.AsyncClient(transport=httpx.MockTransport(handler)) as client:
            response = await main.httpx_request_with_transient_retries(client, "POST", "https://provider.test/generate", retry_delay=0)
        self.assertEqual(response.status_code, 200)


class TripoConnectionTests(unittest.IsolatedAsyncioTestCase):
    async def test_connection_requires_a_successful_balance_response(self):
        examples = (
            (httpx.Response(200, json={"code": 0, "data": {"balance": 0}}), True, 200),
            (httpx.Response(200, json={"code": 123, "message": "invalid key"}), False, 400),
            (httpx.Response(200, json={}), False, 502),
            (httpx.Response(200, text="<html>Maintenance</html>"), False, 502),
        )
        payload = main.TestConnectionPayload(protocol="tripo", api_key="mock-key")
        for upstream, ok, status in examples:
            with self.subTest(expected_status=status):
                client = httpx.AsyncClient(transport=httpx.MockTransport(lambda request: upstream))
                with patch.object(main.httpx, "AsyncClient", return_value=client):
                    result = await main.test_provider_connection(payload)
                self.assertEqual((result["ok"], result["status"]), (ok, status))

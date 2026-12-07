import json
import sys
import unittest
from pathlib import Path
from unittest.mock import patch

import httpx

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
import main
from providers import canvas_agent


class CanvasAgentTests(unittest.IsolatedAsyncioTestCase):
    async def asyncSetUp(self):
        self.client = httpx.AsyncClient(transport=httpx.ASGITransport(app=main.app), base_url="http://studio.test")
        self.addAsyncCleanup(self.client.aclose)
        self.turn = {"model":"local-test", "context":{"kind":"classic", "id":"test-canvas"},
                     "messages":[{"role":"user", "content":"Create a prompt node"}]}

    async def test_returns_a_native_tool_call_and_keeps_the_key_out_of_messages(self):
        observed = []

        def upstream(request):
            observed.append(request)
            return httpx.Response(200, json={"choices":[{"message":{"tool_calls":[{
                "id":"call-1", "type":"function", "function":{"name":"create_node","arguments":'{"type":"prompt"}'}
            }]}}]})

        model_client = httpx.AsyncClient(transport=httpx.MockTransport(upstream))
        with patch.object(canvas_agent.httpx, "AsyncClient", return_value=model_client):
            response = await self.client.post("/api/canvas-agent/turn", json=self.turn,
                                              headers={"X-Canvas-Model-Key":"test-placeholder"})
        response.raise_for_status()
        self.assertEqual(response.json()["message"]["tool_calls"][0]["function"]["name"], "create_node")
        request, = observed
        self.assertEqual(request.headers["Authorization"], "Bearer test-placeholder")
        self.assertNotIn(b"test-placeholder", request.content)
        self.assertIn("run_node", [t["function"]["name"] for t in json.loads(request.content)["tools"]])

    async def test_saved_credentials_cannot_be_redirected_by_turn(self):
        response = await self.client.post("/api/canvas-agent/turn", json={
            **self.turn, "provider":"saved-platform", "base_url":"https://unconfigured.test/v1",
        })
        self.assertEqual(response.status_code, 400)

    async def test_model_errors_do_not_echo_upstream_auth_data(self):
        model_client = httpx.AsyncClient(transport=httpx.MockTransport(
            lambda request: httpx.Response(401, text=request.headers["Authorization"])))
        with patch.object(canvas_agent.httpx, "AsyncClient", return_value=model_client):
            response = await self.client.post("/api/canvas-agent/turn", json=self.turn,
                                              headers={"X-Canvas-Model-Key":"test-placeholder"})
        self.assertEqual(response.status_code, 401)
        self.assertNotIn("test-placeholder", response.text)

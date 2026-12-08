import asyncio
import json
import sys
import unittest
from pathlib import Path
from unittest.mock import patch

import httpx

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
import main
from providers import canvas_agent


async def post_until_model_disconnect(path, payload, receive_queue, responses):
    body = json.dumps(payload).encode()
    await receive_queue.put({"type": "http.request", "body": body, "more_body": False})
    scope = {
        "type": "http", "asgi": {"version": "3.0", "spec_version": "2.4"}, "http_version": "1.1",
        "method": "POST", "scheme": "http", "path": path, "raw_path": path.encode(), "query_string": b"",
        "server": ("studio.test", 80), "client": ("127.0.0.1", 51234),
        "headers": [(b"host", b"studio.test"), (b"content-type", b"application/json"),
                    (b"x-canvas-model-key", b"test-placeholder")],
    }

    async def send(message):
        responses.append(message)

    await main.app(scope, receive_queue.get, send)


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
        self.assertEqual(response.json().get("usage"), {})
        request, = observed
        self.assertEqual(request.headers["Authorization"], "Bearer test-placeholder")
        self.assertNotIn(b"test-placeholder", request.content)
        body = json.loads(request.content)
        self.assertNotIn("reasoning_effort", body)
        self.assertIn("run_node", [t["function"]["name"] for t in body["tools"]])

    async def test_saved_credentials_cannot_be_redirected_by_turn(self):
        response = await self.client.post("/api/canvas-agent/turn", json={
            **self.turn, "provider":"saved-platform", "base_url":"https://unconfigured.test/v1",
        })
        self.assertEqual(response.status_code, 400)

    async def test_browser_disconnect_closes_active_model_request_and_preserves_unfinished_compaction(self):
        for compact in (False, True):
            with self.subTest(compact=compact):
                started, stopped, release = asyncio.Event(), asyncio.Event(), asyncio.Event()
                calls = []

                async def upstream(request):
                    calls.append(request)
                    started.set()
                    try:
                        await release.wait()
                    finally:
                        stopped.set()
                    return httpx.Response(200, json={"choices": [{"message": {"content": "late answer"}}]})

                receive_queue, responses = asyncio.Queue(), []
                client = httpx.AsyncClient(transport=httpx.MockTransport(upstream))
                payload = {"model": "mock"} if compact else self.turn
                path = "/api/canvases/c/assistant-sessions/s/compact" if compact else "/api/canvas-agent/turn"
                with patch.object(canvas_agent.httpx, "AsyncClient", return_value=client), \
                     patch.object(main, "assistant_session_file", return_value="unused"), \
                     patch.object(main.canvas_agent_conversation, "compaction_snapshot", return_value=(None, [], ["unused"])), \
                     patch.object(main.canvas_agent_conversation, "summary_chunks", return_value=["first", "second"]), \
                     patch.object(main.canvas_agent_conversation, "store_summary") as save:
                    app_task = asyncio.create_task(post_until_model_disconnect(path, payload, receive_queue, responses))
                    try:
                        await asyncio.wait_for(started.wait(), 2)
                        await receive_queue.put({"type": "http.disconnect"})
                        await asyncio.wait_for(stopped.wait(), 1)
                        await asyncio.wait_for(asyncio.shield(app_task), 2)
                        self.assertTrue(client.is_closed)
                        self.assertEqual(len(calls), 1)
                        save.assert_not_called()
                        self.assertFalse(any(m.get("status") == 200 for m in responses))
                    finally:
                        if not app_task.done():
                            app_task.cancel()
                        release.set()
                        await asyncio.gather(app_task, return_exceptions=True)

    async def test_model_errors_do_not_echo_upstream_auth_data(self):
        model_client = httpx.AsyncClient(transport=httpx.MockTransport(
            lambda request: httpx.Response(401, text=request.headers["Authorization"])))
        with patch.object(canvas_agent.httpx, "AsyncClient", return_value=model_client):
            response = await self.client.post("/api/canvas-agent/turn", json=self.turn,
                                              headers={"X-Canvas-Model-Key":"test-placeholder"})
        self.assertEqual(response.status_code, 401)
        self.assertNotIn("test-placeholder", response.text)

    async def test_model_timeouts_report_the_stage_without_retrying_or_exposing_request_details(self):
        cases = [
            (httpx.ConnectTimeout, "connect", "连接时限 15 秒"),
            (httpx.ReadTimeout, "read", "连续 120 秒未收到响应数据"),
            (httpx.WriteTimeout, "write", "发送请求数据"),
            (httpx.PoolTimeout, "pool", "等待可用的模型请求连接"),
            (httpx.TimeoutException, "transport", "通信超时"),
            (None, "upstream", "网关返回 HTTP 504"),
        ]
        for error_type, stage, expected in cases:
            with self.subTest(stage=stage):
                calls = []

                def upstream(request):
                    calls.append(request)
                    if error_type is None:
                        return httpx.Response(504, text="private gateway diagnostic")
                    raise error_type("private network diagnostic", request=request)

                with self.assertLogs(canvas_agent.logger, level="WARNING") as records:
                    response = await self.request_turn(upstream, base_url="https://private-origin.test/v1")

                self.assertEqual(len(calls), 1)
                self.assertEqual(response.status_code, 504)
                self.assertEqual(response.headers["X-Canvas-Timeout-Stage"], stage)
                self.assertIn(expected, response.json()["detail"])
                self.assertRegex(records.records[0].getMessage(), rf"^Canvas model timeout phase={stage} elapsed=\d+\.\d{{2}}s$")
                exposed = response.text + " ".join(records.output)
                for private in ("private-origin", "private gateway", "private network", "test-placeholder", "Create a prompt"):
                    self.assertNotIn(private, exposed)

    async def request_turn(self, upstream, **fields):
        model_client = httpx.AsyncClient(transport=httpx.MockTransport(upstream))
        self.addAsyncCleanup(model_client.aclose)
        with patch.object(canvas_agent.httpx, "AsyncClient", return_value=model_client):
            return await self.client.post("/api/canvas-agent/turn", json={**self.turn, **fields},
                                          headers={"X-Canvas-Model-Key":"test-placeholder"})

    async def test_sends_requested_effort_and_normalizes_usage_from_wrapped_reply(self):
        seen = []

        def upstream(request):
            seen.append(json.loads(request.content).get("reasoning_effort"))
            return httpx.Response(200, json={
                "context_window": 100000,
                "data": {"choices": [{"message": {"content": "Done"}}],
                         "usage": {"prompt_tokens": 180, "completion_tokens": 20, "total_tokens": 200}},
            })

        response = await self.request_turn(upstream, reasoning_effort="high")

        self.assertEqual(seen, ["high"])
        self.assertEqual(response.raise_for_status().json()["usage"], {
            "input_tokens": 180, "output_tokens": 20, "total_tokens": 200, "context_window": 100000,
        })

    async def test_invalid_metadata_is_ignored_and_aliases_do_not_get_a_guessed_window(self):
        response = await self.request_turn(lambda request: httpx.Response(200, json={
            "choices": [{"message": {"content": "Done"}}],
            "usage": {"prompt_tokens": False, "input_tokens": 50, "output_tokens": 0,
                      "total_tokens": -4, "context_window": "1000000"},
        }), model="workbuddy/deepseek-v4.1-flash")

        self.assertEqual(response.raise_for_status().json().get("usage"), {"input_tokens": 50, "output_tokens": 0})

    async def test_effort_rejection_returns_a_hint_without_retrying(self):
        requests = []

        def upstream(request):
            requests.append(request)
            return httpx.Response(400, json={"error": {
                "param": "reasoning_effort", "message": request.headers["Authorization"],
            }})

        response = await self.request_turn(upstream, reasoning_effort="max")

        self.assertEqual(response.status_code, 400)
        self.assertIn("自动", response.json()["detail"])
        self.assertNotIn("test-placeholder", response.text)
        self.assertEqual(len(requests), 1)

    async def test_deepseek_tool_calls_round_trip_opaque_reasoning_state(self):
        state = "  opaque provider state\n"
        tool_call = {"id": "call-1", "type": "function",
                     "function": {"name": "inspect_canvas", "arguments": "{}"}}
        tool_reply = httpx.Response(200, json={"choices": [{"message": {
            "content": None, "tool_calls": [tool_call], "reasoning_content": state,
        }}]})
        connection = {"model": "workbuddy/deepseek-v4.1-flash", "base_url": "https://proxy.test/v1"}
        response = await self.request_turn(lambda request: tool_reply, **connection)
        assistant = response.raise_for_status().json()["message"]
        self.assertEqual(assistant["content"], "")
        self.assertEqual(assistant.get("reasoning_content"), state)

        observed = []

        def upstream(request):
            observed.append(json.loads(request.content)["messages"][-2])
            return httpx.Response(200, json={"choices": [{"message": {"content": "Done"}}]})

        history = [*self.turn["messages"], assistant,
                   {"role": "tool", "tool_call_id": "call-1", "content": "{}"}]
        (await self.request_turn(upstream, **connection, messages=history)).raise_for_status()
        self.assertEqual(observed[0]["reasoning_content"], state)

        (await self.request_turn(upstream, messages=history)).raise_for_status()
        self.assertNotIn("reasoning_content", observed[1])

    async def test_advertises_bounded_batch_updates(self):
        seen = []

        def upstream(request):
            seen.append(json.loads(request.content))
            return httpx.Response(200, json={"choices": [{"message": {"content": "Done"}}]})

        (await self.request_turn(upstream)).raise_for_status()
        body, = seen
        function = next((tool["function"] for tool in body["tools"] if tool["function"]["name"] == "update_nodes"), None)
        self.assertIsNotNone(function)
        self.assertEqual(function["parameters"]["required"], ["updates"])
        updates = function["parameters"]["properties"]["updates"]
        self.assertEqual(updates["type"], "array")
        self.assertEqual(updates["maxItems"], 150)
        self.assertEqual(updates["items"]["required"], ["id", "fields"])
        self.assertIn("update_nodes", body["messages"][0]["content"])
        layout = next(item["function"] for item in body["tools"] if item["function"]["name"] == "arrange_nodes")
        self.assertEqual(layout["parameters"]["properties"]["scope"]["enum"], ["all", "selected"])
        self.assertIn("无需提前逐页读取", body["messages"][0]["content"])

    async def test_finish_only_preserves_tool_context_and_requests_no_calls(self):
        seen = []
        call = {"id": "call-1", "type": "function", "function": {"name": "inspect_canvas", "arguments": "{}"}}
        history = [*self.turn["messages"], {"role": "assistant", "content": "", "tool_calls": [call]},
                   {"role": "tool", "tool_call_id": call["id"], "content": "{}"}]

        def upstream(request):
            seen.append(json.loads(request.content))
            return httpx.Response(200, json={"choices": [{"message": {"content": "Done"}}]})

        response = await self.request_turn(upstream, finish_only=True, messages=history)

        self.assertEqual(response.raise_for_status().json()["message"]["content"], "Done")
        body, = seen
        self.assertEqual(body["tool_choice"], "none")
        self.assertEqual(body["messages"][-3:], history)
        self.assertTrue(body["tools"])

    async def test_unexpected_tool_call_on_finish_only_never_reaches_editor(self):
        call = {"id": "call-1", "type": "function", "function": {"name": "inspect_canvas", "arguments": "{}"}}
        response = await self.request_turn(lambda request: httpx.Response(200, json={
            "choices": [{"message": {"tool_calls": [call]}}],
        }), finish_only=True)

        self.assertEqual(response.status_code, 502)
        self.assertNotIn("message", response.json())

    async def test_duplicate_call_ids_are_rejected_before_editor_can_execute(self):
        call = {"id": "same-id", "type": "function", "function": {"name": "inspect_canvas", "arguments": "{}"}}
        response = await self.request_turn(lambda request: httpx.Response(200, json={
            "choices": [{"message": {"tool_calls": [call, call]}}],
        }))

        self.assertEqual(response.status_code, 502)
        self.assertNotIn("message", response.json())

    async def test_rejects_replies_that_cannot_fit_in_a_followup(self):
        calls = [{"id": f"call-{i}", "type": "function", "function": {"name": "inspect_canvas", "arguments": "{}"}}
                 for i in range(149)]
        for message in ({"tool_calls": calls}, {"content": "Done", "reasoning_content": "x" * 500001}):
            response = await self.request_turn(lambda request: httpx.Response(200, json={
                "choices": [{"message": message}],
            }), model="deepseek-flash")
            self.assertEqual(response.status_code, 502)
            self.assertIn("上限", response.json()["detail"])

    async def test_over_budget_history_is_rejected_before_calling_model(self):
        seen = []

        def upstream(request):
            seen.append(request)
            return httpx.Response(500)

        for messages in ([{"role": "user", "content": "x"}] * 151,
                         [{"role": "user", "content": "x" * 500001}]):
            response = await self.request_turn(upstream, messages=messages)
            self.assertEqual(response.status_code, 413)
            self.assertIn("上限", response.json()["detail"])
        self.assertEqual(seen, [])

    async def test_main_explore_and_edit_have_distinct_tool_sets(self):
        observed = []

        def upstream(request):
            observed.append(json.loads(request.content))
            return httpx.Response(200, json={"choices": [{"message": {"content": "OK"}}]})

        for mode in ("main", "explore", "edit"):
            with self.subTest(mode=mode):
                (await self.request_turn(upstream, mode=mode)).raise_for_status()
        main_tools, explore_tools, edit_tools = [
            {item["function"]["name"] for item in body["tools"]} for body in observed]
        self.assertIn("delegate_task", main_tools)
        self.assertEqual(explore_tools, {"inspect_canvas", "list_connections", "list_node_controls", "list_assets", "list_workflows", "list_models"})
        self.assertEqual(edit_tools, main_tools - {"delegate_task"})
        self.assertIn("build_graph", edit_tools)
        self.assertIn("run_node", edit_tools)

    async def test_child_turn_rejects_unavailable_tools_from_the_provider(self):
        for mode, name in (("explore", "create_node"), ("edit", "delegate_task")):
            with self.subTest(mode=mode, name=name):
                call = {"id": "call", "type": "function", "function": {"name": name, "arguments": "{}"}}
                response = await self.request_turn(lambda request: httpx.Response(200, json={
                    "choices": [{"message": {"tool_calls": [call]}}],
                }), mode=mode)
                self.assertEqual(response.status_code, 502)
                self.assertNotIn("message", response.json())

    async def test_compaction_has_no_editor_tools_and_rejects_tool_replies(self):
        observed = []
        responses = [{"content": "Summary"}, {"tool_calls": [{
            "id": "bad-action", "function": {"name": "update_node", "arguments": "{}"}
        }]}]

        def upstream(request):
            observed.append(json.loads(request.content))
            return httpx.Response(200, json={"choices": [{"message": responses[len(observed) - 1]}]})

        for index in range(len(responses)):
            transport = httpx.MockTransport(upstream)
            model_client = httpx.AsyncClient(transport=transport)
            with patch.object(canvas_agent.httpx, "AsyncClient", return_value=model_client):
                turn = canvas_agent.AgentTurn(**self.turn)
                if index == 0:
                    result = await canvas_agent.model_turn(turn, "https://model.test/v1", {}, compact=True)
                    self.assertEqual(result["message"]["content"], "Summary")
                else:
                    with self.assertRaises(canvas_agent.HTTPException) as caught:
                        await canvas_agent.model_turn(turn, "https://model.test/v1", {}, compact=True)
                    self.assertEqual(caught.exception.status_code, 502)
        for body in observed:
            self.assertNotIn("tools", body)
            self.assertIn("摘要", body["messages"][0]["content"])

    async def test_incomplete_provider_summaries_do_not_advance_the_compaction_boundary(self):
        for reason in ("length", "content_filter"):
            with self.subTest(reason=reason):
                reply = {"choices": [{"finish_reason": reason, "message": {"content": "Half of the summary"}}]}
                model_client = httpx.AsyncClient(transport=httpx.MockTransport(lambda request: httpx.Response(200, json=reply)))
                with patch.object(canvas_agent.httpx, "AsyncClient", return_value=model_client):
                    with self.assertRaises(canvas_agent.HTTPException) as caught:
                        await canvas_agent.model_turn(canvas_agent.AgentTurn(**self.turn), "https://model.test/v1", {}, compact=True)
                self.assertEqual(caught.exception.status_code, 502)

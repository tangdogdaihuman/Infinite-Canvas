import asyncio
import json
import os
import sys
import tempfile
import threading
import unittest
from pathlib import Path
from unittest.mock import patch

import httpx

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
import main
from fastapi import HTTPException


class CanvasAssistantConversationTests(unittest.IsolatedAsyncioTestCase):
    async def asyncSetUp(self):
        temporary = tempfile.TemporaryDirectory()
        self.addCleanup(temporary.cleanup)
        root = Path(temporary.name)
        canvases = root / "canvases"
        canvases.mkdir()
        self.conversations = root / "conversations"
        paths = patch.multiple(main, CANVAS_DIR=str(canvases), CONVERSATION_DIR=str(self.conversations))
        paths.start()
        self.addCleanup(paths.stop)
        self.transport = httpx.ASGITransport(app=main.app, raise_app_exceptions=False)
        self.client = httpx.AsyncClient(transport=self.transport, base_url="http://studio.test")
        self.addAsyncCleanup(self.client.aclose)

    async def create_canvas(self):
        response = await self.client.post("/api/canvases", json={"title": "Conversation test"})
        canvas = response.raise_for_status().json()["canvas"]
        return f"/api/canvases/{canvas['id']}", canvas["updated_at"]

    async def put_turn(self, canvas, turn):
        response = await self.client.put(f"{canvas}/assistant-conversation", json=turn)
        return response.raise_for_status().json()["turn"]

    async def test_two_canvas_histories_remain_independent_after_reload(self):
        canvas_a, revision_a = await self.create_canvas()
        canvas_b, revision_b = await self.create_canvas()
        path_a = f"{canvas_a}/assistant-conversation"
        path_b = f"{canvas_b}/assistant-conversation"
        self.assertEqual((await self.client.get(path_a)).raise_for_status().json(), {"turns": [], "has_more": False})

        first = {"id": "same-id", "user": "First canvas", "entries": [], "revision": 0}
        second = {"id": "same-id", "user": "Second canvas", "entries": [], "revision": 0}
        await self.put_turn(canvas_a, first)
        await self.put_turn(canvas_b, second)
        async with httpx.AsyncClient(transport=self.transport, base_url="http://studio.test") as reloaded:
            self.assertEqual((await reloaded.get(path_a)).raise_for_status().json(), {"turns": [first], "has_more": False})
            self.assertEqual((await reloaded.get(path_b)).raise_for_status().json(), {"turns": [second], "has_more": False})

        for canvas, revision in ((canvas_a, revision_a), (canvas_b, revision_b)):
            result = (await self.client.get(canvas)).raise_for_status().json()["canvas"]
            self.assertEqual(result["updated_at"], revision)

    async def test_concurrent_appends_and_updates_keep_newest_visible_turn(self):
        canvas, _ = await self.create_canvas()
        original = {"id": "original", "user": "Keep this prompt", "entries": [], "revision": 1}
        earlier = {"id": "earlier", "user": "A subsequent prompt", "entries": [], "revision": 0}
        await self.put_turn(canvas, original)
        await self.put_turn(canvas, earlier)
        newest = {**original, "revision": 4, "entries": [{"role": "assistant", "content": "Done"}]}
        stale = {**original, "revision": 2, "entries": [{"role": "assistant", "content": "Old work"}]}
        new_turns = [{"id": f"new-{i}", "user": f"Message {i}", "entries": [], "revision": 0} for i in range(8)]

        await asyncio.gather(*(self.put_turn(canvas, turn) for turn in [stale, *new_turns, newest]))
        same_revision = {**newest, "entries": [{"role": "tool", "content": "Duplicate update"}]}
        unrelated = {**newest, "revision": 9, "user": "Different prompt"}
        self.assertEqual(await self.put_turn(canvas, same_revision), newest)
        self.assertEqual(await self.put_turn(canvas, stale), newest)
        self.assertEqual(await self.put_turn(canvas, unrelated), newest)
        async with httpx.AsyncClient(transport=self.transport, base_url="http://studio.test") as reloaded:
            response = await reloaded.get(f"{canvas}/assistant-conversation")
        canonical = response.raise_for_status().json()["turns"]
        self.assertEqual(canonical[:2], [newest, earlier])
        self.assertCountEqual(canonical[2:], new_turns)

    async def test_transcript_file_contains_only_visible_entries(self):
        canvas, _ = await self.create_canvas()
        visible = {"id": "first", "user": "Make a prompt", "revision": 5, "entries": [
            {"role": "assistant", "content": "Done"}, {"role": "tool", "content": "Created it"},
            {"role": "progress", "content": "Reading graph"}, {"role": "tool", "content": "Moved node", "count": 3},
        ]}
        received = {**visible, "api_key": "excluded", "usage": {"total_tokens": 12}, "entries": [
            {**visible["entries"][0], "reasoning_content": "excluded"},
            {**visible["entries"][1], "tool_payload": {"secret": "excluded"}},
            *visible["entries"][2:],
        ]}
        self.assertEqual(await self.put_turn(canvas, received), visible)
        file, = self.conversations.rglob("*.json")
        self.assertEqual(json.loads(file.read_text(encoding="utf-8"))["turns"], [visible])
        self.assertNotIn("excluded", file.read_text(encoding="utf-8"))

    async def test_unknown_or_trashed_canvas_does_not_serve_a_history(self):
        canvas, _ = await self.create_canvas()
        turn = {"id": "turn", "user": "Prompt", "entries": [], "revision": 0}
        await self.put_turn(canvas, turn)
        (await self.client.delete(canvas)).raise_for_status()

        for path in (f"{canvas}/assistant-conversation", "/api/canvases/unknown/assistant-conversation"):
            self.assertEqual((await self.client.get(path)).status_code, 404)
            self.assertEqual((await self.client.put(path, json=turn)).status_code, 404)

    async def test_interrupted_write_keeps_the_previous_saved_turn_and_can_retry(self):
        canvas, _ = await self.create_canvas()
        path = f"{canvas}/assistant-conversation"
        original = {"id": "turn", "user": "Prompt", "entries": [], "revision": 0}
        updated = {**original, "entries": [{"role": "assistant", "content": "Saved"}], "revision": 1}
        await self.put_turn(canvas, original)

        with patch.object(main.os, "replace", side_effect=OSError("interrupted write")):
            self.assertEqual((await self.client.put(path, json=updated)).status_code, 500)

        result = (await self.client.get(path)).raise_for_status().json()
        self.assertEqual(result["turns"], [original])
        self.assertEqual(await self.put_turn(canvas, updated), updated)
        self.assertEqual(list(self.conversations.rglob("*.tmp")), [])

    async def test_rejects_excessive_content_and_non_visible_role(self):
        canvas, _ = await self.create_canvas()
        path = f"{canvas}/assistant-conversation"
        default = {"id": "turn", "user": "Prompt", "entries": [], "revision": 0}
        invalid = [
            {**default, "user": "x" * 20001},
            {**default, "entries": [{"role": "system", "content": "Not a receipt"}]},
            {**default, "entries": [{"role": "progress", "content": "Not a tool receipt", "count": 2}]},
            {**default, "entries": [{"role": "tool", "content": "Invalid count", "count": "2"}]},
            {**default, "entries": [{"role": "tool", "content": "Zero count", "count": 0}]},
        ]
        for turn in invalid:
            self.assertEqual((await self.client.put(path, json=turn)).status_code, 422)
        large = {**default, "ignored": "a" * 2100000}
        self.assertEqual((await self.client.put(path, json=large)).status_code, 413)
        self.assertEqual(list(self.conversations.rglob("*.json")), [])

    async def test_earlier_messages_can_be_paged_without_discarding_any_turn(self):
        canvas, _ = await self.create_canvas()
        path = f"{canvas}/assistant-conversation"
        original = [{"id": f"turn-{i}", "user": f"Prompt {i}", "entries": [], "revision": 0} for i in range(163)]
        for turn in original:
            await self.put_turn(canvas, turn)

        newest = (await self.client.get(path)).raise_for_status().json()
        self.assertEqual(newest, {"turns": original[3:], "has_more": True})
        earlier = (await self.client.get(path, params={"before": newest["turns"][0]["id"]})).raise_for_status().json()
        self.assertEqual(earlier, {"turns": original[:3], "has_more": False})
        self.assertEqual((await self.client.get(path, params={"before": "unknown"})).status_code, 404)

        updated = {**original[0], "revision": 1, "entries": [{"role": "assistant", "content": "Saved"}]}
        self.assertEqual(await self.put_turn(canvas, updated), updated)
        self.assertEqual((await self.client.get(path)).raise_for_status().json(), newest)

        session = canvas + "/assistant-sessions/default"
        with patch.object(main.canvas_agent, "model_turn", return_value={"message": {"content": "All earlier turns"}}) as model:
            compressed = await self.client.post(session + "/compact", json={"model": "fixture"}, headers={"X-Canvas-Model-Key": "test-placeholder"})
            self.assertEqual(compressed.raise_for_status().json()["summary"]["turn_count"], 163)
            all_chunks = "".join(call.args[0].messages[0]["content"] for call in model.await_args_list)
            self.assertIn("[user] Prompt 0\n[assistant] Saved", all_chunks)
            self.assertIn("[user] Prompt 162", all_chunks)
        after = {**original[-1], "id": "after-summary", "user": "After compaction"}
        await self.put_turn(canvas, after)
        latest = (await self.client.get(session)).raise_for_status().json()
        self.assertEqual(latest["turns"][latest["context_start"]:], [after])
        before = (await self.client.get(session, params={"before": latest["turns"][0]["id"]})).raise_for_status().json()
        self.assertEqual(before["context_start"], len(before["turns"]))

    async def test_named_sessions_share_legacy_default_but_isolate_canvases_and_equal_turn_ids(self):
        first, _ = await self.create_canvas()
        second, _ = await self.create_canvas()
        legacy = {"id": "same-turn", "user": "Existing chat", "entries": [], "revision": 0}
        await self.put_turn(first, legacy)
        base = f"{first}/assistant-sessions"
        created = (await self.client.post(base)).raise_for_status().json()["session"]
        other = (await self.client.post(base)).raise_for_status().json()["session"]
        session = f"{base}/{created['id']}"
        self.assertNotEqual(created["id"], other["id"])
        self.assertEqual((await self.client.get(f"{base}/default")).raise_for_status().json()["turns"], [legacy])
        self.assertEqual((await self.client.get(session)).raise_for_status().json()["turns"], [])
        turn = {**legacy, "user": "Separate chat"}
        (await self.client.put(session, json=turn)).raise_for_status()
        self.assertEqual((await self.client.get(f"{first}/assistant-conversation")).raise_for_status().json()["turns"], [legacy])
        self.assertEqual((await self.client.get(session)).raise_for_status().json()["turns"], [turn])
        listing = (await self.client.get(base)).raise_for_status().json()["sessions"]
        self.assertEqual({s["id"]: s["turn_count"] for s in listing}, {"default": 1, created["id"]: 1, other["id"]: 0})
        self.assertEqual(next(s for s in listing if s["id"] == created["id"])["title"], "Separate chat")
        missing = f"{second}/assistant-sessions/{created['id']}"
        self.assertEqual((await self.client.get(missing)).status_code, 404)
        self.assertEqual((await self.client.put(missing, json=turn)).status_code, 404)
        self.assertEqual((await self.client.get(f"{second}/assistant-sessions/default")).json()["turns"], [])

    async def test_compaction_covers_every_chunk_then_only_appends_reuses_summary_and_preserves_transcript(self):
        canvas, _ = await self.create_canvas()
        session = f"{canvas}/assistant-sessions/default"
        first = {"id": "a", "user": "Initial goal", "revision": 1, "entries": [
            {"role": "progress", "content": "大" * 34000}, {"role": "tool", "content": "Updated node-17", "count": 5},
        ]}
        second = {"id": "b", "user": "Later instruction", "revision": 0, "entries": []}
        await self.put_turn(canvas, first)
        model = {"provider": "@custom", "model": "fixture", "base_url": "https://model.test/v1"}
        key = {"X-Canvas-Model-Key": "test-placeholder"}
        calls = []

        async def summarize(turn, endpoint, headers, *, compact):
            self.assertTrue(compact)
            self.assertEqual(endpoint, "https://model.test/v1/chat/completions")
            self.assertEqual(headers.get("Authorization"), "Bearer test-placeholder")
            self.assertNotIn("test-placeholder", turn.model_dump_json())
            calls.append((turn.context["previous_summary"], turn.messages[-1]["content"]))
            return {"message": {"content": f"summary-{len(calls)}"}}

        with patch.object(main.canvas_agent, "model_turn", side_effect=summarize):
            compact = (await self.client.post(session + "/compact", json=model, headers=key)).raise_for_status().json()
            self.assertTrue(compact["changed"])
            self.assertGreaterEqual(len(calls), 3)
            self.assertEqual([p for p, _ in calls], ["", *(f"summary-{i}" for i in range(1, len(calls)))])
            self.assertEqual("".join(chunk for _, chunk in calls), "\n[user] Initial goal\n[progress] " + "大" * 34000 + "\n[tool] Updated node-17 ×5")
            before = len(calls)
            unchanged = (await self.client.post(session + "/compact", json=model, headers=key)).raise_for_status().json()
            self.assertFalse(unchanged["changed"])
            self.assertEqual(len(calls), before)
            await self.put_turn(canvas, second)
            page = (await self.client.get(session)).raise_for_status().json()
            self.assertEqual((page["turns"], page["context_start"]), ([first, second], 1))
            final = (await self.client.post(session + "/compact", json=model, headers=key)).raise_for_status().json()["summary"]
            self.assertEqual(calls[before:], [(compact["summary"]["text"], "\n[user] Later instruction")])
        self.assertEqual((final["through"], final["turn_count"]), ("b", 2))
        self.assertEqual((await self.client.get(session)).json()["turns"], [first, second])
        revised = {**first, "revision": 2, "entries": [{"role": "assistant", "content": "new answer"}]}
        await self.put_turn(canvas, revised)
        updated = (await self.client.get(session)).json()
        self.assertIsNone(updated["summary"])
        self.assertEqual(updated["context_start"], 0)

    async def test_failed_multichunk_compaction_preserves_the_previous_summary_and_all_raw_turns(self):
        canvas, _ = await self.create_canvas()
        session = f"{canvas}/assistant-sessions/default"
        first = {"id": "a", "user": "Start", "revision": 0, "entries": []}
        second = {"id": "b", "user": "Next", "revision": 0, "entries": [{"role": "assistant", "content": "x" * 30000}]}
        params = {"json": {"model": "fixture"}, "headers": {"X-Canvas-Model-Key": "test-placeholder"}}
        await self.put_turn(canvas, first)
        with patch.object(main.canvas_agent, "model_turn", return_value={"message": {"content": "baseline"}}):
            previous = (await self.client.post(session + "/compact", **params)).raise_for_status().json()["summary"]
        await self.put_turn(canvas, second)
        with patch.object(main.canvas_agent, "model_turn", side_effect=[
                {"message": {"content": "partial"}}, HTTPException(502, "Model unavailable")]) as mock:
            self.assertEqual((await self.client.post(session + "/compact", **params)).status_code, 502)
            self.assertEqual(mock.await_count, 2)
        page = (await self.client.get(session)).raise_for_status().json()
        self.assertEqual((page["summary"], page["context_start"], page["turns"]), (previous, 1, [first, second]))

    async def test_compaction_accepts_concurrent_appends_and_rejects_changes_to_covered_turns(self):
        for edit in (False, True):
            with self.subTest(edit=edit):
                canvas, _ = await self.create_canvas()
                session = f"{canvas}/assistant-sessions/default"
                first = {"id": "a", "user": "Before", "revision": 0, "entries": []}
                await self.put_turn(canvas, first)
                started, release = asyncio.Event(), asyncio.Event()

                async def summarize(*args, **kwargs):
                    started.set()
                    await release.wait()
                    return {"message": {"content": "summary of original turn"}}

                with patch.object(main.canvas_agent, "model_turn", side_effect=summarize):
                    pending = asyncio.create_task(self.client.post(session + "/compact", json={"model": "fixture"},
                                                                  headers={"X-Canvas-Model-Key": "test-placeholder"}))
                    try:
                        await asyncio.wait_for(started.wait(), 5)
                        extra = ({**first, "revision": 1, "entries": [{"role": "assistant", "content": "New result"}]}
                                 if edit else {"id": "b", "user": "After", "revision": 0, "entries": []})
                        await self.put_turn(canvas, extra)
                    finally:
                        release.set()
                    response = await asyncio.wait_for(pending, 5)
                page = (await self.client.get(session)).raise_for_status().json()
                self.assertEqual(response.status_code, 409 if edit else 200)
                self.assertEqual(page["context_start"], 0 if edit else 1)
                self.assertEqual(page["turns"], [extra] if edit else [first, extra])

    async def test_compact_uses_same_origin_and_model_credentials_without_exposing_them(self):
        canvas, _ = await self.create_canvas()
        session = f"{canvas}/assistant-sessions/default"
        await self.put_turn(canvas, {"id": "t", "user": "Test", "entries": [], "revision": 0})
        with patch.object(main.canvas_agent, "model_turn") as mock:
            for payload, headers, expected in [
                ({"model": "fixture"}, {}, 400),
                ({"model": "fixture"}, {"Origin": "https://unrelated.test", "X-Canvas-Model-Key": "test-placeholder"}, 403),
                ({"model": "fixture", "provider": "saved", "base_url": "https://model.test"}, {}, 400),
            ]:
                response = await self.client.post(session + "/compact", json=payload, headers=headers)
                self.assertEqual(response.status_code, expected)
                self.assertNotIn("test-placeholder", response.text)
            mock.assert_not_awaited()

    async def test_all_session_routes_check_origin_including_empty_noop_and_legacy_routes(self):
        canvas, _ = await self.create_canvas()
        base = canvas + "/assistant-sessions"
        paths = [("GET", base), ("POST", base), ("GET", base + "/default"), ("PUT", base + "/default"),
                 ("POST", base + "/default/compact"), ("GET", canvas + "/assistant-conversation"),
                 ("PUT", canvas + "/assistant-conversation")]
        turn = {"id": "demo", "user": "A test turn", "entries": [], "revision": 0}
        for method, path in paths:
            with self.subTest(method=method, path=path):
                payload = {"model": "fixture"} if path.endswith("/compact") else turn if method == "PUT" else None
                response = await self.client.request(method, path, json=payload, headers={"Origin": "https://unrelated.test"})
                self.assertEqual(response.status_code, 403)
        allowed = {"Origin": "http://studio.test"}
        initial = (await self.client.get(base + "/default", headers=allowed)).raise_for_status().json()
        self.assertEqual(initial["turns"], [])
        noop = await self.client.post(base + "/default/compact", json={"model": "fixture"}, headers=allowed)
        self.assertEqual(noop.raise_for_status().json(), {"changed": False, "summary": None})

    async def test_long_history_pages_fit_a_byte_budget_without_hiding_turns_at_the_summary_boundary(self):
        canvas, _ = await self.create_canvas()
        path = Path(main.canvas_assistant_conversation_path(canvas.rsplit("/",1)[1]))
        turns = [{"id": f"turn-{i}", "user": f"Prompt {i}", "revision": 1,
                  "entries": [{"role": "assistant", "content": "长历史🌙" * 1000}]} for i in range(165)]
        path.parent.mkdir(parents=True, exist_ok=True)
        summary = {"text": "earlier turns", "turn_count": 120, "through": turns[119]["id"]}
        main.write_json_file_atomic(path, {"turns": turns, "summary": summary})
        for suffix in ("/assistant-conversation", "/assistant-sessions/default"):
            collected, cursor = [], None
            while True:
                response = await self.client.get(canvas + suffix, params={"before": cursor} if cursor else {})
                page = response.raise_for_status().json()
                self.assertLess(len(response.content), 525000)
                self.assertTrue(page["turns"])
                collected = page["turns"] + collected
                if "context_start" in page:
                    self.assertEqual(page["summary"], summary)
                    self.assertEqual([t["id"] for t in page["turns"][:page["context_start"]]],
                                     [t["id"] for t in page["turns"] if int(t["id"].split("-")[1]) < 120])
                if not page["has_more"]:
                    break
                cursor = page["turns"][0]["id"]
            self.assertEqual(collected, turns)

    async def test_one_unreadable_session_leaves_healthy_chats_usable_and_its_original_bytes_intact(self):
        canvas, _ = await self.create_canvas()
        base = canvas + "/assistant-sessions"
        invalid = (await self.client.post(base)).raise_for_status().json()["session"]["id"]
        default = Path(main.canvas_assistant_conversation_path(canvas.rsplit("/",1)[1]))
        path = main.canvas_agent_conversation.session_path(default, invalid)
        turn = {"id": "ok", "user": "Healthy chat", "entries": [], "revision": 0}
        await self.put_turn(canvas, turn)
        for broken in (b'{"turns": [', b'{"turns": [null]}'):
            path.write_bytes(broken)
            response = (await self.client.get(base)).raise_for_status()
            sessions = {item["id"]: item for item in response.json()["sessions"]}
            self.assertEqual(sessions["default"]["title"], "Healthy chat")
            self.assertTrue(sessions[invalid]["unavailable"])
            self.assertEqual((await self.client.get(base + "/default")).json()["turns"], [turn])
            self.assertEqual((await self.client.get(base + "/" + invalid)).status_code, 500)
            self.assertEqual((await self.client.put(base + "/" + invalid, json=turn)).status_code, 500)
            self.assertEqual(path.read_bytes(), broken)

    async def test_slow_write_in_one_canvas_does_not_block_other_canvas_reads(self):
        first, _ = await self.create_canvas()
        other, _ = await self.create_canvas()
        turn = {"id": "a", "user": "Other chat", "entries": [], "revision": 0}
        await self.put_turn(other, turn)
        started, release = threading.Event(), threading.Event()
        original_write = main.write_json_file_atomic

        def slow_write(path, data):
            started.set()
            if not release.wait(5):
                raise RuntimeError("test writer did not receive release")
            original_write(path, data)

        with patch.object(main, "write_json_file_atomic", side_effect=slow_write):
            pending = asyncio.create_task(self.put_turn(first, turn))
            try:
                self.assertTrue(await asyncio.to_thread(started.wait, 3))
                request = asyncio.create_task(self.client.get(other + "/assistant-sessions/default"))
                response = await asyncio.wait_for(asyncio.shield(request), 1.0)
                self.assertEqual(response.raise_for_status().json()["turns"], [turn])
            finally:
                release.set()
                await pending

    async def test_restoring_a_trashed_canvas_recovers_named_chat_and_its_summary(self):
        canvas, _ = await self.create_canvas()
        base = canvas + "/assistant-sessions"
        named = (await self.client.post(base)).raise_for_status().json()["session"]["id"]
        session = base + "/" + named
        turn = {"id": "keep", "user": "Keep this session", "entries": [], "revision": 0}
        (await self.client.put(session, json=turn)).raise_for_status()
        with patch.object(main.canvas_agent, "model_turn", return_value={"message": {"content": "Restored summary"}}):
            compressed = await self.client.post(session + "/compact", json={"model": "fixture"}, headers={"X-Canvas-Model-Key":"test-placeholder"})
            summary = compressed.raise_for_status().json()["summary"]
        (await self.client.delete(canvas)).raise_for_status()
        self.assertEqual((await self.client.get(session)).status_code, 404)
        (await self.client.post(canvas + "/restore")).raise_for_status()
        page = (await self.client.get(session)).raise_for_status().json()
        self.assertEqual((page["turns"], page["summary"], page["context_start"]), ([turn], summary, 1))

    async def test_large_recent_turns_keep_eight_followup_contexts_on_reload(self):
        canvas, _ = await self.create_canvas()
        path = Path(main.canvas_assistant_conversation_path(canvas.rsplit("/", 1)[1]))
        turns = [{"id": f"turn-{i}", "revision": 0, "user": f"Goal {i}",
                  "entries": [{"role": "assistant", "content": "测" * 48000 + f"Result {i}"}]} for i in range(9)]
        path.parent.mkdir(parents=True, exist_ok=True)
        main.write_json_file_atomic(path, {"turns": turns})
        response = await self.client.get(canvas + "/assistant-sessions/default")
        page = response.raise_for_status().json()
        self.assertLess(len(page["turns"]), 8)
        self.assertLessEqual(len(response.content), main.canvas_agent_conversation.MAX_PAGE_BYTES)
        self.assertTrue(page["has_more"])
        contexts = page["recent_context"]
        self.assertEqual([t["id"] for t in contexts], [t["id"] for t in turns[-8:]])
        for i, turn in enumerate(contexts, start=1):
            self.assertTrue(turn["result"].endswith(f"Result {i}"))
            self.assertLessEqual(len(turn["result"]), 4500)

    async def test_atomic_archive_restore_refreshes_cached_labels_and_ignores_mismatched_summary(self):
        canvas, _ = await self.create_canvas()
        base = canvas + "/assistant-sessions"
        path = Path(main.canvas_assistant_conversation_path(canvas.rsplit("/", 1)[1]))
        path.parent.mkdir(parents=True, exist_ok=True)
        turn = {"id": "a", "user": "Alpha", "entries": [], "revision": 0}
        archived = {"turns": [turn], "summary": {"turn_count": 1, "through": "prior-id", "text": "Obsolete"}}
        path.write_text(json.dumps(archived), encoding="utf-8-sig")
        self.assertEqual((await self.client.get(base)).raise_for_status().json()["sessions"][0]["title"], "Alpha")
        original_stat = path.stat()
        archived["turns"][0]["user"] = "Bravo"
        replacement = path.with_suffix(".replacement")
        replacement.write_text(json.dumps(archived), encoding="utf-8-sig")
        os.utime(replacement, ns=(original_stat.st_atime_ns, original_stat.st_mtime_ns))
        os.replace(replacement, path)
        entries = (await self.client.get(base)).raise_for_status().json()["sessions"]
        self.assertEqual(entries[0]["title"], "Bravo")
        page = (await self.client.get(base + "/default")).raise_for_status().json()
        self.assertEqual((page["summary"], page["context_start"], page["turns"]), (None, 0, [turn]))
        self.assertEqual(json.loads(path.read_text(encoding="utf-8-sig")), archived)

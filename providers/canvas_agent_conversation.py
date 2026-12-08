"""Storage for the visible transcript of one canvas assistant conversation."""
import json
import os
import re
import uuid
from functools import lru_cache
from pathlib import Path
from threading import Lock
from typing import Literal
from weakref import WeakValueDictionary

from fastapi import HTTPException, Request
from pydantic import BaseModel, Field, ValidationError, model_validator


PAGE_SIZE = 160
MAX_PAGE_BYTES = 512 * 1024
MAX_REQUEST_BYTES = 2_000_000
MAX_TURN_CHARS = 100_000
_LOCK_REGISTRY = Lock()
_FILE_LOCKS = WeakValueDictionary()


def _file_lock(path):
    key = os.path.normcase(os.path.abspath(path))
    with _LOCK_REGISTRY:
        lock = _FILE_LOCKS.get(key)
        if lock is None:
            lock = Lock()
            _FILE_LOCKS[key] = lock
        return lock


class ConversationEntry(BaseModel):
    role: Literal["assistant", "tool", "progress"]
    content: str = Field(strict=True, max_length=60_000)
    count: int | None = Field(default=None, strict=True, ge=1, le=1_000_000)

    @model_validator(mode="after")
    def validate_tool_count(self):
        if "count" in self.model_fields_set and (self.role != "tool" or self.count is None):
            raise ValueError("Only tool receipts may specify a count")
        return self


class ConversationTurn(BaseModel):
    id: str = Field(strict=True, min_length=1, max_length=128, pattern=r"^[A-Za-z0-9_-]+$")
    user: str = Field(strict=True, min_length=1, max_length=20_000)
    entries: list[ConversationEntry] = Field(max_length=128)
    revision: int = Field(strict=True, ge=0, le=9_007_199_254_740_991)


async def read_turn(request: Request) -> ConversationTurn:
    body = bytearray()
    async for chunk in request.stream():
        if len(body) + len(chunk) > MAX_REQUEST_BYTES:
            raise HTTPException(413, "画布助手聊天记录请求过大。")
        body.extend(chunk)
    try:
        turn = ConversationTurn.model_validate_json(body)
    except ValidationError:
        raise HTTPException(422, "画布助手聊天记录的格式不正确或超出长度限制。") from None
    if not turn.user.strip() or len(turn.user) + sum(len(entry.content) for entry in turn.entries) > MAX_TURN_CHARS:
        raise HTTPException(422, "画布助手聊天记录的格式不正确或超出长度限制。")
    return turn


def _valid_saved_turn(turn):
    if not isinstance(turn, dict) or not isinstance(turn.get("id"), str) or not isinstance(turn.get("user"), str):
        return False
    if type(turn.get("revision")) is not int or not isinstance(turn.get("entries"), list):
        return False
    return all(isinstance(entry, dict) and entry.get("role") in ("assistant", "tool", "progress")
               and isinstance(entry.get("content"), str) and type(entry.get("count", 1)) is int
               and entry.get("count", 1) > 0 for entry in turn["entries"])


def _read_file(path):
    try:
        with open(path, encoding="utf-8-sig") as file:
            data = json.load(file)
    except FileNotFoundError:
        return {"turns": []}
    except ValueError:
        raise HTTPException(500, "画布助手聊天记录文件格式不正确。") from None
    if not isinstance(data, dict) or not isinstance(data.get("turns"), list) or not all(map(_valid_saved_turn, data["turns"])):
        raise HTTPException(500, "画布助手聊天记录文件格式不正确。")
    return data


def load_page(path, before=""):
    with _file_lock(path):
        data = _read_file(path)
    return _page(data, before)


def _summary_for(data):
    summary = data.get("summary")
    if isinstance(summary, dict) and isinstance(summary.get("text"), str):
        count = summary.get("turn_count")
        if type(count) is int and 0 < count <= len(data["turns"]) and data["turns"][count-1]["id"] == summary.get("through"):
            return summary
    return None


def _json_bytes(value):
    return len(json.dumps(value, ensure_ascii=False, separators=(",", ":")).encode("utf-8"))


def _context_turn(turn):
    entries = (e["content"] + (f' ×{e["count"]}' if e.get("count", 1) > 1 else "") for e in turn["entries"])
    return {"id": turn["id"], "user": turn["user"][:2500], "result": "\n".join(entries)[-4500:]}


def _page(data, before, with_summary=False):
    turns = data["turns"]
    end = len(turns)
    if before:
        end = next((index for index, turn in enumerate(turns) if turn["id"] == before), None)
        if end is None:
            raise HTTPException(404, "没有找到更早聊天记录的查询位置。")
    page = {"turns": [], "has_more": False}
    if with_summary:
        page.update(summary=_summary_for(data), context_start=PAGE_SIZE)
    size = _json_bytes(page)
    costs = []
    start = end
    while start > 0 and end - start < PAGE_SIZE:
        cost = _json_bytes(turns[start - 1]) + 1
        if start != end and size + cost > MAX_PAGE_BYTES:
            break
        size += cost
        costs.append(cost)
        start -= 1
    if with_summary:
        covered = page["summary"]["turn_count"] if page["summary"] else 0
        recent_start = max(covered, end - 8)
        if not before and start > recent_start:
            # A heavy last turn can fill the transcript page by itself. Keep the normal recent
            # conversational context available on reload without fetching every older full answer.
            page["recent_context"] = [_context_turn(t) for t in turns[recent_start:end]]
            size += _json_bytes({"recent_context": page["recent_context"]})
            while len(costs) > 1 and size > MAX_PAGE_BYTES:
                size -= costs.pop()
                start += 1
        page["context_start"] = max(0, min(end - start, covered - start))
    page.update(turns=turns[start:end], has_more=start > 0)
    return page


def save_turn(path, turn, write_json_atomic):
    incoming = turn.model_dump(exclude_none=True)
    with _file_lock(path):
        data = _read_file(path)
        turns = data["turns"]
        for index, existing in enumerate(turns):
            if existing["id"] != turn.id:
                continue
            if turn.revision <= existing["revision"] or turn.user != existing["user"]:
                return existing
            turns[index] = incoming
            summary = _summary_for(data)
            if summary and index < summary["turn_count"]:
                data.pop("summary", None)
            break
        else:
            turns.append(incoming)
        os.makedirs(os.path.dirname(path), exist_ok=True)
        write_json_atomic(path, data)
    return incoming


def session_path(default_path, session_id):
    if session_id == "default":
        return Path(default_path)
    if not re.fullmatch(r"[a-f0-9]{32}", session_id):
        raise HTTPException(404, "会话不存在。")
    path = Path(default_path).with_suffix(".sessions") / (session_id + ".json")
    if not path.is_file():
        raise HTTPException(404, "当前画布没有这条会话。")
    return path


def _label(session_id, turns):
    title = " ".join(turns[0]["user"].split())[:48] if turns else "新会话"
    return {"id": session_id, "title": title, "turn_count": len(turns)}


@lru_cache(maxsize=512)
def _cached_label(path, session_id, modified_ns, size, inode, changed_ns):
    return _label(session_id, _read_file(path)["turns"])


def list_sessions(default_path):
    default_path = Path(default_path)
    directory = default_path.with_suffix(".sessions")
    paths = [p for p in directory.glob("*.json") if re.fullmatch(r"[a-f0-9]{32}", p.stem)]
    sessions = []
    for path in [default_path, *paths]:
        session_id = "default" if path == default_path else path.stem
        modified = 0
        with _file_lock(path):
            try:
                stat = path.stat()
                modified = stat.st_mtime_ns
                label = _cached_label(path, session_id, modified, stat.st_size, stat.st_ino, stat.st_ctime_ns)
            except FileNotFoundError:
                if path != default_path:
                    continue
                label = _label(session_id, [])
            except (OSError, HTTPException):
                label = {"id": session_id, "title": "会话文件读取失败", "turn_count": 0, "unavailable": True}
        sessions.append((path == default_path, modified, label))
    sessions.sort(key=lambda item: (item[0], item[1]), reverse=True)
    return [label for _, _, label in sessions]


def create_session(default_path, write_json_atomic):
    directory = Path(default_path).with_suffix(".sessions")
    session_id = uuid.uuid4().hex
    path = directory / (session_id + ".json")
    with _file_lock(path):
        directory.mkdir(parents=True, exist_ok=True)
        write_json_atomic(path, {"turns": []})
    return _label(session_id, [])


def session_page(path, before):
    with _file_lock(path):
        data = _read_file(path)
    return _page(data, before, with_summary=True)


def compaction_snapshot(path):
    with _file_lock(path):
        data = _read_file(path)
    turns = data["turns"]
    summary = _summary_for(data)
    covered = summary["turn_count"] if summary else 0
    return summary, [(t["id"], t["revision"]) for t in turns], turns[covered:]


def store_summary(path, revisions, text, write_json_atomic):
    with _file_lock(path):
        data = _read_file(path)
        current = [(t["id"], t["revision"]) for t in data["turns"][:len(revisions)]]
        if current != revisions:
            raise HTTPException(409, "压缩期间历史记录已更新，请再试一次。")
        existing = _summary_for(data)
        if existing and existing["turn_count"] >= len(revisions):
            return existing
        summary = {"text": text, "through": revisions[-1][0], "turn_count": len(revisions)}
        data["summary"] = summary
        write_json_atomic(path, data)
        return summary


def summary_chunks(turns, limit=14000):
    """Keep all visible text, including text that spans more than one request."""
    buffer = ""
    for turn in turns:
        entries = [{"role": "user", "content": turn["user"]}, *turn["entries"]]
        for entry in entries:
            count = entry.get("count", 1)
            line = f'\n[{entry["role"]}] {entry["content"]}' + (f" ×{count}" if count > 1 else "")
            while line:
                take = limit - len(buffer)
                buffer += line[:take]
                line = line[take:]
                if len(buffer) == limit:
                    yield buffer
                    buffer = ""
    if buffer:
        yield buffer

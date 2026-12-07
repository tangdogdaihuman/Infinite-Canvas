"""事件出口：把 Tripo 任务进度广播到 /ws/stats。

providers 包不 import main（避免循环依赖），由 main.py 在启动时注入 broadcaster。
未注入时静默降级为不广播（不影响任务本身，前端仍有轮询兜底）。
"""
import asyncio

import httpx

from . import store
from .config import tripo_api_key, tripo_base_url

_broadcaster = None
_watch_timeout_s = 30 * 60      # 单任务最长观察 30 分钟
_watch_interval_s = 5


def set_broadcaster(fn):
    """main.py 启动时调用，注入 async fn(payload_dict)。"""
    global _broadcaster
    _broadcaster = fn


async def _broadcast(task_id, status, progress, credits):
    if not _broadcaster:
        return
    payload = {"task_id": task_id, "status": status, "progress": progress}
    if credits is not None:
        payload["credits"] = credits
    try:
        await _broadcaster(payload)
    except Exception:
        pass


async def watch_task(task_id: str):
    """后台观察一个任务：轮询上游并把进度广播给所有 WS 客户端，终态即停。

    提交端点 fire-and-forget 调用（asyncio.create_task）；异常全部吞掉——
    广播失败不影响业务，前端 pollTask 始终是完成判定的兜底路径。
    """
    if not task_id or not tripo_api_key():
        return
    url = f"{tripo_base_url()}/tasks/{task_id}"
    headers = {"Authorization": f"Bearer {tripo_api_key()}"}
    deadline = asyncio.get_event_loop().time() + _watch_timeout_s
    try:
        while asyncio.get_event_loop().time() < deadline:
            await asyncio.sleep(_watch_interval_s)
            try:
                async with httpx.AsyncClient(timeout=15) as client:
                    resp = await client.get(url, headers=headers)
                if resp.status_code != 200:
                    continue
                data = resp.json()
                if data.get("code") not in (0, None):
                    continue
                task = data.get("data") or {}
                status = str(task.get("status") or "")
                progress = task.get("progress")
                credits = task.get("credits_consumed")
            except Exception:
                continue
            if not status:
                continue
            store.update(task_id, status=status, progress=progress, credits=credits)
            await _broadcast(task_id, status, progress, credits)
            if status in store.TERMINAL_STATUSES:
                return
    except Exception:
        pass

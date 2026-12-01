"""Bounds for PDF delivery: memory held by responses, and repeated failures."""
import asyncio
import time
from collections import OrderedDict
from collections.abc import Awaitable, Callable, Hashable
from dataclasses import dataclass

from starlette.responses import Response


class ByteBudget:
    """Total size of the bodies being sent. Waiting is bounded by the caller."""
    def __init__(self, capacity: int) -> None:
        self.capacity = self.free = capacity
        self.changed = asyncio.Condition()

    async def acquire(self, size: int) -> None:
        assert 0 <= size <= self.capacity
        async with self.changed:
            await self.changed.wait_for(lambda: self.free >= size)
            self.free -= size

    async def release(self, size: int) -> None:
        async with self.changed:
            self.free += size
            assert self.free <= self.capacity
            self.changed.notify_all()


@dataclass
class SharedBody:
    loading: asyncio.Task[bytes]
    size: int
    users: int = 0


class SharedBodies:
    """A whole lecture opens the same page at once: concurrent deliveries of one body
    share a single copy, which is charged to the budget once."""
    def __init__(self, budget: ByteBudget, wait_seconds: float = 1) -> None:
        self.budget, self.wait_seconds = budget, wait_seconds
        self.bodies: dict[Hashable, SharedBody] = {}

    async def acquire(self, key: Hashable, size: int, load: Callable[[], Awaitable[bytes]]) -> bytes:
        """TimeoutError when the budget stays exhausted. Every success needs one release(key)."""
        body = self.bodies.get(key)
        if body is None:
            body = self.bodies[key] = SharedBody(asyncio.create_task(self.load(size, load)), size)
        body.users += 1
        try:
            return await asyncio.shield(body.loading)
        except BaseException:
            await asyncio.shield(self.release(key))
            raise

    async def load(self, size: int, load: Callable[[], Awaitable[bytes]]) -> bytes:
        # Short, because waiting requests hold handler slots; viewers retry.
        await asyncio.wait_for(self.budget.acquire(size), self.wait_seconds)
        try:
            return await load()
        except BaseException:
            await asyncio.shield(self.budget.release(size))
            raise

    async def release(self, key: Hashable) -> None:
        body = self.bodies[key]
        body.users -= 1
        if body.users:
            return
        del self.bodies[key]
        try:
            await body.loading  # unfinished when all its users were cancelled
        except Exception:
            return  # load() has returned the bytes already
        await self.budget.release(body.size)


class BudgetedResponse(Response):
    """Releases its body once sent, aborted or timed out."""
    def __init__(self, content: bytes, release: Callable[[], Awaitable[None]], seconds: float = 120, **kwargs) -> None:
        super().__init__(content, **kwargs)
        self.release, self.seconds = release, seconds

    async def __call__(self, scope, receive, send) -> None:
        try:
            # A deliberately slow reader must not hold memory forever.
            await asyncio.wait_for(super().__call__(scope, receive, send), self.seconds)
        except TimeoutError:
            pass
        finally:
            await asyncio.shield(self.release())


class RecentFailures:
    """Remembers failed work for a while, so readers cannot repeat it on every view."""
    def __init__(self, seconds: float = 600, limit: int = 256) -> None:
        self.seconds, self.limit = seconds, limit
        self.until: OrderedDict[Hashable, float] = OrderedDict()

    def add(self, key: Hashable) -> None:
        self.until.pop(key, None)
        self.until[key] = time.monotonic() + self.seconds
        while len(self.until) > self.limit:
            self.until.popitem(last=False)

    def __contains__(self, key: Hashable) -> bool:
        return self.until.get(key, 0) > time.monotonic()

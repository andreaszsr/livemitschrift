"""Bounds for PDF delivery: memory held by responses, and repeated failures."""
import asyncio
import time
from collections import OrderedDict
from collections.abc import Hashable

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


class BudgetedResponse(Response):
    """Returns its bytes to the budget once sent, aborted or timed out."""
    def __init__(self, content: bytes, budget: ByteBudget, acquired: int, seconds: float = 120, **kwargs) -> None:
        super().__init__(content, **kwargs)
        self.budget, self.acquired, self.seconds = budget, acquired, seconds

    async def __call__(self, scope, receive, send) -> None:
        try:
            # A deliberately slow reader must not hold memory forever.
            await asyncio.wait_for(super().__call__(scope, receive, send), self.seconds)
        except TimeoutError:
            pass
        finally:
            await asyncio.shield(self.budget.release(self.acquired))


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

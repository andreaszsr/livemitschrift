"""No single client may shut out all others."""
import asyncio
from types import SimpleNamespace

import pytest

from app.access import MAX_PENDING, MAX_PENDING_PER_CLIENT, PublisherAccess
from app.security import ClientShares, PublicGuard, client_key
from app.settings import Settings
from clients import TEST_KEY


@pytest.mark.parametrize(('address', 'expected'), [
    ('192.0.2.1', '192.0.2.1'), ('::ffff:192.0.2.1', '192.0.2.1'), ('2001:db8:1:2:3::4', '2001:db8:1:2::/64'), ('unknown', 'unknown')])
def test_client_identity(address, expected):
    assert client_key(address) == expected


def test_shares_are_per_client_and_kind_and_leave_no_residue():
    shares = ClientShares(75)
    for _ in range(3):
        assert shares.allows('reader', 'a', 4)
        shares.add('reader', 'a')
    assert not shares.allows('reader', 'a', 4)
    assert shares.allows('reader', 'b', 4) and shares.allows('http', 'a', 4)
    for _ in range(3):
        shares.remove('reader', 'a')
    assert not shares.held
    assert ClientShares(1).allows('reader', 'a', 4)  # at least one


def scope(client, kind):
    path = '/ws/notebook/v2/view/x' if kind == 'websocket' else '/health'
    return {'type': kind, 'path': path, 'scheme': 'ws' if kind == 'websocket' else 'http', 'client': (client, 1), 'headers': [(b'host', b'localhost')]}


@pytest.mark.parametrize(('kind', 'limit'), [('websocket', 45), ('http', 192)])
def test_guard_keeps_room_for_other_clients(kind, limit):
    async def scenario():
        finish, entered, rejected = asyncio.Event(), [], []

        async def app(scope, receive, send):
            entered.append(scope['client'][0])
            await finish.wait()

        async def send(message):
            rejected.append(message)

        guard = PublicGuard(app, Settings(max_readers=60, max_connections=100, max_http=256), '')
        tasks = [asyncio.create_task(guard(scope('192.0.2.1', kind), None, send)) for _ in range(limit + 5)]
        await asyncio.sleep(.05)
        assert len(entered) == limit and rejected
        tasks.append(asyncio.create_task(guard(scope('192.0.2.2', kind), None, send)))
        await asyncio.sleep(.05)
        assert entered[-1] == '192.0.2.2'
        finish.set()
        await asyncio.gather(*tasks)
        assert not guard.shares.held and guard.connections == guard.readers == guard.http_active == 0
    asyncio.run(scenario())


def test_two_reconnect_waves_from_one_address_are_admitted(monkeypatch):
    async def scenario():
        clock = [1000.0]
        monkeypatch.setattr('app.security.time.monotonic', lambda: clock[0])
        finish, rejected = asyncio.Event(), []

        async def app(scope, receive, send):
            await finish.wait()

        async def send(message):
            rejected.append(message)

        guard = PublicGuard(app, Settings(max_readers=200, max_connections=240), '')

        async def wave():
            nonlocal finish
            finish = asyncio.Event()
            tasks = [asyncio.create_task(guard(scope('192.0.2.1', 'websocket'), None, send)) for _ in range(150)]
            await asyncio.sleep(0)
            admitted = guard.readers
            finish.set()
            await asyncio.gather(*tasks)
            return admitted

        # The first connect and an immediate reconnect; the next full wave fits after the refill.
        assert [await wave(), await wave()] == [150, 150] and not rejected
        clock[0] += 30
        assert await wave() == 150 and not rejected
        # Connection floods from one address stay bounded.
        for _ in range(4):
            await wave()
        assert rejected
    asyncio.run(scenario())


def test_waiting_publisher_sockets_are_bounded_and_released(monkeypatch):
    async def scenario():
        access, proceed = PublisherAccess(TEST_KEY), asyncio.Event()

        async def authenticate(socket):
            await proceed.wait()
            return socket.client.host

        monkeypatch.setattr(access, 'authenticate', authenticate)

        class Socket:
            def __init__(self, host):
                self.client, self.code, self.accepted = SimpleNamespace(host=host), None, False

            async def accept(self):
                self.accepted = True

            async def close(self, code):
                self.code = code

        def start(host):
            sockets.append(Socket(host))
            tasks.append(asyncio.create_task(access.admit(sockets[-1])))

        sockets, tasks = [], []
        for client in range(5):
            for _ in range(MAX_PENDING_PER_CLIENT + 1):
                start(f'192.0.2.{client}')
        await asyncio.sleep(.05)
        accepted = [socket for socket in sockets if socket.accepted]
        assert len(accepted) == MAX_PENDING == access.pending.total()
        assert {socket.code for socket in sockets if not socket.accepted} == {1013}
        proceed.set()
        await asyncio.gather(*tasks)
        assert not access.pending
        assert await access.admit(Socket('192.0.2.0')) == '192.0.2.0'
    asyncio.run(scenario())

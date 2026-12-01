"""Real sockets: readers that stop reading must not keep others from being served."""
from contextlib import contextmanager
import socket
import sys
import threading
import time
from urllib.request import urlopen

import pytest
import uvicorn

from app import transport
from app.access import PublisherAccess
from app.main import create_app
from app.settings import Settings

BODY = 8_000_000


@contextmanager
def serving(tmp_path, monkeypatch, seconds):
    monkeypatch.setattr(transport, 'PROGRESS_SECONDS', seconds)
    app = create_app(tmp_path, access=PublisherAccess(None), settings=Settings(max_http=4))

    @app.get('/large')
    async def large():
        from starlette.responses import Response
        return Response(b'x' * BODY)

    server = uvicorn.Server(uvicorn.Config(app, port=0, http=transport.ProgressProtocol, log_level='critical', timeout_graceful_shutdown=1))
    thread = threading.Thread(target=server.run)
    thread.start()
    try:
        while not server.started:
            time.sleep(.01)
        yield server.servers[0].sockets[0].getsockname()[1]
    finally:
        server.should_exit = True
        thread.join(10)


def slow_reader(port, request=b'GET /large HTTP/1.1\r\nHost: localhost\r\n\r\n'):
    client = socket.socket()
    client.setsockopt(socket.SOL_SOCKET, socket.SO_RCVBUF, 2048)
    client.connect(('127.0.0.1', port))
    client.sendall(request)
    client.settimeout(5)
    return client


def aborted(client):
    """True when the server ends the connection before the whole body was sent."""
    received = 0
    try:
        while chunk := client.recv(65536):
            received += len(chunk)
    except ConnectionError:
        return True
    return received < BODY


def test_more_slow_readers_than_slots_do_not_block_others(tmp_path, monkeypatch):
    with serving(tmp_path, monkeypatch, 60) as port:
        clients = [slow_reader(port) for _ in range(12)]
        time.sleep(.5)
        started = time.monotonic()
        assert urlopen(f'http://127.0.0.1:{port}/health', timeout=3).status == 200
        assert time.monotonic() - started < 2
        for client in clients:
            client.close()


@pytest.mark.parametrize('request_bytes', [b'GET /large HTTP/1.1\r\nHost: localhost\r\n\r\n', b'GET /lar', b''])
def test_connections_without_progress_are_aborted(tmp_path, monkeypatch, request_bytes):
    with serving(tmp_path, monkeypatch, .3) as port:
        client = slow_reader(port, request_bytes)
        time.sleep(1.5)
        assert aborted(client)


# Telling a slow reader from a stalled one needs the kernel's send queue (TIOCOUTQ),
# which only Linux reports for sockets; the server image and CI run on Linux.
@pytest.mark.skipif(sys.platform != 'linux', reason='needs the kernel send queue of a socket (Linux)')
def test_a_slow_but_steady_reader_gets_everything(tmp_path, monkeypatch):
    with serving(tmp_path, monkeypatch, .5) as port:
        client = slow_reader(port)
        received = 0
        for _ in range(8):  # well beyond several checks, about 100 kB/s
            time.sleep(.4)
            target = received + 40_000
            while received < target:
                received += len(client.recv(8192))
        while chunk := client.recv(1_000_000) if received < BODY else b'':
            received += len(chunk)
        assert received >= BODY

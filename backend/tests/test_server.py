"""The transport limit must never be lower than the configured application limits."""
import pytest

from app import server
from app.settings import Settings


@pytest.mark.parametrize(('connections', 'http'), [(128, 32), (512, 128), (60, 4)])
def test_transport_limit_leaves_room_for_http_beside_all_websockets(monkeypatch, connections, http):
    started = {}
    monkeypatch.setattr(server.uvicorn, 'run', lambda *args, **options: started.update(options))
    monkeypatch.setenv('LIVEMITSCHRIFT_MAX_CONNECTIONS', str(connections))
    monkeypatch.setenv('LIVEMITSCHRIFT_MAX_HTTP', str(http))
    server.main()
    assert started['limit_concurrency'] == connections + http
    assert server.concurrency_limit(Settings()) == 160  # unchanged default

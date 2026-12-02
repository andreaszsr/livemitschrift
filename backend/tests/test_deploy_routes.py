"""The nginx allow list of deploy/vm must stay in step with the backend's routes.

nginx answers 404 for every request its map does not classify, so a route added
to the backend without a matching entry would silently fail on that deployment.
"""
import re
from pathlib import Path

from fastapi.routing import APIRoute, APIWebSocketRoute
from starlette.routing import Mount

from app.main import create_app

TEMPLATE = Path(__file__).resolve().parents[2] / 'deploy/vm/files/nginx-site.conf.in'
# Example values for path parameters; they must satisfy the nginx patterns.
SAMPLES = {'identity': '0' * 64, 'asset_id': '1' * 64, 'page_id': 'page-1', 'number': '3'}
WRITE_CLASSES = {'publish', 'pdf-put', 'image-put', 'withdraw'}


def allow_list() -> list[tuple[re.Pattern[str], str]]:
    """The regex entries of the `$lm_class` map, in nginx's first-match order."""
    text = TEMPLATE.read_text()
    block = re.search(r'map "\$request_method \$uri" \$lm_class \{(.*?)\n\}', text, re.S)
    assert block, 'lm_class map not found'
    entries = re.findall(r'^\s*"~(.+?)"\s+([\w-]+);', block.group(1), re.M)
    assert entries
    return [(re.compile(pattern), name) for pattern, name in entries]


def classify(method: str, uri: str, entries) -> str:
    key = f'{method} {uri}'
    return next((name for pattern, name in entries if pattern.search(key)), 'unknown')


def example(path: str) -> str:
    def value(match: re.Match[str]) -> str:
        name = match.group(1)
        assert name in SAMPLES, f'add an example value for path parameter {name!r}'
        return SAMPLES[name]
    return re.sub(r'\{(\w+)(?::\w+)?\}', value, path)


def backend_requests(tmp_path) -> list[tuple[str, str]]:
    requests = []
    for route in create_app(tmp_path / 'data').routes:
        if isinstance(route, APIRoute):
            requests += [(method, example(route.path)) for method in sorted(route.methods)]
        elif isinstance(route, APIWebSocketRoute):
            requests.append(('GET', example(route.path)))
        elif isinstance(route, Mount):
            requests.append(('GET', f'{route.path}/module.js'))
    assert requests
    return requests


def test_every_backend_route_is_allowed(tmp_path):
    entries = allow_list()
    for method, uri in backend_requests(tmp_path):
        name = classify(method, uri, entries)
        assert name != 'unknown', f'{method} {uri} is missing from {TEMPLATE.name}'
        # "lmctl disable publish" must catch every write.
        writes = method in {'POST', 'PUT', 'DELETE', 'PATCH'} or uri.startswith('/ws/sync/')
        assert (name in WRITE_CLASSES) == writes, f'{method} {uri} is classified as {name}'


def test_every_allow_list_entry_serves_a_route(tmp_path):
    requests = backend_requests(tmp_path)
    entries = allow_list()
    for pattern, name in entries:
        if not any(pattern.search(f'{method} {uri}') for method, uri in requests):
            raise AssertionError(f'{name} entry {pattern.pattern!r} matches no backend route')


def test_unknown_paths_are_refused():
    entries = allow_list()
    assert classify('GET', '/admin', entries) == 'unknown'
    assert classify('POST', '/api/notebook/' + '0' * 64 + '/page/a/preview', entries) == 'unknown'
    assert classify('GET', '/notebook/' + 'g' * 64, entries) == 'unknown'

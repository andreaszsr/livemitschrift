"""Personal publisher keys, notebook ownership, quotas, revocation and the admin CLI."""
from contextlib import contextmanager
import hashlib
import sqlite3

import pytest
from starlette.websockets import WebSocketDisconnect

from app.accounts import Accounts, normalize_username
from app.main import create_app
from app.page_store import PageStore, metadata
from app.users import main as users_cli
from clients import AuthorizedClient as TestClient, TEST_KEY
from fixtures import IDENTITY, SECRET, snapshot
from test_paged import edit

HEAD = 'a' * 64
OTHER_SECRET = '8' * 64
OTHER_IDENTITY = hashlib.sha256(OTHER_SECRET.encode()).hexdigest()


@contextmanager
def publisher(client, key):
    with client.websocket_connect('wss://testserver/ws/sync/v2/publish') as socket:
        socket.send_json({'type': 'authenticate', 'key': key})
        yield socket


def publish(socket, secret=SECRET):
    assert socket.receive_json() == {'type': 'authenticated'}
    socket.send_json({'type': 'hello', 'secret': secret, 'sequence': 0, 'head': HEAD, 'firstPending': None})
    resume = socket.receive_json()
    assert resume['type'] == 'resume'
    state = snapshot()
    socket.send_json({'type': 'recover_begin', 'sequence': 0, 'head': HEAD, 'snapshot': metadata(state)})
    for topic in state['notebook']['topics']:
        for page in topic['pages']:
            socket.send_json({'type': 'recover_page', 'page': page})
            socket.receive_json()
    socket.send_json({'type': 'recover_end'})
    return socket.receive_json()


def closed_code(socket):
    with pytest.raises(WebSocketDisconnect) as closed:
        while True:
            socket.receive_json()
    return closed.value.code


def setup_users(tmp_path):
    accounts = Accounts(PageStore(tmp_path))
    accounts.add_user('mustermann', 'Erika Mustermann')
    accounts.add_user('schmidt')
    return accounts, accounts.create_token('mustermann'), accounts.create_token('schmidt')


def test_personal_key_publishes_and_owns_the_notebook(tmp_path):
    accounts, erika, other = setup_users(tmp_path)
    with TestClient(create_app(tmp_path)) as client:
        with publisher(client, erika) as socket:
            assert publish(socket) == {'type': 'ack', 'sequence': 0}
        assert accounts.notebooks()[0]['owner'] == 'mustermann'
        # Another lecturer, and even an administrator, cannot publish into it.
        for key in (other, TEST_KEY):
            with publisher(client, key) as socket:
                assert socket.receive_json() == {'type': 'authenticated'}
                socket.send_json({'type': 'hello', 'secret': SECRET, 'sequence': 0, 'head': HEAD, 'firstPending': None})
                assert closed_code(socket) == 4403


def test_keys_are_stored_hashed_and_revocation_or_disabling_blocks_access(tmp_path):
    accounts, erika, _ = setup_users(tmp_path)
    with sqlite3.connect(tmp_path / 'notebooks.sqlite3') as db:
        assert erika not in {row[0] for row in db.execute('SELECT hash FROM tokens')}
    with TestClient(create_app(tmp_path)) as client:
        accounts.set_disabled('mustermann', True)
        with publisher(client, erika) as socket:
            assert closed_code(socket) == 4401
        accounts.set_disabled('mustermann', False)
        accounts.revoke_token('mustermann', accounts.tokens('mustermann')[0]['id'])
        with publisher(client, erika) as socket:
            assert closed_code(socket) == 4401


def test_revocation_ends_a_running_publishing_session_at_the_next_commit(tmp_path):
    accounts, erika, _ = setup_users(tmp_path)
    with TestClient(create_app(tmp_path)) as client:
        with publisher(client, erika) as socket:
            assert publish(socket)['type'] == 'ack'
            accounts.revoke_token('mustermann', accounts.tokens('mustermann')[0]['id'])
            socket.send_json(edit(sequence=1))
            assert closed_code(socket) == 4401


def test_existing_ownerless_notebooks_are_claimed_by_their_first_publisher(tmp_path):
    accounts, erika, other = setup_users(tmp_path)
    with TestClient(create_app(tmp_path)) as client:
        with publisher(client, erika) as socket:
            publish(socket)
        with sqlite3.connect(tmp_path / 'notebooks.sqlite3') as db:
            db.execute('UPDATE notebooks SET owner_id=NULL')
        with publisher(client, other) as socket:
            assert socket.receive_json() == {'type': 'authenticated'}
            socket.send_json({'type': 'hello', 'secret': SECRET, 'sequence': 0, 'head': HEAD, 'firstPending': None})
            assert socket.receive_json()['type'] == 'resume'
        assert accounts.notebooks()[0]['owner'] == 'schmidt'


def test_personal_notebook_quota(tmp_path, monkeypatch):
    monkeypatch.setenv('LIVEMITSCHRIFT_MAX_NOTEBOOKS_PER_USER', '1')
    _, erika, _ = setup_users(tmp_path)
    with TestClient(create_app(tmp_path)) as client:
        with publisher(client, erika) as socket:
            assert publish(socket)['type'] == 'ack'
        with publisher(client, erika) as socket:
            assert socket.receive_json() == {'type': 'authenticated'}
            socket.send_json({'type': 'hello', 'secret': OTHER_SECRET, 'sequence': 0, 'head': HEAD, 'firstPending': None})
            socket.receive_json()
            socket.send_json({'type': 'recover_begin', 'sequence': 0, 'head': HEAD, 'snapshot': metadata(snapshot())})
            for topic in snapshot()['notebook']['topics']:
                for page in topic['pages']:
                    socket.send_json({'type': 'recover_page', 'page': page}); socket.receive_json()
            socket.send_json({'type': 'recover_end'})
            assert closed_code(socket) == 4413


def test_withdraw_and_pdf_upload_respect_ownership(tmp_path):
    _, erika, other = setup_users(tmp_path)
    data = b'%PDF- fixture'; asset = hashlib.sha256(data).hexdigest()
    key = lambda value: {'X-LiveMitschrift-Publisher-Key': value}
    with TestClient(create_app(tmp_path)) as client:
        with publisher(client, erika) as socket:
            publish(socket)
        upload = {'Authorization': f'Bearer {SECRET}'}
        assert client.post(f'/api/sync/pdf/{asset}', content=data, headers={**upload, **key(other)}).status_code == 403
        assert client.post(f'/api/sync/pdf/{asset}', content=data, headers={**upload, **key(erika)}).status_code == 200
        assert client.delete(f'/api/notebook/{IDENTITY}', headers=key(other)).status_code == 403
        assert client.delete(f'/api/notebook/{OTHER_IDENTITY}', headers=key(other)).status_code == 404
        assert client.delete(f'/api/notebook/{IDENTITY}', headers=key(erika)).status_code == 204
        # Administrators may withdraw any identity, e.g. after abuse.
        assert client.delete(f'/api/notebook/{OTHER_IDENTITY}', headers=key(TEST_KEY)).status_code == 204


def upload(client, key, secret, data, kind='pdf'):
    return client.post(f'/api/sync/{kind}/{hashlib.sha256(data).hexdigest()}', content=data,
                       headers={'Authorization': f'Bearer {secret}', 'X-LiveMitschrift-Publisher-Key': key})


def test_uploads_before_publication_are_owned_and_can_be_withdrawn(tmp_path):
    accounts, erika, other = setup_users(tmp_path)
    key = lambda value: {'X-LiveMitschrift-Publisher-Key': value}
    with TestClient(create_app(tmp_path)) as client:
        assert upload(client, erika, OTHER_SECRET, b'%PDF-1').status_code == 200
        assert upload(client, other, OTHER_SECRET, b'%PDF-2').status_code == 403
        with publisher(client, other) as socket:
            assert socket.receive_json() == {'type': 'authenticated'}
            socket.send_json({'type': 'hello', 'secret': OTHER_SECRET, 'sequence': 0, 'head': HEAD, 'firstPending': None})
            assert closed_code(socket) == 4403
        assert {u['username']: u['bytes'] for u in accounts.users()}['mustermann'] == 6
        assert client.delete(f'/api/notebook/{OTHER_IDENTITY}', headers=key(other)).status_code == 403
        assert client.delete(f'/api/notebook/{OTHER_IDENTITY}', headers=key(erika)).status_code == 204
        assert {u['username']: u['bytes'] for u in accounts.users()}['mustermann'] == 0
        assert upload(client, erika, OTHER_SECRET, b'%PDF-1').status_code == 410


def test_notebook_quota_counts_uploads_before_publication_once(tmp_path, monkeypatch):
    monkeypatch.setenv('LIVEMITSCHRIFT_MAX_NOTEBOOKS_PER_USER', '1')
    _, erika, _ = setup_users(tmp_path)
    with TestClient(create_app(tmp_path)) as client:
        assert upload(client, erika, SECRET, b'%PDF-1').status_code == 200
        assert upload(client, erika, OTHER_SECRET, b'%PDF-1').status_code == 413
        assert upload(client, erika, SECRET, b'%PDF-2').status_code == 200
        with publisher(client, erika) as socket:  # publishing turns the reservation into the notebook
            assert publish(socket)['type'] == 'ack'
        assert upload(client, erika, SECRET, b'%PDF-3').status_code == 200
        assert upload(client, erika, OTHER_SECRET, b'%PDF-1').status_code == 413
        assert upload(client, TEST_KEY, OTHER_SECRET, b'%PDF-1').status_code == 200  # administrator
    with sqlite3.connect(tmp_path / 'notebooks.sqlite3') as db:
        assert db.execute('SELECT identity FROM reservations').fetchall() == [(OTHER_IDENTITY,)]


def test_storage_quota_is_per_account_and_a_refused_upload_leaves_no_trace(tmp_path, monkeypatch):
    monkeypatch.setenv('LIVEMITSCHRIFT_MAX_BYTES_PER_USER', '1048576')
    accounts, erika, other = setup_users(tmp_path)
    large = b'%PDF-' + b'x' * 700_000
    with TestClient(create_app(tmp_path)) as client:
        assert upload(client, erika, SECRET, large).status_code == 200
        assert upload(client, erika, SECRET, large).status_code == 200  # same content, stored once
        assert upload(client, erika, OTHER_SECRET, large + b'y').status_code == 413
        assert accounts.store.owner(OTHER_IDENTITY) is None
        assert upload(client, other, OTHER_SECRET, large + b'y').status_code == 200


def test_admin_lists_and_removes_unpublished_uploads_only(tmp_path, capsys):
    run = lambda *args: users_cli(list(args), directory=tmp_path) or capsys.readouterr().out
    _, erika, _ = setup_users(tmp_path)
    with TestClient(create_app(tmp_path)) as client:
        assert upload(client, erika, OTHER_SECRET, b'%PDF-1').status_code == 200
        with publisher(client, erika) as socket:
            assert publish(socket)['type'] == 'ack'
        assert upload(client, erika, SECRET, b'%PDF-1').status_code == 200
        with sqlite3.connect(tmp_path / 'notebooks.sqlite3') as db:  # stored by an earlier release
            db.execute("INSERT INTO assets VALUES(?,?,?,'pdf')", ('e' * 64, 'f' * 64, b'old'))
        listed = run('uploads')
        assert OTHER_IDENTITY in listed and 'mustermann' in listed and '(no owner)' in listed and IDENTITY not in listed
        run('remove-uploads', OTHER_IDENTITY)
        run('remove-uploads', 'e' * 64)
        assert run('uploads') == ''
        with pytest.raises(SystemExit):
            run('remove-uploads', IDENTITY)
        assert upload(client, erika, OTHER_SECRET, b'%PDF-1').status_code == 200  # not blocked


def test_page_extracts_never_use_the_last_quarter_of_the_database(tmp_path):
    store = PageStore(tmp_path, max_bytes=4_000_000)
    for number in range(8):
        store.cache_pdf_page('a' * 64, 'b' * 64, number, b'x' * 600_000)
    with store.connect() as db:
        assert 0 < db.execute('SELECT sum(length(data)) FROM pdf_pages').fetchone()[0] <= 3_000_000
    store.put_asset('c' * 64, hashlib.sha256(b'n' * 600_000).hexdigest(), b'n' * 600_000)  # notes still fit


def test_failed_authentication_is_throttled_per_client(tmp_path):
    setup_users(tmp_path)
    with TestClient(create_app(tmp_path)) as client:
        codes = [client.delete(f'/api/notebook/{IDENTITY}', headers={'X-LiveMitschrift-Publisher-Key': 'e' * 64}).status_code for _ in range(12)]
        assert codes[:10] == [401] * 10 and codes[-1] == 429


def test_version_1_database_migrates_without_losing_notebooks(tmp_path):
    with sqlite3.connect(tmp_path / 'notebooks.sqlite3') as db:
        db.execute('CREATE TABLE notebooks(identity TEXT PRIMARY KEY, sequence INTEGER NOT NULL, snapshot TEXT NOT NULL, head TEXT NOT NULL)')
        db.execute("INSERT INTO notebooks VALUES('x', 3, '{\"notebook\":{\"title\":\"Alt\"}}', 'h')")
        db.execute('PRAGMA user_version=1')
    store = PageStore(tmp_path)
    with store.connect() as db:
        assert db.execute('PRAGMA user_version').fetchone() == (2,)
        assert db.execute('SELECT sequence, owner_id FROM notebooks').fetchone() == (3, None)
    assert Accounts(store).notebooks() == [{'identity': 'x', 'title': 'Alt', 'owner': None}]


def test_usernames_are_normalized_and_validated():
    assert normalize_username(' Mustermann@Example.edu ') == 'mustermann'
    for invalid in ('', '-x', 'a b', 'ä', 'x' * 65):
        with pytest.raises(ValueError):
            normalize_username(invalid)


def test_admin_cli_manages_users_keys_and_ownership(tmp_path, capsys):
    run = lambda *args: users_cli(list(args), directory=tmp_path) or capsys.readouterr().out
    assert 'Added' in run('add', 'mustermann', '--name', 'Erika Mustermann')
    with pytest.raises(SystemExit):
        run('add', 'admin')
    key = run('key-create', 'mustermann', '--label', 'MacBook').strip().splitlines()[-1]
    assert len(key) == 64 and Accounts(PageStore(tmp_path)).resolve(key).username == 'mustermann'
    assert 'keys: 1' in run('list')
    assert 'MacBook' in run('keys', 'mustermann')
    run('key-revoke', 'mustermann', '1')
    assert Accounts(PageStore(tmp_path)).resolve(key) is None
    assert 'REVOKED' in run('keys', 'mustermann')
    with TestClient(create_app(tmp_path)) as client:
        with publisher(client, TEST_KEY) as socket:
            publish(socket)
    assert 'admin' in run('notebooks')
    assert 'now belongs to mustermann' in run('transfer', IDENTITY[:12], 'mustermann')
    assert 'mustermann' in run('notebooks')


def test_admin_cli_lists_users_as_json(tmp_path, capsys):
    """The JSON form is the contract for automation; the text form is allowed to change."""
    import json

    run = lambda *args: users_cli(list(args), directory=tmp_path) or capsys.readouterr().out
    run('add', 'Mustermann', '--name', 'Erika Mustermann')
    run('disable', 'mustermann')
    payload = json.loads(run('list', '--json'))
    assert payload['users'] == [
        {'username': 'mustermann', 'name': 'Erika Mustermann', 'role': 'lecturer', 'disabled': True,
         'keys': 0, 'notebooks': 0, 'bytes': 0},
    ]


def test_admin_cli_issue_creates_account_and_key_in_one_step(tmp_path, capsys):
    import json

    run = lambda *args: users_cli(list(args), directory=tmp_path) or capsys.readouterr().out
    answer = json.loads(run('issue', 'Prof.Neu', '--name', 'Prof Neu', '--label', 'Notebook', '--json'))
    assert answer['username'] == 'prof.neu'
    accounts = Accounts(PageStore(tmp_path))
    assert accounts.resolve(answer['key']).username == 'prof.neu'
    assert [key['label'] for key in accounts.tokens('prof.neu')] == ['Notebook']
    # A second call reuses the account instead of failing on it.
    again = json.loads(run('issue', 'prof.neu', '--json'))
    assert again['key'] != answer['key']
    assert accounts.resolve(again['key']).username == 'prof.neu'


def test_admin_cli_issue_refuses_a_disabled_account(tmp_path, capsys):
    """A key must never undo a lock, and it must not be issued in a gap between two calls."""
    run = lambda *args: users_cli(list(args), directory=tmp_path) or capsys.readouterr().out
    run('issue', 'prof.weg', '--json')
    run('disable', 'prof.weg')
    with pytest.raises(SystemExit, match='disabled'):
        run('issue', 'prof.weg', '--json')
    accounts = Accounts(PageStore(tmp_path))
    assert len(accounts.tokens('prof.weg')) == 1  # the key from before, no new one
    assert [user for user in accounts.users() if user['username'] == 'prof.weg'][0]['disabled'] is True  # never enabled as a side effect


def test_key_create_can_require_an_enabled_account(tmp_path):
    accounts = Accounts(PageStore(tmp_path))
    accounts.add_user('prof.alt', 'Prof Alt')
    accounts.set_disabled('prof.alt', True)
    with pytest.raises(ValueError, match='disabled'):
        accounts.create_token('prof.alt', require_enabled=True)
    assert accounts.tokens('prof.alt') == []
    assert accounts.create_token('prof.alt')  # the operator path is unchanged


@pytest.mark.parametrize('issue', [lambda accounts: accounts.create_token('prof.alt', require_enabled=True),
                                   lambda accounts: accounts.issue('prof.alt')])
def test_disabled_check_runs_inside_the_write_transaction(tmp_path, issue):
    """A lock must not land between the check and the new key: the check needs the write lock."""
    store = PageStore(tmp_path)
    accounts = Accounts(store)
    accounts.add_user('prof.alt')
    statements: list[str] = []
    original = store.connect

    @contextmanager
    def traced():
        with original() as db:
            db.set_trace_callback(statements.append)
            yield db

    store.connect = traced
    issue(accounts)
    begin = statements.index('BEGIN IMMEDIATE')
    check = next(i for i, sql in enumerate(statements) if sql.startswith('SELECT id,disabled'))
    assert begin < check

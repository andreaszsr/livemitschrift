"""Manage publishing accounts on the server (host administrator only, no web endpoint).

Run inside the container, e.g.:
    docker compose exec backend python -m app.users add mustermann --name "Erika Mustermann"
    docker compose exec backend python -m app.users key-create mustermann --label "MacBook"
"""
import argparse
import json
from datetime import datetime
from pathlib import Path

from .accounts import Accounts, normalize_username
from .page_store import PageStore
from .settings import Settings, server_directory


def when(timestamp: int | None) -> str:
    return datetime.fromtimestamp(timestamp).strftime('%Y-%m-%d %H:%M') if timestamp else '—'


def main(argv: list[str] | None = None, directory: Path | None = None) -> None:
    parser = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    commands = parser.add_subparsers(dest='command', required=True)
    add = commands.add_parser('add', help='Add a person allowed to publish')
    add.add_argument('username'); add.add_argument('--name', help='Display name'); add.add_argument('--admin', action='store_true')
    listing = commands.add_parser('list', help='List people with their keys and notebooks')
    listing.add_argument('--json', action='store_true', help='Machine-readable output for automation')
    for name, text in (('disable', 'Disable a person (all keys stop working)'), ('enable', 'Enable a disabled person again'), ('keys', 'List the keys of a person')):
        commands.add_parser(name, help=text).add_argument('username')
    create = commands.add_parser('key-create', help='Create a personal key (shown once)')
    create.add_argument('username'); create.add_argument('--label', default='Mac')
    issue = commands.add_parser('issue', help='Create the account if needed and its key, in one step')
    issue.add_argument('username'); issue.add_argument('--name', help='Display name'); issue.add_argument('--label', default='Mac')
    issue.add_argument('--json', action='store_true', help='Machine-readable output for automation')
    revoke = commands.add_parser('key-revoke', help='Revoke a key')
    revoke.add_argument('username'); revoke.add_argument('key_id', type=int)
    commands.add_parser('notebooks', help='List notebooks with their owners')
    transfer = commands.add_parser('transfer', help='Transfer a notebook to another person')
    transfer.add_argument('identity', help='Notebook identity (at least 8 characters)'); transfer.add_argument('username')
    commands.add_parser('uploads', help='List uploaded files without a published notebook')
    remove = commands.add_parser('remove-uploads', help='Delete such files (not while someone is publishing for the first time)')
    remove.add_argument('identity', help='Full identity from the list')
    args = parser.parse_args(argv)

    settings = Settings.configured()
    accounts = Accounts(PageStore(directory or server_directory(), max_bytes=settings.max_database_bytes, max_notebooks=settings.max_notebooks))
    try:
        if args.command == 'add':
            accounts.add_user(args.username, args.name, args.admin)
            print(f'Added: {args.username}. Create a key with: key-create {args.username}')
        elif args.command == 'list' and args.json:
            # The text form is for people and changes with them; a script that
            # reads it breaks silently. This form is the contract instead.
            print(json.dumps({'users': accounts.users()}, ensure_ascii=False))
        elif args.command == 'list':
            for user in accounts.users():
                state = 'disabled' if user['disabled'] else user['role']
                print(f"{user['username']:<20} {user['name']:<28} {state:<9} keys: {user['keys']}  notebooks: {user['notebooks']}  files: {user['bytes'] // 1_000_000} MB")
        elif args.command in ('disable', 'enable'):
            accounts.set_disabled(args.username, args.command == 'disable')
            print('Disabled.' if args.command == 'disable' else 'Enabled.')
        elif args.command == 'keys':
            for key in accounts.tokens(args.username):
                print(f"#{key['id']:<4} {key['label']:<24} created {when(key['created'])}  last used {when(key['last_used'])}{'  REVOKED' if key['revoked'] else ''}")
        elif args.command == 'issue':
            key = accounts.issue(args.username, args.name, args.label)
            if args.json:
                print(json.dumps({'username': normalize_username(args.username), 'key': key}, ensure_ascii=False))
            else:
                print('Personal access key (shown once, hand it over securely):')
                print(key)
        elif args.command == 'key-create':
            key = accounts.create_token(args.username, args.label)
            print('Personal access key (shown only now; hand it over securely):')
            print(key)
        elif args.command == 'key-revoke':
            accounts.revoke_token(args.username, args.key_id)
            print('Revoked. Open connections end at the next save.')
        elif args.command == 'notebooks':
            for notebook in accounts.notebooks():
                print(f"{notebook['identity'][:12]}  {notebook['owner'] or '(no owner)':<20} {notebook['title']}")
        elif args.command == 'transfer':
            identity = accounts.transfer(args.identity, args.username)
            print(f'{identity[:12]} now belongs to {args.username}.')
        elif args.command == 'uploads':
            for upload in accounts.store.unpublished_uploads():
                print(f"{upload['identity']}  {upload['owner'] or '(no owner)':<20} {when(upload['created']):<16}  {upload['bytes'] // 1_000_000} MB")
        elif args.command == 'remove-uploads':
            accounts.store.remove_unpublished(args.identity)
            print('Deleted.')
    except ValueError as error:
        raise SystemExit(f'Error: {error}') from None


if __name__ == '__main__':
    main()

"""Install deploy/vm on a disposable Debian 13 VM (Lima, macOS) and check it from the host.

The Mac plays the organisation's TLS proxy: it is the only address the VM's
firewall admits on port 443. The script installs with the unchanged install.sh,
runs the repository's live load test through nginx and exercises every lmctl
switch, the firewall and a reboot. The VM is deleted afterwards unless --keep.

Needs `brew install lima` and the backend test dependencies in .venv.
"""
import argparse
import asyncio
import base64
import hashlib
import json
import os
import socket
import ssl
import subprocess
import sys
import tempfile
import time
from pathlib import Path

import httpx
from websockets.asyncio.client import connect
from websockets.exceptions import ConnectionClosed, InvalidStatus

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT / 'scripts'))
import load_test_sync as load  # noqa: E402

DOMAIN = 'mitschrift.test'
BASE = f'https://{DOMAIN}'
PDF = ROOT / 'tmp/pdfs/livemitschrift-two-pages.pdf'
ZERO = '0' * 64
RESULTS: list[str] = []


class Vm:
    def __init__(self, name: str):
        self.name = name

    def run(self, script: str, *, data: bytes | None = None, check: bool = True) -> subprocess.CompletedProcess:
        """Run a bash script as root inside the VM."""
        result = subprocess.run(['limactl', 'shell', self.name, '--', 'sudo', 'bash', '-c', script],
                                input=data, capture_output=True)
        if check and result.returncode:
            raise AssertionError(f'VM command failed ({result.returncode}): {script}\n'
                                 f'{result.stdout.decode(errors="replace")[-2000:]}{result.stderr.decode(errors="replace")[-2000:]}')
        return result

    def text(self, script: str, **options) -> str:
        return self.run(script, **options).stdout.decode().strip()

    def lmctl(self, *args: str) -> None:
        quoted = ' '.join("'" + arg.replace("'", "'\\''") + "'" for arg in args)
        result = self.run(f'lmctl {quoted} 2>&1', check=False)
        output = result.stdout.decode(errors='replace')
        assert result.returncode == 0 and 'FAIL' not in output, f'lmctl {quoted}:\n{output}'


def check(description: str, expected, actual) -> None:
    assert actual == expected, f'{description}: expected {expected!r}, got {actual!r}'
    RESULTS.append(f'ok  {description}')
    print(f'  ok  {description}', flush=True)


def version() -> str:
    return json.loads((ROOT / 'package.json').read_text())['version']


def create(vm: Vm) -> None:
    listed = subprocess.run(['limactl', 'list', '--quiet'], capture_output=True, text=True).stdout.split()
    if vm.name in listed:
        raise SystemExit(f'Lima instance {vm.name!r} exists; delete it (limactl delete {vm.name}) or pass --name.')
    print(f'Creating Debian 13 VM {vm.name} ...', flush=True)
    subprocess.run(['limactl', 'create', '--tty=false', f'--name={vm.name}', '--vm-type=vz', '--network=vzNAT',
                    '--cpus=2', '--memory=3', '--disk=20', '--mount-none', 'template:debian-13'],
                   check=True, capture_output=True)
    subprocess.run(['limactl', 'start', vm.name], check=True, capture_output=True)


def addresses(vm: Vm) -> tuple[str, str]:
    """The VM's address on the shared network and the host's address as the VM sees it."""
    guest = vm.text("ip -4 -o addr show lima0 | awk '{print $4}' | cut -d/ -f1")
    probe = socket.socket(socket.AF_INET, socket.SOCK_DGRAM)
    probe.connect((guest, 443))
    host = probe.getsockname()[0]
    probe.close()
    return guest, host


def source_archive() -> bytes:
    """Tracked and unignored files of the working tree, so local changes are built too."""
    files = subprocess.run(['git', 'ls-files', '-z', '-co', '--exclude-standard'], cwd=ROOT, check=True,
                           capture_output=True).stdout
    return subprocess.run(['tar', '--null', '-T', '-', '-cf', '-'], cwd=ROOT, input=files, check=True,
                          capture_output=True, env={'COPYFILE_DISABLE': '1', 'PATH': '/usr/bin:/bin'}).stdout


def install(vm: Vm, image: str, build: bool, host: str) -> None:
    print('Installing Docker and the image ...', flush=True)
    vm.run('export DEBIAN_FRONTEND=noninteractive; apt-get update -q && '
           'apt-get install -y -q --no-install-recommends docker.io docker-cli >/dev/null')
    if build:
        vm.run('rm -rf /root/source && mkdir -p /root/source && tar -C /root/source -xf -', data=source_archive())
        vm.run(f'cd /root/source && docker build -q -t {image} .')
    else:
        vm.run(f'docker pull -q ghcr.io/andreaszsr/livemitschrift:{version()} && '
               f'docker tag ghcr.io/andreaszsr/livemitschrift:{version()} {image}')
    deploy = subprocess.run(['tar', '-C', str(ROOT / 'deploy'), '-cf', '-', 'vm'], check=True, capture_output=True,
                            env={'COPYFILE_DISABLE': '1', 'PATH': '/usr/bin:/bin'}).stdout
    vm.run('rm -rf /root/vm && tar -C /root -xf -', data=deploy)
    # As documented: install -D creates /etc/livemitschrift with default permissions.
    vm.run(f'''install -D -m 600 /root/vm/lm.conf.example /etc/livemitschrift/lm.conf && sed -i \
        -e 's|^DOMAIN=.*|DOMAIN="{DOMAIN}"|' -e 's|^IMAGE=.*|IMAGE="{image}"|' \
        -e 's|^PROXY_IPS=.*|PROXY_IPS="{host}"|' -e 's|^ADMIN_NETS=.*|ADMIN_NETS="192.168.5.0/24"|' \
        /etc/livemitschrift/lm.conf''')
    print('Running install.sh ...', flush=True)
    # Lima's SSH runs over vsock (SSH_CLIENT=UNKNOWN), which the firewall cannot cut.
    output = vm.text('cd /root/vm && env -u SSH_CLIENT ./install.sh 2>&1 | tail -12')
    assert 'FAIL' not in output and 'ok    service port rule (accept)' in output, output
    check('install.sh and lmctl self-checks', True, True)


class Client:
    """HTTP/WebSocket access through the VM's nginx, resolving the test domain to the VM."""

    def __init__(self, guest: str, directory: Path):
        self.guest, self.directory = guest, directory
        original = socket.getaddrinfo
        socket.getaddrinfo = lambda host, *rest, **kw: original(guest if host in (DOMAIN, DOMAIN.encode()) else host, *rest, **kw)
        self.context = ssl.create_default_context(cafile=str(directory / 'cert.pem'))

    def status(self, path: str, method: str = 'GET', host: str = DOMAIN, **options) -> int | str:
        request = ['curl', '-s', '-m', '6', '--path-as-is', '-o', '/dev/null', '-w', '%{http_code}', '-X', method,
                   '--resolve', f'{host}:443:{self.guest}']
        request += ['-k'] if host != DOMAIN else ['--cacert', str(self.directory / 'cert.pem')]
        for name, value in options.get('headers', {}).items():
            request += ['-H', f'{name}: {value}']
        return subprocess.run(request + [f'https://{host}{path}'], capture_output=True, text=True).stdout or '000'

    def body(self, path: str) -> str:
        with httpx.Client(verify=self.context, trust_env=False, timeout=10) as client:
            return client.get(BASE + path).text

    async def websocket(self, path: str) -> str:
        try:
            async with connect(BASE.replace('https', 'wss') + path, proxy=None, ssl=self.context, open_timeout=10):
                return '101'
        except InvalidStatus as error:
            return str(error.response.status_code)


def live_load(vm: Vm, client: Client, directory: Path, readers: int) -> None:
    print(f'Live load test: one writer and {readers} readers from one address ...', flush=True)
    database = directory / 'confirmed.sqlite3'

    async def fetch_database() -> None:
        data = await asyncio.to_thread(lambda: vm.run('docker exec livemitschrift-backend-1 python -m app.maintenance backup').stdout)
        database.write_bytes(data)

    report = asyncio.run(load.exercise(BASE, 0, 'mixed', readers, 10, database, PDF, ssl_context=client.context,
                                       prepare_verification=fetch_database, max_schedule_p95=250))
    check(f'live load: {readers} readers, reconnect during writing, no errors', [], report['errors'])
    print(f'      live p95 {report["live_delivery_ms"]["p95"]} ms, reconnect p95 {report["reconnect_ms"]["p95"]} ms')


def switches(vm: Vm, client: Client) -> None:
    print('lmctl feature switches ...', flush=True)
    asset = hashlib.sha256(PDF.read_bytes()).hexdigest()
    page = load.fixture()['notebook']['topics'][0]['pages'][0]['id']
    paths = {'start': '/', 'preview': f'/api/notebook/{load.IDENTITY}/page/{page}/preview',
             'pdf': f'/api/notebook/{load.IDENTITY}/pdf/{asset}/page/1',
             'export': f'/api/notebook/{load.IDENTITY}/page/{page}/export'}
    view = f'/ws/notebook/v2/view/{load.IDENTITY}'

    def reads() -> dict:
        return {name: client.status(path) for name, path in paths.items()}

    everything = {'start': '200', 'preview': '200', 'pdf': '200', 'export': '200'}
    check('baseline reads', everything, reads())
    for feature in ('pdf', 'export'):
        vm.lmctl('disable', feature, f'{feature} test')
        check(f'disable {feature}: only {feature} answers 503', {**everything, feature: '503'}, reads())
        check(f'disable {feature}: live view still connects', '101', asyncio.run(client.websocket(view)))
        vm.lmctl('enable', feature)
    vm.lmctl('disable', 'images', 'images test')  # lmctl itself verifies image delivery answers 503
    vm.lmctl('enable', 'images')
    check('disable/enable images (verified by lmctl)', True, True)

    async def cut_publisher() -> tuple[str, float]:
        writer = await connect(BASE.replace('https', 'wss') + '/ws/sync/v2/publish', proxy=None, ssl=client.context)
        await writer.send(load.encode({'type': 'authenticate', 'key': load.TEST_KEY}))
        assert 'authenticated' in await writer.recv()
        started = time.monotonic()
        await asyncio.to_thread(vm.lmctl, 'disable', 'publish', 'publish test')
        try:
            await asyncio.wait_for(writer.recv(), 15)
            return 'open', 0
        except (ConnectionClosed, TimeoutError) as error:
            return type(error).__name__, time.monotonic() - started

    outcome, seconds = asyncio.run(cut_publisher())
    check('disable publish: running publisher is disconnected', 'ConnectionClosedError', outcome)
    print(f'      after {seconds:.1f} s including lmctl')
    check('disable publish: new publisher refused', '503', asyncio.run(client.websocket('/ws/sync/v2/publish')))
    check('disable publish: readers unaffected', ('101', everything), (asyncio.run(client.websocket(view)), reads()))
    vm.lmctl('enable', 'publish')
    check('enable publish: publisher connects again', '101', asyncio.run(client.websocket('/ws/sync/v2/publish')))
    vm.lmctl('disable', 'read', 'read test')
    check('disable read: all reader paths 503', ({name: '503' for name in paths}, '503'), (reads(), asyncio.run(client.websocket(view))))
    vm.lmctl('enable', 'read')
    check('enable read: all reads back', everything, reads())


def maintenance(vm: Vm, client: Client) -> None:
    print('Maintenance and info pages ...', flush=True)
    vm.lmctl('maintenance', 'on', 'Wartung im Test')
    check('maintenance: 503 with info page and reason', ('503', True),
          (client.status(f'/notebook/{ZERO}'), 'Wartung im Test' in client.body('/')))
    vm.lmctl('maintenance', 'on-without-nginx', 'Ohne nginx im Test')
    check('maintenance without nginx: Python info page', ('503', True, 'inactive'),
          (client.status('/x', 'POST'), 'Ohne nginx im Test' in client.body('/'), vm.text('systemctl is-active nginx', check=False)))
    vm.lmctl('maintenance', 'off')
    check('maintenance off: service back', '200', client.status('/'))


def filtering(client: Client) -> None:
    print('Path, host and origin filtering ...', flush=True)
    expected = {'/admin': '404', '/docs': '404', '/openapi.json': '404', '/build/..%2f..%2fetc/passwd': '400',
                '//notebook/x': '400', '/notebook/../health': '400', '/health': '200'}
    check('allow list and path tricks', expected, {path: client.status(path) for path in expected})
    check('write method on a read route refused', '404', client.status(f'/notebook/{ZERO}', 'POST'))
    check('unknown host name dropped', '000', client.status('/', host='other.test'))
    check('foreign WebSocket origin refused', '403', client.status(f'/ws/notebook/v2/view/{ZERO}', headers={
        'Origin': 'https://evil.example', 'Connection': 'Upgrade', 'Upgrade': 'websocket',
        'Sec-WebSocket-Version': '13', 'Sec-WebSocket-Key': base64.b64encode(os.urandom(16)).decode()}))


def network(vm: Vm, client: Client, guest: str, host: str) -> None:
    print('Firewall, lockdown and client addresses ...', flush=True)
    egress = vm.text('docker exec livemitschrift-backend-1 python -c "import socket; socket.setdefaulttimeout(4)\n'
                     'try: socket.create_connection((\'1.1.1.1\', 443)); print(\'open\')\nexcept OSError: print(\'blocked\')"')
    check('container has no egress', 'blocked', egress)
    direct = subprocess.run(['curl', '-s', '-m', '4', '-o', '/dev/null', '-w', '%{http_code}', f'http://{guest}:8000/health'],
                            capture_output=True, text=True).stdout
    check('backend port not reachable from the proxy', '000', direct)
    client.status('/health', headers={'X-Forwarded-For': '203.0.113.77'})
    logged = vm.text('tail -1 /var/log/nginx/livemitschrift.access.log').split()
    check('client address from X-Forwarded-For, truncated, no URL in log', ('203.0.113.0', 'read'), (logged[1], logged[2]))
    vm.lmctl('lockdown', 'on')
    check('lockdown: service port closed', '000', client.status('/health'))
    vm.lmctl('lockdown', 'off')
    check('lockdown off: service back', '200', client.status('/health'))
    vm.run("sed -i 's|^PROXY_IPS=.*|PROXY_IPS=\"192.0.2.10\"|' /etc/livemitschrift/lm.conf && lmctl apply >/dev/null")
    check('address that is not the proxy is refused', '000', client.status('/health'))
    vm.run(f"sed -i 's|^PROXY_IPS=.*|PROXY_IPS=\"{host}\"|' /etc/livemitschrift/lm.conf && lmctl apply >/dev/null")
    check('proxy address admitted again', '200', client.status('/health'))


def reboot(vm: Vm, client: Client) -> None:
    print('Reboot with a feature switched off ...', flush=True)
    vm.lmctl('disable', 'export', 'Neustart-Test')
    subprocess.run(['limactl', 'stop', vm.name], check=True, capture_output=True)
    subprocess.run(['limactl', 'start', vm.name], check=True, capture_output=True)
    for _ in range(30):
        if client.status('/health') == '200':
            break
        time.sleep(2)
    status = vm.text('lmctl status', check=False)
    check('state survives a reboot', (True, True, '503'),
          ('export   DISABLED' in status, 'FAIL' not in status, client.status(f'/api/notebook/{ZERO}/page/a/export')))
    vm.lmctl('enable', 'export')


def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    parser.add_argument('--name', default='livemitschrift-vm-test', help='Lima instance name')
    parser.add_argument('--build', action='store_true', help='build the image from the working tree instead of pulling the release')
    parser.add_argument('--readers', type=int, default=70, help='readers in the live load test (one address)')
    parser.add_argument('--keep', action='store_true', help='keep the VM for inspection')
    args = parser.parse_args()
    if not PDF.exists():
        raise SystemExit(f'Missing {PDF.relative_to(ROOT)}; run: python scripts/create_pdf_test_slide.py')
    vm = Vm(args.name)
    image = f'livemitschrift:{version()}'
    create(vm)
    try:
        guest, host = addresses(vm)
        install(vm, image, args.build, host)
        with tempfile.TemporaryDirectory() as temporary:
            directory = Path(temporary)
            (directory / 'cert.pem').write_bytes(vm.run('cat /etc/livemitschrift/tls/cert.pem').stdout)
            load.TEST_KEY = vm.text('cat /opt/livemitschrift/secrets/publisher.key')
            client = Client(guest, directory)
            live_load(vm, client, directory, args.readers)
            switches(vm, client)
            maintenance(vm, client)
            filtering(client)
            network(vm, client, guest, host)
            reboot(vm, client)
        print(f'VM_DEPLOYMENT_PASS {len(RESULTS)} checks on Debian 13 '
              f'({vm.text("nginx -v 2>&1")}, Docker {vm.text("docker version --format {{.Server.Version}}")})')
    finally:
        if args.keep:
            print(f'VM kept: limactl shell {vm.name}; delete with: limactl delete --force {vm.name}')
        else:
            subprocess.run(['limactl', 'delete', '--force', vm.name], capture_output=True)


if __name__ == '__main__':
    main()

# LiveMitschrift on a VM behind an existing TLS proxy (Debian 13)

For servers inside an organisation, where a central proxy terminates public TLS:
`users -> proxy -> nginx on this VM (HTTPS) -> backend container`. It replaces the
Caddy service of `deploy/compose.yaml`; the container publishes no port and has no egress.
`lmctl` is the first-response tool for vulnerabilities in the components used.

## What the proxy must do

- Use its own hostname; the app cannot run below a path such as `/notes/`.
- Forward `Host` unchanged, *append* the client address to `X-Forwarded-For`, speak HTTPS
  to the VM, allow WebSocket upgrades (idle >= 60 s) and bodies up to 52 MB.
- Pass 503 bodies through (info page). Do not log URIs: notebook links are read capabilities.
- Paths for readers: `/`, `/notebook/`, `/manifest/`, `/icons/`, `/build/`, `/core/`, `/pdfjs/`, `/pdf/`,
  `/ui/`, `/api/notebook/`, `/ws/notebook/v2/view/`, `/datenschutz`, `/robots.txt`.
  For lecturers also `/api/sync/`, `/ws/sync/v2/publish` and `DELETE /api/notebook/`; restrict
  these to known networks if possible.

## Which command for which component?

| Vulnerability in ... | First response | Effect |
|---|---|---|
| pypdf, pdf.js, pdf-lib, OpenJPEG/JBIG2 | `lmctl disable pdf "..."` | ink, text, images stay visible; slides missing. For pdf-lib also `disable export` |
| image handling | `lmctl disable images` | images missing |
| publishing, stolen lecturer key | `lmctl disable publish` | read-only; Mac app keeps working offline. Then revoke the key (below) |
| WebSockets, read code | `lmctl disable live` / `read` | viewers show "Keine Verbindung" |
| FastAPI, Starlette, uvicorn, pydantic, Python, SQLite | `lmctl maintenance on "..."` | backend stopped, info page |
| nginx | `lmctl maintenance on-without-nginx "..."` | nginx masked, Python info page |
| OpenSSL, kernel network, unclear, active attack | `lmctl lockdown on` | port closed; proxy shows its own error |
| Docker/runc | `lmctl maintenance on` | no container runs |
| suspected compromise | `lmctl evidence`, then Proxmox: disconnect the VM's network card and take a snapshot **with RAM**. Do not trust the VM's own tools any more |

Every command verifies its result and ends with non-zero status on failure. State survives reboots.
`lmctl status` at any time. All commands log to the journal (`journalctl -t lmctl`).
Any switch disconnects running WebSockets for a moment; viewers reconnect by themselves.
Use `lmctl`, not `docker compose` or `systemctl`, to start/stop.

**Limits.** Switches act on paths, not on code: they stop new requests, not code already running in the
backend (`maintenance` does). Browsers may keep already loaded PDF pages cached (up to one year).
While in lockdown users see the proxy's error page.

## Installation
1. `docker build --build-arg LIVEMITSCHRIFT_SOURCE_REVISION=<tag> -t livemitschrift:0.4.0 .` (or build elsewhere and `docker save`/`docker load`).
2. `install -D -m 600 lm.conf.example /etc/livemitschrift/lm.conf`, edit it. `./install.sh` (refuses to lock out your SSH session).
3. Optional: own certificate in `/etc/livemitschrift/tls/`, `datenschutz.html` in `/opt/livemitschrift/config/`.
4. **Check once:** open the site from two client networks and look at `/var/log/nginx/livemitschrift.access.log`. If all lines show the proxy's network, `X-Forwarded-For` is missing and all users share one address: the limits per address (`CONN_PER_IP` sockets in nginx, 75 % of the 200 readers in the backend) then apply to everyone together.

Rollback: `lmctl maintenance on`, `systemctl disable --now livemitschrift-firewall; nft delete table inet livemitschrift`.

## Routine
- Debian packages (incl. nginx, Docker): unattended-upgrades. **The image is not covered**: rebuild monthly and on advisories; set `IMAGE` in `lm.conf`, run `lmctl apply`.
- Scan the image and the host packages for new CVEs regularly (e.g. weekly). The decoders
  inside pdf.js (OpenJPEG, JBIG2, qcms) carry no versions of their own, so also follow pdf.js advisories.
- Accounts: `cd /opt/livemitschrift; docker exec livemitschrift-backend-1 python -m app.users list | disable <user> | keys <user> | key-revoke <user> <id>`.
- Backup: `docker exec livemitschrift-backend-1 python -m app.maintenance backup > notes.sqlite3` (store off the VM; contains all notebooks).
- Drill once per semester: `disable pdf`, `maintenance on`, `maintenance off`.

## Tested

`scripts/test_vm_deployment.py` installs this setup on a disposable Debian 13 VM
(Lima on macOS) and checks it from the host; see
[testing](../../docs/testing.md#vm-deployment-behind-a-proxy-macos-lima).
Not covered: Proxmox, a real organisation proxy, the Mac app against the switches.

Manual tests when this setup was written: on a Debian 13.8 VM (kernel 6.12, Docker 26.1.5, nginx 1.26.3): direct access from non-proxy addresses,
container egress, path tricks, every switch (including cutting a running publisher), maintenance with and without
nginx, lockdown, persistence over reboots, an invalid nginx configuration, and the viewer in Chromium with PDF/live
switched off. IPv6: access, firewall, lockdown and the info page.

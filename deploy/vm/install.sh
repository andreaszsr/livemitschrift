#!/bin/bash
# Install the LiveMitschrift VM setup on Debian 13. Idempotent; never touches notes.
# Usage: ./install.sh   (after creating /etc/livemitschrift/lm.conf)
set -euo pipefail
cd "$(dirname "$0")"
[[ $EUID == 0 ]] || { echo "run as root"; exit 1; }
grep -q '^VERSION_ID="13"' /etc/os-release || { echo "Debian 13 expected"; exit 1; }
[[ -r /etc/livemitschrift/lm.conf ]] || { install -D -m 600 lm.conf.example /etc/livemitschrift/lm.conf; echo "Edit /etc/livemitschrift/lm.conf, then run again."; exit 1; }
# shellcheck source=/dev/null
source /etc/livemitschrift/lm.conf

# The firewall only lets ADMIN_NETS reach SSH: refuse to lock out this session.
if [[ -n ${SSH_CLIENT:-} ]]; then
    python3 - "${SSH_CLIENT%% *}" $ADMIN_NETS <<'P' || { echo "Your address ${SSH_CLIENT%% *} is not in ADMIN_NETS; aborting."; exit 1; }
import ipaddress, sys
client = ipaddress.ip_address(sys.argv[1])
client = getattr(client, 'ipv4_mapped', None) or client
sys.exit(not any(client in ipaddress.ip_network(net, strict=False) for net in sys.argv[2:]))
P
fi
export DEBIAN_FRONTEND=noninteractive
apt-get update -q
apt-get install -y -q --no-install-recommends nginx-light nftables docker.io docker-cli docker-compose curl python3 conntrack openssl unattended-upgrades
printf 'APT::Periodic::Update-Package-Lists "1";\nAPT::Periodic::Unattended-Upgrade "1";\n' > /etc/apt/apt.conf.d/20auto-upgrades
docker image inspect "$IMAGE" >/dev/null 2>&1 || { echo "Image $IMAGE not present: docker load / docker build it first."; exit 1; }

# nginx (www-data) reads the info page below /etc/livemitschrift; lm.conf itself stays 0600.
install -d -m 755 /etc/livemitschrift /usr/local/lib/livemitschrift /etc/livemitschrift/generated
install -d -m 700 /etc/livemitschrift/tls /opt/livemitschrift /opt/livemitschrift/secrets /var/lib/livemitschrift
install -d -m 755 /opt/livemitschrift/config
install -m 755 lmctl /usr/local/sbin/lmctl
install -m 644 files/nginx-site.conf.in files/info.html.in files/infopage.py /usr/local/lib/livemitschrift/
install -m 644 files/compose.yaml /opt/livemitschrift/compose.yaml
install -m 644 files/livemitschrift-infopage.service files/livemitschrift-firewall.service /etc/systemd/system/
install -m 644 files/nginx-main.conf /etc/nginx/modules-enabled/90-livemitschrift.conf
install -D -m 644 files/nginx-dropin.conf /etc/systemd/system/nginx.service.d/livemitschrift.conf
rm -f /etc/nginx/sites-enabled/default

# Self-signed certificate for the proxy -> VM hop; replace cert.pem/key.pem if you have an internal CA.
if [[ ! -s /etc/livemitschrift/tls/key.pem ]]; then
    ( umask 077; openssl req -x509 -newkey ec -pkeyopt ec_paramgen_curve:P-256 -nodes -days 825 -subj "/CN=$DOMAIN" \
        -addext "subjectAltName=DNS:$DOMAIN" -keyout /etc/livemitschrift/tls/key.pem -out /etc/livemitschrift/tls/cert.pem 2>/dev/null )
fi
if [[ ! -s /opt/livemitschrift/secrets/publisher.key ]]; then
    ( umask 077; openssl rand -hex 32 > /opt/livemitschrift/secrets/publisher.key )
    chmod 444 /opt/livemitschrift/secrets/publisher.key   # container uid 10001 reads it; directory is 0700
fi
systemctl daemon-reload
systemctl enable livemitschrift-firewall.service >/dev/null
systemctl restart livemitschrift-firewall.service
/usr/local/sbin/lmctl apply

#!/usr/bin/env bash
set -euo pipefail

if [[ "${EUID}" -ne 0 ]]; then
    echo "Please run as root (e.g. sudo ./helper/uninstall.sh)" >&2
    exit 1
fi

systemctl disable --now smp-netmon.socket 2>/dev/null || true
systemctl stop smp-netmon.service 2>/dev/null || true

rm -f /etc/systemd/system/smp-netmon.socket
rm -f /etc/systemd/system/smp-netmon.service
rm -f /usr/local/libexec/smp-netmon-helper
rm -f /usr/local/libexec/smp-netmon.bt

systemctl daemon-reload
echo "Removed smp-netmon helper."

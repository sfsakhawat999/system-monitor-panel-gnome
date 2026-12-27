#!/usr/bin/env bash
set -euo pipefail

if [[ "${EUID}" -ne 0 ]]; then
    echo "Please run as root (e.g. sudo ./helper/install.sh)" >&2
    exit 1
fi

if ! command -v bpftrace >/dev/null 2>&1; then
    echo "Error: bpftrace is not installed. Install it first (e.g. apt install bpftrace)." >&2
    exit 1
fi

if [[ ! -r /sys/kernel/btf/vmlinux ]]; then
    echo "Error: /sys/kernel/btf/vmlinux is missing; BTF fentry/fexit probes are unavailable." >&2
    exit 1
fi

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
TARGET_GROUP="${1:-}"
if [[ -z "${TARGET_GROUP}" ]]; then
    if [[ -n "${SUDO_USER:-}" ]]; then
        TARGET_GROUP="$(id -gn "${SUDO_USER}")"
    else
        echo "Usage: sudo ./helper/install.sh <group>" >&2
        exit 1
    fi
fi

if ! getent group "${TARGET_GROUP}" >/dev/null; then
    echo "Error: group '${TARGET_GROUP}' does not exist." >&2
    exit 1
fi

install -d -m 0755 /usr/local/libexec
install -m 0755 -o root -g root "${SCRIPT_DIR}/smp-netmon-helper" /usr/local/libexec/smp-netmon-helper
install -m 0644 -o root -g root "${SCRIPT_DIR}/smp-netmon.bt" /usr/local/libexec/smp-netmon.bt

install -m 0644 -o root -g root "${SCRIPT_DIR}/smp-netmon.service" /etc/systemd/system/smp-netmon.service
sed "s/@GROUP@/${TARGET_GROUP}/g" "${SCRIPT_DIR}/smp-netmon.socket" > /etc/systemd/system/smp-netmon.socket
chmod 0644 /etc/systemd/system/smp-netmon.socket

systemctl daemon-reload
systemctl enable --now smp-netmon.socket
systemctl try-restart smp-netmon.service || true

echo "Installed smp-netmon helper (socket group: ${TARGET_GROUP})."
echo "Socket: /run/smp-netmon/netmon.sock"

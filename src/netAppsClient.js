/* ============================================
   System Monitor — netAppsClient.js
   Async Unix socket client for smp-netmon-helper
   ============================================

   SPDX-License-Identifier: GPL-2.0-or-later
*/

import GLib from 'gi://GLib';
import Gio from 'gi://Gio';

export const NETMON_SOCKET_PATH = '/run/smp-netmon/netmon.sock';

const MAX_RECONNECTS = 1;
const RECONNECT_DELAY_SECONDS = 3;

/**
 * Streams newline-delimited JSON snapshots from smp-netmon-helper while the
 * dropdown menu is open. Closing the stream lets the helper tear down bpftrace
 * after its idle grace period so CPU overhead returns to zero.
 */
export class NetAppsClient {
    /**
     * @param {(payload: object) => void} onUpdate called for each status/data update
     */
    constructor(onUpdate) {
        this._onUpdate = onUpdate;
        this._socketClient = new Gio.SocketClient();
        this._active = false;
        this._cancellable = null;
        this._conn = null;
        this._input = null;
        this._reconnectId = 0;
        this._reconnectCount = 0;
    }

    get isActive() {
        return this._active;
    }

    get isConnected() {
        return this._conn !== null;
    }

    start() {
        if (this._active)
            return;

        this._active = true;
        this._reconnectCount = 0;
        this._connect();
    }

    /**
     * Retry immediately if the client is currently disconnected (e.g. after a
     * manual refresh or after installing the helper).
     */
    retry() {
        if (!this._active) {
            this.start();
            return;
        }
        if (!this._conn && !this._cancellable && !this._reconnectId) {
            this._reconnectCount = 0;
            this._connect();
        }
    }

    stop() {
        this._active = false;
        this._clearReconnect();
        this._teardownConnection();
    }

    destroy() {
        this.stop();
        this._socketClient = null;
        this._onUpdate = null;
    }

    _clearReconnect() {
        if (this._reconnectId) {
            GLib.source_remove(this._reconnectId);
            this._reconnectId = 0;
        }
    }

    _teardownConnection() {
        if (this._cancellable) {
            this._cancellable.cancel();
            this._cancellable = null;
        }

        const input = this._input;
        this._input = null;
        if (input) {
            try {
                input.close(null);
            } catch (_e) {
                // Already closed or cancelled.
            }
        }

        const conn = this._conn;
        this._conn = null;
        if (conn) {
            try {
                conn.close(null);
            } catch (_e) {
                // Already closed.
            }
        }
    }

    _emit(payload) {
        if (this._onUpdate)
            this._onUpdate(payload);
    }

    _connect() {
        if (!this._active || this._conn || this._cancellable)
            return;

        if (!GLib.file_test(NETMON_SOCKET_PATH, GLib.FileTest.EXISTS)) {
            this._emit({
                status: 'unavailable',
                error: 'Helper not installed — run sudo ./helper/install.sh',
                apps: [],
            });
            return;
        }

        const cancellable = new Gio.Cancellable();
        this._cancellable = cancellable;
        this._emit({status: 'starting', apps: []});

        let addr;
        try {
            addr = Gio.UnixSocketAddress.new(NETMON_SOCKET_PATH);
        } catch (e) {
            this._cancellable = null;
            this._emit({status: 'error', error: e.message, apps: []});
            return;
        }

        this._socketClient.connect_async(addr, cancellable, (client, res) => {
            if (cancellable.is_cancelled() || !this._active) {
                try {
                    const lateConn = client.connect_finish(res);
                    lateConn?.close(null);
                } catch (_e) {
                    // Cancelled as expected.
                }
                return;
            }

            let conn;
            try {
                conn = client.connect_finish(res);
            } catch (e) {
                this._cancellable = null;
                if (e.matches(Gio.IOErrorEnum, Gio.IOErrorEnum.PERMISSION_DENIED)) {
                    this._emit({
                        status: 'error',
                        error: 'Permission denied on netmon socket',
                        apps: [],
                    });
                } else if (e.matches(Gio.IOErrorEnum, Gio.IOErrorEnum.NOT_FOUND)) {
                    this._emit({
                        status: 'unavailable',
                        error: 'Helper not installed — run sudo ./helper/install.sh',
                        apps: [],
                    });
                } else {
                    this._emit({
                        status: 'error',
                        error: `Cannot connect: ${e.message}`,
                        apps: [],
                    });
                }
                return;
            }

            this._conn = conn;
            this._input = new Gio.DataInputStream({
                base_stream: conn.get_input_stream(),
            });
            this._readNextLine(cancellable, this._input);
        });
    }

    _readNextLine(cancellable, input) {
        input.read_line_async(GLib.PRIORITY_DEFAULT, cancellable, (stream, res) => {
            if (cancellable.is_cancelled() || !this._active || stream !== this._input)
                return;

            let line;
            try {
                [line] = stream.read_line_finish_utf8(res);
            } catch (e) {
                if (!cancellable.is_cancelled())
                    this._handleDisconnect(`Stream error: ${e.message}`);
                return;
            }

            if (line === null) {
                this._handleDisconnect('Helper disconnected');
                return;
            }

            if (line.trim()) {
                try {
                    const payload = JSON.parse(line);
                    if (payload && typeof payload === 'object') {
                        if (payload.status === 'ok')
                            this._reconnectCount = 0;
                        this._emit(payload);
                    }
                } catch (_e) {
                    // Ignore malformed lines rather than breaking the stream.
                }
            }

            this._readNextLine(cancellable, input);
        });
    }

    _handleDisconnect(message) {
        this._teardownConnection();
        if (!this._active)
            return;

        if (this._reconnectCount < MAX_RECONNECTS) {
            this._reconnectCount += 1;
            this._emit({status: 'starting', apps: []});
            this._reconnectId = GLib.timeout_add_seconds(
                GLib.PRIORITY_DEFAULT,
                RECONNECT_DELAY_SECONDS,
                () => {
                    this._reconnectId = 0;
                    if (this._active)
                        this._connect();
                    return GLib.SOURCE_REMOVE;
                }
            );
            return;
        }

        this._emit({status: 'error', error: message, apps: []});
    }
}

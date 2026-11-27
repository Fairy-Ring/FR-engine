import type { FastifyInstance } from 'fastify';

import World from '#/engine/World.js';
import { printInfo } from '#/util/Logger.js';

export const SHUTDOWN_DEFAULT_SECONDS = 60;
export const SHUTDOWN_MAX_SECONDS = 3600;

const LOOPBACK_ADDRESSES = new Set(['127.0.0.1', '::1', '::ffff:127.0.0.1']);

export function isLoopbackAddress(address: string | undefined): boolean {
    return address !== undefined && LOOPBACK_ADDRESSES.has(address);
}

/**
 * Seconds from `?seconds=N`, else a JSON body `{ "seconds": N }`, else the 60 s default.
 * Values above 3600 are clamped to 3600; negative, non-numeric or non-finite values return null,
 * so a mistyped request never shuts the world down at once.
 */
export function parseShutdownSeconds(query: unknown, body: unknown): number | null {
    let raw: unknown = undefined;
    if (query && typeof query === 'object' && 'seconds' in query) {
        raw = query.seconds;
    } else if (body && typeof body === 'object' && 'seconds' in body) {
        raw = body.seconds;
    }

    if (raw === undefined) {
        return SHUTDOWN_DEFAULT_SECONDS;
    }

    let seconds: number;
    if (typeof raw === 'number') {
        seconds = raw;
    } else if (typeof raw === 'string' && /^\s*\d+(\.\d+)?\s*$/.test(raw)) {
        seconds = Number(raw);
    } else {
        return null;
    }

    if (!Number.isFinite(seconds) || seconds < 0) {
        return null;
    }

    return Math.min(SHUTDOWN_MAX_SECONDS, seconds);
}

/** World ticks (600 ms) covering `seconds`, rounded up. */
export function shutdownTicks(seconds: number): number {
    return Math.ceil((seconds * 1000) / 600);
}

export type ShutdownStatus = {
    pending: boolean;
    ticksRemaining: number;
    online: number;
};

function defaultStatus(): ShutdownStatus {
    return {
        pending: World.isPendingShutdown,
        ticksRemaining: World.isPendingShutdown ? World.shutdownTicksRemaining : -1,
        online: World.getTotalPlayers()
    };
}

/**
 * GET /shutdown inspects shutdown state; POST /shutdown starts the in-game reboot timer.
 * Loopback peers only, even when the management server is bound to a wider address.
 */
export function registerShutdownRoute(app: FastifyInstance, rebootTimer: (ticks: number) => void = ticks => World.rebootTimer(ticks), getStatus: () => ShutdownStatus = defaultStatus): void {
    app.get('/shutdown', async (req, reply) => {
        if (!isLoopbackAddress(req.socket.remoteAddress)) {
            reply.status(403);
            return { ok: false, error: 'shutdown is only accepted from loopback' };
        }

        return getStatus();
    });

    app.post('/shutdown', async (req, reply) => {
        if (!isLoopbackAddress(req.socket.remoteAddress)) {
            reply.status(403);
            return { ok: false, error: 'shutdown is only accepted from loopback' };
        }

        const seconds = parseShutdownSeconds(req.query, req.body);
        if (seconds === null) {
            reply.status(400);
            return { ok: false, error: `seconds must be a number from 0 to ${SHUTDOWN_MAX_SECONDS}` };
        }

        const ticks = shutdownTicks(seconds);
        const online = getStatus().online;
        printInfo(`Graceful shutdown requested via management API (${seconds}s / ${ticks} ticks, ${online} online)`);
        rebootTimer(ticks);
        return { ok: true, seconds, ticks, online };
    });
}

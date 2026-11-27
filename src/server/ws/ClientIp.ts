import { isIP } from 'node:net';

const LOOPBACK_ADDRESSES: ReadonlySet<string> = new Set(['127.0.0.1', '::1', '::ffff:127.0.0.1']);

export function isLoopbackAddress(address: string | undefined): boolean {
    return address !== undefined && LOOPBACK_ADDRESSES.has(address);
}

/**
 * Resolve the client IP for a web connection.
 *
 * `cf-connecting-ip` is trusted only when `trustCfIp` is set and the socket peer is
 * loopback (the local reverse proxy fed by the Cloudflare tunnel). A missing, malformed
 * or repeated header falls back to the socket address.
 */
export function resolveClientIp(socketRemoteAddress: string | undefined, headers: Record<string, string | string[] | undefined>, trustCfIp: boolean): string {
    const fallback = socketRemoteAddress ?? 'unknown';

    if (!trustCfIp || !isLoopbackAddress(socketRemoteAddress)) {
        return fallback;
    }

    const header = headers['cf-connecting-ip'];
    if (typeof header !== 'string') {
        return fallback;
    }

    const candidate = header.trim();
    // net.isIP accepts IPv6 zone IDs (fe80::1%lo0); a zone is never a client identity
    if (candidate.includes('%') || isIP(candidate) === 0) {
        return fallback;
    }

    return candidate;
}

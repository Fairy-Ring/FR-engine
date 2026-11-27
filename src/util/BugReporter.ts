import fs from 'node:fs';
import path from 'node:path';

import { CoordGrid } from '#/engine/CoordGrid.js';
import type Player from '#/engine/entity/Player.js';
import World from '#/engine/World.js';
import Environment from '#/util/Environment.js';

export type BugReportResult =
    | { status: 'empty' }
    | { status: 'rate_limited'; retryAfterSeconds: number }
    | { status: 'ok' }
    | { status: 'error' };

export interface BugReporterOptions {
    now?: () => number;
    reportPath?: string;
    cooldownMs?: number;
}

const lastBugReportByAccount = new Map<bigint, number>();

export function resetBugReportCooldowns(): void {
    lastBugReportByAccount.clear();
}

function sanitizeMessage(rawMessage: string): string {
    const characters: string[] = [];
    for (const character of rawMessage) {
        const code = character.charCodeAt(0);
        characters.push(code <= 0x1f || code === 0x7f ? ' ' : character);
    }
    return characters.join('').replace(/\s+/g, ' ').trim().slice(0, 80).trim();
}

export default class BugReporter {
    private readonly now: () => number;
    private readonly reportPath: string;
    private readonly cooldownMs: number;

    constructor({
        now = Date.now,
        reportPath = Environment.NODE_BUG_REPORT_PATH,
        cooldownMs = Environment.NODE_BUG_REPORT_COOLDOWN_MS
    }: BugReporterOptions = {}) {
        this.now = now;
        this.reportPath = reportPath;
        this.cooldownMs = cooldownMs;
    }

    report(player: Player, rawMessage: string): BugReportResult {
        const message = sanitizeMessage(rawMessage);
        if (!message) {
            return { status: 'empty' };
        }

        const timestamp = this.now();
        const lastReport = lastBugReportByAccount.get(player.username37);
        if (this.cooldownMs > 0 && lastReport !== undefined && timestamp - lastReport < this.cooldownMs) {
            return {
                status: 'rate_limited',
                retryAfterSeconds: Math.max(1, Math.ceil((this.cooldownMs - (timestamp - lastReport)) / 1000))
            };
        }

        try {
            const record = {
                timestamp,
                world: Environment.NODE_ID,
                tick: World.currentTick,
                username: player.username,
                coord: CoordGrid.formatString(player.level, player.x, player.z, ','),
                level: player.level,
                x: player.x,
                z: player.z,
                modalMain: player.modalMain,
                modalChat: player.modalChat,
                message
            };
            fs.mkdirSync(path.dirname(this.reportPath), { recursive: true });
            fs.appendFileSync(this.reportPath, `${JSON.stringify(record)}\n`, 'utf8');
        } catch {
            return { status: 'error' };
        }

        lastBugReportByAccount.set(player.username37, timestamp);
        return { status: 'ok' };
    }
}

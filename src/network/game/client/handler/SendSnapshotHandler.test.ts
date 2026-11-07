import assert from 'node:assert/strict';
import test from 'node:test';

import World from '#/engine/World.js';
import Player from '#/engine/entity/Player.js';
import SendSnapshotHandler from '#/network/game/client/handler/SendSnapshotHandler.js';
import SendSnapshot, { ReportAbuseReason } from '#/network/game/client/model/SendSnapshot.js';

function reporter() {
    const messages: string[] = [];
    const player = {
        username: 'joutreporter',
        reportAbuseProtect: false,
        staffModLevel: 0,
        messageGame: (message: string) => messages.push(message)
    } as unknown as Player;
    return { player, messages };
}

function withReportSink(check: (reports: { offender: string; reason: number }[], bans: string[]) => void) {
    const report = World.notifyPlayerReport;
    const ban = World.notifyPlayerBan;
    const reports: { offender: string; reason: number }[] = [];
    const bans: string[] = [];
    World.notifyPlayerReport = (_player, offender, reason) => {
        reports.push({ offender, reason });
    };
    World.notifyPlayerBan = (_source, username) => {
        bans.push(username);
    };
    try {
        check(reports, bans);
    } finally {
        World.notifyPlayerReport = report;
        World.notifyPlayerBan = ban;
    }
}

test('all thirteen Java report-abuse reasons are admitted without banning the reporter', () => {
    withReportSink((reports, bans) => {
        const handler = new SendSnapshotHandler();
        // Java Client.java:12045-12053 maps clientcodes 601..613 to reasons 0..12.
        for (let reason = 0; reason <= 12; reason++) {
            const { player, messages } = reporter();
            assert.equal(handler.handle(new SendSnapshot(1n, reason as ReportAbuseReason, false), player), true, `Java rule ${reason + 1}`);
            assert.equal(player.reportAbuseProtect, true);
            assert.equal(messages.length, 1);
        }
        assert.deepEqual(
            reports,
            Array.from({ length: 13 }, (_, reason) => ({ offender: 'a', reason }))
        );
        assert.deepEqual(bans, []);
    });
});

test('report-abuse still rejects out-of-range reasons and duplicate reports', () => {
    withReportSink((reports, bans) => {
        const handler = new SendSnapshotHandler();
        for (const reason of [-1, 13, 255]) {
            const { player, messages } = reporter();
            assert.equal(handler.handle(new SendSnapshot(1n, reason as ReportAbuseReason, false), player), false);
            assert.equal(messages.length, 0);
        }
        const { player } = reporter();
        player.reportAbuseProtect = true;
        assert.equal(handler.handle(new SendSnapshot(1n, 0, false), player), false);
        assert.deepEqual(reports, []);
        assert.equal(bans.length, 3);
    });
});

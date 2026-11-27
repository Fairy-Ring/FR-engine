import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';

import '#/engine/World.js';

import Player from '#/engine/entity/Player.js';
import World from '#/engine/World.js';
import ClientCheat from '#/network/game/client/model/ClientCheat.js';
import ClientCheatHandler from '#/network/game/client/handler/ClientCheatHandler.js';
import BugReporter, { BugReportResult, resetBugReportCooldowns } from '#/util/BugReporter.js';
import Environment from '#/util/Environment.js';

interface BugReportRecord {
    timestamp: number;
    world: number;
    tick: number;
    username: string;
    coord: string;
    level: number;
    x: number;
    z: number;
    modalMain: number;
    modalChat: number;
    message: string;
}

function withTemporaryDirectory(run: (directory: string) => void): void {
    const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'engine-bug-reports-'));
    const previousProduction = Environment.NODE_PRODUCTION;
    const previousTick = World.currentTick;

    try {
        resetBugReportCooldowns();
        Environment.NODE_PRODUCTION = true;
        World.currentTick = 4321;
        run(directory);
    } finally {
        Environment.NODE_PRODUCTION = previousProduction;
        World.currentTick = previousTick;
        resetBugReportCooldowns();
        fs.rmSync(directory, { recursive: true, force: true });
    }
}

function makePlayer(username: string, username37: bigint): { player: Player; messages: string[] } {
    const player = new Player(username, username37, username37);
    player.staffModLevel = 0;
    player.level = 2;
    player.x = 3200;
    player.z = 3211;
    player.modalMain = 123;
    player.modalChat = 456;

    const messages: string[] = [];
    player.messageGame = message => messages.push(message);
    return { player, messages };
}

function makeHandler(reportPath: string, now: () => number, cooldownMs = 60_000): ClientCheatHandler {
    return new ClientCheatHandler(new BugReporter({ now, reportPath, cooldownMs }));
}

function readRecords(reportPath: string): BugReportRecord[] {
    if (!fs.existsSync(reportPath)) {
        return [];
    }

    return fs.readFileSync(reportPath, 'utf8')
        .split('\n')
        .filter(line => line.length > 0)
        .map(line => JSON.parse(line) as BugReportRecord);
}

test('ordinary production players can submit a case-preserving bug report', () => withTemporaryDirectory(directory => {
    const now = 1_700_000_000_000;
    const reportPath = path.join(directory, 'data', 'bug-reports.jsonl');
    const handler = makeHandler(reportPath, () => now);
    const { player, messages } = makePlayer('BugReporterTest', 7001n);

    assert.equal(handler.handle(new ClientCheat('bug Stuck behind Lumbridge door'), player), true);
    assert.deepEqual(readRecords(reportPath), [{
        timestamp: now,
        world: Environment.NODE_ID,
        tick: 4321,
        username: 'BugReporterTest',
        coord: '2,50,50,0,11',
        level: 2,
        x: 3200,
        z: 3211,
        modalMain: 123,
        modalChat: 456,
        message: 'Stuck behind Lumbridge door'
    }]);
    assert.deepEqual(messages, ['Thank you, your bug report has been recorded.']);
}));

test('immediate repeat reports are rate-limited without another JSONL record', () => withTemporaryDirectory(directory => {
    const reportPath = path.join(directory, 'bug-reports.jsonl');
    const handler = makeHandler(reportPath, () => 1_000_000);
    const { player, messages } = makePlayer('BugReporterTest', 7001n);

    assert.equal(handler.handle(new ClientCheat('bug First report'), player), true);
    assert.equal(handler.handle(new ClientCheat('bug Second report'), player), true);
    assert.deepEqual(messages, [
        'Thank you, your bug report has been recorded.',
        'Please wait 60s before submitting another bug report.'
    ]);
    assert.equal(readRecords(reportPath).length, 1);
}));

test('a second account is not affected by the first account cooldown', () => withTemporaryDirectory(directory => {
    const reportPath = path.join(directory, 'bug-reports.jsonl');
    const handler = makeHandler(reportPath, () => 1_000_000);
    const first = makePlayer('FirstReporter', 7001n);
    const second = makePlayer('SecondReporter', 7002n);

    assert.equal(handler.handle(new ClientCheat('bug First report'), first.player), true);
    assert.equal(handler.handle(new ClientCheat('bug Second report'), second.player), true);
    assert.deepEqual(second.messages, ['Thank you, your bug report has been recorded.']);
    assert.equal(readRecords(reportPath).length, 2);
}));

test('the same account can report again after the cooldown elapses', () => withTemporaryDirectory(directory => {
    const reportPath = path.join(directory, 'bug-reports.jsonl');
    let now = 1_000_000;
    const handler = makeHandler(reportPath, () => now);
    const { player, messages } = makePlayer('BugReporterTest', 7001n);

    assert.equal(handler.handle(new ClientCheat('bug First report'), player), true);
    now += 60_000;
    assert.equal(handler.handle(new ClientCheat('bug Second report'), player), true);
    assert.deepEqual(messages, [
        'Thank you, your bug report has been recorded.',
        'Thank you, your bug report has been recorded.'
    ]);
    assert.equal(readRecords(reportPath).length, 2);
}));

test('empty and whitespace-only bug messages show usage without creating a file', () => withTemporaryDirectory(directory => {
    const reportPath = path.join(directory, 'data', 'bug-reports.jsonl');
    const handler = makeHandler(reportPath, () => 1_000_000);
    const { player, messages } = makePlayer('BugReporterTest', 7001n);

    assert.equal(handler.handle(new ClientCheat('bug'), player), true);
    assert.equal(handler.handle(new ClientCheat('bug   '), player), true);
    assert.deepEqual(messages, ['Usage: ::bug <description>', 'Usage: ::bug <description>']);
    assert.equal(fs.existsSync(reportPath), false);
}));

test('control characters and embedded newlines produce one valid JSONL record', () => withTemporaryDirectory(directory => {
    const reportPath = path.join(directory, 'bug-reports.jsonl');
    const handler = makeHandler(reportPath, () => 1_000_000);
    const { player } = makePlayer('BugReporterTest', 7001n);

    assert.equal(handler.handle(new ClientCheat('bug First line\nSecond\rThird\tvalue\x00\x7f'), player), true);
    const lines = fs.readFileSync(reportPath, 'utf8').split('\n').filter(line => line.length > 0);
    assert.equal(lines.length, 1);
    assert.deepEqual(JSON.parse(lines[0]!), {
        timestamp: 1_000_000,
        world: Environment.NODE_ID,
        tick: 4321,
        username: 'BugReporterTest',
        coord: '2,50,50,0,11',
        level: 2,
        x: 3200,
        z: 3211,
        modalMain: 123,
        modalChat: 456,
        message: 'First line Second Third value'
    });
}));

test('bug messages are capped at 80 characters', () => withTemporaryDirectory(directory => {
    const reportPath = path.join(directory, 'bug-reports.jsonl');
    const handler = makeHandler(reportPath, () => 1_000_000, 0);
    const { player } = makePlayer('BugReporterTest', 7001n);

    assert.equal(handler.handle(new ClientCheat(`bug ${'x'.repeat(100)}`), player), true);
    assert.equal(readRecords(reportPath)[0]?.message, 'x'.repeat(80));
}));

test('a failed write does not throw or consume the account cooldown', () => withTemporaryDirectory(directory => {
    const blocker = path.join(directory, 'not-a-directory');
    fs.writeFileSync(blocker, 'file prevents directory creation', 'utf8');
    const reportPath = path.join(blocker, 'bug-reports.jsonl');
    const handler = makeHandler(reportPath, () => 1_000_000);
    const { player, messages } = makePlayer('BugReporterTest', 7001n);

    let result: BugReportResult | undefined;
    assert.doesNotThrow(() => {
        assert.equal(handler.handle(new ClientCheat('bug Retry after disk error'), player), true);
    });
    result = new BugReporter({ now: () => 1_000_000, reportPath, cooldownMs: 60_000 }).report(player, 'error classification');
    assert.deepEqual(result, { status: 'error' });
    assert.equal(messages[0], 'Unable to save your bug report right now.');

    fs.rmSync(blocker);
    fs.mkdirSync(blocker);
    assert.equal(handler.handle(new ClientCheat('bug Retry after disk error'), player), true);
    assert.equal(messages[1], 'Thank you, your bug report has been recorded.');
    assert.equal(readRecords(reportPath).length, 1);
}));

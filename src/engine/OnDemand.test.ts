import assert from 'node:assert/strict';
import { EventEmitter, once } from 'node:events';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { after, afterEach, before, mock, test } from 'node:test';
import type { Worker } from 'node:worker_threads';

import type OnDemand from '#/engine/OnDemand.js';
import FileStream from '#/io/FileStream.js';
import ClientSocket from '#/server/ClientSocket.js';

const heartbeat = [0, 0, 0, 10];
const originalCwd = process.cwd();
const root = fs.mkdtempSync(path.join(os.tmpdir(), 'ondemand-test-'));
const payloads = new Map<string, Uint8Array>();
const clients: TestClient[] = [];
let onDemand: typeof OnDemand;
let internals: {
    worker: Worker | null;
    clients: Map<string, ClientSocket>;
    queue(client: ClientSocket, archive: number, file: number, priority: number): void;
};

class TestClient extends ClientSocket {
    packets: Uint8Array[] = [];
    events = new EventEmitter();
    closeCount = 0;

    constructor() {
        super();
        this.state = 2;
        clients.push(this);
    }

    send(src: Uint8Array): void {
        this.packets.push(src.slice());
        this.events.emit('packet');
    }

    close(): void {
        this.state = -1;
        this.closeCount++;
    }

    terminate(): void {
        this.close();
    }

    receive(bytes: number[]): void {
        this.buffer(Buffer.from(bytes));
        onDemand.onClientData(this);
    }
}

before(async () => {
    // Keep the real worker's fixed data/pack path separate from the built cache.
    // Workers inherit --import tsx, which must also resolve from the fixture directory.
    fs.symlinkSync(path.join(originalCwd, 'node_modules'), path.join(root, 'node_modules'), 'dir');
    process.chdir(root);
    const cache = new FileStream('data/pack', true);
    try {
        for (let archive = 0; archive <= 3; archive++) {
            for (let file = 1; file <= 3; file++) {
                const data = Uint8Array.from({ length: 1200 }, (_, i) => (archive + file + i) & 0xff);
                assert.equal(cache.write(archive + 1, file, data, 1), true);
                payloads.set(`${archive}:${file}`, cache.read(archive + 1, file)!.slice());
            }
        }
    } finally {
        cache.close();
    }
    // The singleton opens data/pack on import, so load it only after changing the fixture directory.
    onDemand = (await import('#/engine/OnDemand.js')).default;
    internals = onDemand as unknown as typeof internals;
});

afterEach(() => {
    mock.restoreAll();
    for (const client of clients.splice(0)) {
        client.state = -1;
        onDemand.onClientClosed(client);
    }
});

after(async () => {
    if (internals?.worker) {
        internals.worker.removeAllListeners('exit');
        await internals.worker.terminate();
    }
    onDemand?.cache.close();
    process.chdir(originalCwd);
    fs.rmSync(root, { recursive: true, force: true });
});

function request(archive: number, file: number, priority: number): number[] {
    return [archive, file >> 8, file & 0xff, priority];
}

async function assertDelivered(client: TestClient, files: [number, number][], signal: AbortSignal): Promise<void> {
    const expected: number[][] = [];
    for (const [archive, file] of files) {
        const data = payloads.get(`${archive}:${file}`)!;
        for (let offset = 0; offset < data.length; offset += 500) {
            expected.push([archive, file >> 8, file & 0xff, data.length >> 8, data.length & 0xff, offset / 500, ...data.subarray(offset, offset + 500)]);
        }
    }
    assert.equal(client.state, 2);
    while (client.packets.length < expected.length) {
        await once(client.events, 'packet', { signal });
    }
    const ordered = (packets: number[][]) => packets.sort((a, b) => a[0] - b[0] || a[1] - b[1] || a[2] - b[2] || a[5] - b[5]);
    assert.deepEqual(ordered(client.packets.map(packet => Array.from(packet))), ordered(expected));
    assert.equal(client.closeCount, 0);
    assert.equal(client.available, 0);
}

test('the exact Java heartbeat keeps the socket open without queueing or responding', () => {
    const queue = mock.method(internals, 'queue');
    const worker = internals.worker;
    const client = new TestClient();
    client.receive(heartbeat);
    assert.equal(client.state, 2);
    assert.equal(client.closeCount, 0);
    assert.equal(client.available, 0);
    assert.equal(queue.mock.calls.length, 0);
    assert.equal(internals.clients.size, 0);
    assert.equal(internals.worker, worker);
    assert.deepEqual(client.packets, []);
});

test('heartbeat then a valid request in one read delivers the file', { timeout: 10000 }, async t => {
    const client = new TestClient();
    client.receive([...heartbeat, ...request(0, 1, 2)]);
    await assertDelivered(client, [[0, 1]], t.signal);
});

test('valid requests then a heartbeat in one read preserve both deliveries', { timeout: 10000 }, async t => {
    const client = new TestClient();
    client.receive([...request(0, 1, 2), ...request(3, 2, 0), ...heartbeat]);
    await assertDelivered(
        client,
        [
            [0, 1],
            [3, 2]
        ],
        t.signal
    );
});

for (const split of [1, 2, 3]) {
    test(`heartbeat split after byte ${split} retains the partial request and delivers the following file`, { timeout: 10000 }, async t => {
        const queue = mock.method(internals, 'queue');
        const client = new TestClient();
        client.receive(heartbeat.slice(0, split));
        assert.equal(client.state, 2);
        assert.equal(client.available, split);
        assert.equal(queue.mock.calls.length, 0);
        assert.deepEqual(client.packets, []);
        client.receive([...heartbeat.slice(split), ...request(1, 3, 1)]);
        await assertDelivered(client, [[1, 3]], t.signal);
        assert.equal(queue.mock.calls.length, 1);
    });
}

for (const bytes of [
    [0, 0, 0, 3],
    [0, 0, 0, 11],
    [0, 0, 0, 255],
    [0, 0, 1, 10],
    [0, 1, 0, 10],
    [1, 0, 0, 10],
    [4, 0, 0, 0]
]) {
    test(`non-heartbeat ${bytes.join(',')} still closes and leaves subsequent bytes unread`, () => {
        const queue = mock.method(internals, 'queue');
        const client = new TestClient();
        const following = request(0, 1, 2);
        client.receive([...bytes, ...following]);
        assert.equal(client.state, -1);
        assert.equal(client.closeCount, 1);
        assert.equal(client.available, 4);
        assert.deepEqual(Array.from(client.in.data.subarray(0, 4)), following);
        assert.equal(queue.mock.calls.length, 0);
        assert.deepEqual(client.packets, []);
    });
}

test('many heartbeats consume the buffer without growing queues or creating worker work', () => {
    const queue = mock.method(internals, 'queue');
    const worker = internals.worker;
    const client = new TestClient();
    client.receive(Array.from({ length: 2048 }, () => heartbeat).flat());
    assert.equal(client.state, 2);
    assert.equal(client.available, 0);
    assert.equal(client.closeCount, 0);
    assert.equal(queue.mock.calls.length, 0);
    assert.equal(internals.clients.size, 0);
    assert.equal(internals.worker, worker);
    assert.deepEqual(client.packets, []);
});

for (let archive = 0; archive <= 3; archive++) {
    for (let priority = 0; priority <= 2; priority++) {
        test(`archive ${archive} priority ${priority} delivery stays unchanged`, { timeout: 10000 }, async t => {
            const client = new TestClient();
            client.receive(request(archive, priority + 1, priority));
            await assertDelivered(client, [[archive, priority + 1]], t.signal);
        });
    }
}

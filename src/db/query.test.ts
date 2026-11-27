import assert from 'node:assert/strict';
import { once } from 'node:events';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { test } from 'node:test';
import { isMainThread, parentPort, Worker, workerData } from 'node:worker_threads';

// Importing query.ts with the sqlite backend opens ./db.sqlite at module load.
// Select the lazy mysql backend (no connection until a query runs) so this test never touches it;
// the import is dynamic because a static import would be hoisted above this assignment.
process.env.DB_BACKEND = 'mysql';
const { configureSqliteDatabase } = await import('#/db/query.js');

// This file is also the worker script: each worker is one more connection opening the same file,
// as the separate processes that import query.ts do.
type WorkerJob = { role: 'lock'; file: string; holdMs: number } | { role: 'configure'; file: string; gate: SharedArrayBuffer };

type ConfigureResult = { ok: true; journal: unknown; busy: unknown } | { ok: false; error: string };

function readPragmas(database: DatabaseSync) {
    return {
        journal: { ...database.prepare('PRAGMA journal_mode').get() },
        busy: { ...database.prepare('PRAGMA busy_timeout').get() }
    };
}

function runWorker(job: WorkerJob): void {
    const database = new DatabaseSync(job.file);

    if (job.role === 'lock') {
        database.exec('BEGIN EXCLUSIVE');
        parentPort!.postMessage('locked');
        Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, job.holdMs);
        database.exec('COMMIT');
        database.close();
        return;
    }

    const gate = new Int32Array(job.gate);
    parentPort!.postMessage('ready');
    Atomics.wait(gate, 0, 0);

    let result: ConfigureResult;
    try {
        configureSqliteDatabase(database);
        result = { ok: true, ...readPragmas(database) };
    } catch (err) {
        result = { ok: false, error: String(err) };
    }
    database.close();
    parentPort!.postMessage(result);
}

function startWorker(job: WorkerJob): Worker {
    return new Worker(new URL(import.meta.url), { workerData: job });
}

async function withTemporaryDatabaseFile(run: (file: string) => Promise<void> | void): Promise<void> {
    const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'fr-query-test-'));

    try {
        await run(path.join(directory, 'test.sqlite'));
    } finally {
        fs.rmSync(directory, { recursive: true, force: true });
    }
}

const EXPECTED = { journal: { journal_mode: 'wal' }, busy: { timeout: 5000 } };

if (!isMainThread) {
    runWorker(workerData as WorkerJob);
} else {
    test('configureSqliteDatabase enables WAL and a 5000 ms busy timeout', () =>
        withTemporaryDatabaseFile(file => {
            const database = new DatabaseSync(file);
            try {
                configureSqliteDatabase(database);
                assert.deepEqual(readPragmas(database), EXPECTED);
            } finally {
                database.close();
            }
        }));

    test('configureSqliteDatabase waits for a lock held by another connection instead of failing', () =>
        withTemporaryDatabaseFile(async file => {
            const holdMs = 300;
            const worker = startWorker({ role: 'lock', file, holdMs });
            const exited = once(worker, 'exit');

            try {
                const [message] = await once(worker, 'message');
                assert.equal(message, 'locked');

                const database = new DatabaseSync(file);
                try {
                    const started = performance.now();
                    configureSqliteDatabase(database);
                    const waited = performance.now() - started;

                    assert.deepEqual(readPragmas(database), EXPECTED);
                    assert.ok(waited >= holdMs / 2, `expected to wait for the lock, waited ${waited.toFixed(0)} ms`);
                } finally {
                    database.close();
                }
            } finally {
                const [code] = await exited;
                assert.equal(code, 0);
            }
        }));

    test('concurrent first-time initialization of one fresh file succeeds on every connection', async () => {
        const rounds = 5;
        const connections = 8;

        for (let round = 0; round < rounds; round++) {
            await withTemporaryDatabaseFile(async file => {
                const gate = new SharedArrayBuffer(4);
                const workers = Array.from({ length: connections }, () => startWorker({ role: 'configure', file, gate }));
                const exits = workers.map(worker => once(worker, 'exit'));

                try {
                    await Promise.all(workers.map(worker => once(worker, 'message')));
                    const results = workers.map(worker => once(worker, 'message').then(([result]) => result as ConfigureResult));

                    // release every connection at the same moment
                    Atomics.store(new Int32Array(gate), 0, 1);
                    Atomics.notify(new Int32Array(gate), 0);

                    for (const result of await Promise.all(results)) {
                        assert.deepEqual(result, { ok: true, ...EXPECTED }, `round ${round}`);
                    }
                } finally {
                    for (const [code] of await Promise.all(exits)) {
                        assert.equal(code, 0);
                    }
                }
            });
        }
    });
}

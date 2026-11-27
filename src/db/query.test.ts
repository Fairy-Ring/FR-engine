import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { test } from 'node:test';

// Importing query.ts with the sqlite backend opens ./db.sqlite at module load.
// Select the lazy mysql backend (no connection until a query runs) so this test never touches it;
// the import is dynamic because a static import would be hoisted above this assignment.
process.env.DB_BACKEND = 'mysql';
const { configureSqliteDatabase } = await import('#/db/query.js');

test('configureSqliteDatabase enables WAL and a 5000 ms busy timeout', () => {
    const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'fr-query-test-'));
    const database = new DatabaseSync(path.join(directory, 'test.sqlite'));

    try {
        configureSqliteDatabase(database);

        assert.deepEqual({ ...database.prepare('PRAGMA journal_mode').get() }, { journal_mode: 'wal' });
        assert.deepEqual({ ...database.prepare('PRAGMA busy_timeout').get() }, { timeout: 5000 });
    } finally {
        database.close();
        fs.rmSync(directory, { recursive: true, force: true });
    }
});

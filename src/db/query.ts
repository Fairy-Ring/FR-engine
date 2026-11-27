import { Kysely, MysqlDialect } from 'kysely';
import type { Dialect, LogEvent } from 'kysely';
import { createPool } from 'mysql2';
import { DatabaseSync } from 'node:sqlite';

import { DB } from '#/db/types.js';
import { NodeSqliteDialect } from '#/db/dialect/NodeSqliteDialect.js';
import Environment from '#/util/Environment.js';

const SQLITE_BUSY_TIMEOUT_MS = 5000;
const SQLITE_BUSY = 5;

function isSqliteBusy(err: unknown): boolean {
    return err instanceof Error && 'errcode' in err && typeof err.errcode === 'number' && (err.errcode & 0xff) === SQLITE_BUSY;
}

export function configureSqliteDatabase(database: DatabaseSync): void {
    // busy_timeout first: switching to WAL takes a lock that another process opening db.sqlite may hold
    database.exec(`PRAGMA busy_timeout = ${SQLITE_BUSY_TIMEOUT_MS};`);

    // Processes switching a fresh file to WAL at the same time can deadlock on the lock upgrade;
    // SQLite then returns SQLITE_BUSY at once without calling the busy handler, so retry until the same deadline.
    const deadline = Date.now() + SQLITE_BUSY_TIMEOUT_MS;
    for (;;) {
        try {
            database.exec('PRAGMA journal_mode = WAL;');
            return;
        } catch (err) {
            if (!isSqliteBusy(err) || Date.now() >= deadline) {
                throw err;
            }
            Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 25);
        }
    }
}

let dialect: Dialect;

if (Environment.DB_BACKEND === 'sqlite') {
    const database = new DatabaseSync('db.sqlite');
    configureSqliteDatabase(database);
    dialect = new NodeSqliteDialect({
        database
    });
} else {
    dialect = new MysqlDialect({
        pool: async () =>
            createPool({
                database: Environment.DB_NAME,
                host: Environment.DB_HOST,
                port: Environment.DB_PORT,
                user: Environment.DB_USER,
                password: Environment.DB_PASS,
                timezone: 'Z'
            })
    });
}

function logVerbose(event: LogEvent) {
    if (event.level === 'query') {
        console.log(event.query.sql);
        console.log(event.query.parameters);
    }
}

export const db = new Kysely<DB>({
    dialect,
    log: Environment.KYSELY_VERBOSE ? logVerbose : []
});

export function toDbDate(date: Date | string | number) {
    if (typeof date === 'string' || typeof date === 'number') {
        date = new Date(date);
    }

    return date.toISOString().slice(0, 19).replace('T', ' ');
}

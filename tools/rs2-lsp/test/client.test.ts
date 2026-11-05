import assert from 'node:assert/strict';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { LspClient } from './client.js';

// A server that cannot start must fail every request at once and never leave close() or kill() waiting.
test('a server that fails to spawn rejects requests and closes without hanging', { timeout: 30000 }, async () => {
    const client = new LspClient(path.join(os.tmpdir(), 'rs2-lsp-client-missing-cwd', String(process.pid)));
    await assert.rejects(client.request('initialize'), /ENOENT/);
    await assert.rejects(client.request('shutdown'), /ENOENT/);
    await client.close();
    await client.kill();
});

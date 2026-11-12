import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import FileStream from '#/io/FileStream.js';
import Packet from '#/io/Packet.js';

// A changed write must be visible to a later read on the same instance.
// packClientVersionList reads through the instance that wrote the payloads,
// so a stale cached entry puts the old payload's CRC into the versionlist.
const root = fs.mkdtempSync(path.join(os.tmpdir(), 'filestream-test-'));
let cache: FileStream | undefined;
try {
    cache = new FileStream(root, true);
    const first = Uint8Array.from([1, 2, 3]);
    const second = Uint8Array.from([4, 5, 6]);

    assert.equal(cache.write(1, 0, first, 1), true);
    assert.deepEqual(cache.read(1, 0), Uint8Array.from([1, 2, 3, 0, 1]));

    assert.equal(cache.write(1, 0, second, 1), true);
    const current = cache.read(1, 0);
    assert.deepEqual(current, Uint8Array.from([4, 5, 6, 0, 1]));
    assert.equal(Packet.getcrc(current!, 0, current!.length - 2), Packet.getcrc(second, 0, second.length));

    cache.close();
    cache = new FileStream(root, false, true);
    assert.deepEqual(cache.read(1, 0), current);
} finally {
    cache?.close();
    fs.rmSync(root, { recursive: true, force: true });
}

import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import { mock } from 'node:test';

import { SourceSnapshot } from '#tools/pack/SourceSnapshot.js';

// Both stats begin together; the older result must not overwrite the newest one.
const readdir = mock.method(fs, 'readdir', () =>
    Promise.resolve([
        { name: 'newer.hunt', isDirectory: () => false },
        { name: 'older.hunt', isDirectory: () => false }
    ])
);
const stat = mock.method(fs, 'stat', (target: unknown) => Promise.resolve({ mtimeMs: String(target).endsWith('newer.hunt') ? 200 : 100 }));
try {
    const snapshot = await SourceSnapshot.create([{ path: 'scripts', exts: ['.hunt', '.npc'] }]);
    assert.equal(snapshot.isNewer('scripts', '.hunt', 150), true);
    assert.equal(snapshot.isNewer('scripts', '.hunt', 200), false);
    assert.equal(snapshot.isNewer('scripts', '.npc', 0), false);
} finally {
    readdir.mock.restore();
    stat.mock.restore();
}

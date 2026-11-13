import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';

import ScriptFile from '#/engine/script/ScriptFile.js';
import Packet from '#/io/Packet.js';

const datPath = 'data/pack/server/script.dat';
const idxPath = 'data/pack/server/script.idx';
const cacheAbsent = !fs.existsSync(datPath);

test('packed server script source paths are content-relative', { skip: cacheAbsent ? 'packed server script cache is absent; run npm run build first' : false }, () => {
    const dat = fs.readFileSync(datPath);
    const idx = fs.readFileSync(idxPath);
    const count = dat.readInt32BE(0);
    assert.ok(count >= 0);
    assert.equal(idx.readInt32BE(0), count);
    assert.equal(idx.length, 4 + count * 4);

    let dataOffset = 8;
    let decodedCount = 0;
    for (let id = 0; id < count; id++) {
        const size = idx.readInt32BE(4 + id * 4);
        assert.ok(size >= 0);
        if (size === 0) continue;
        assert.ok(dataOffset + size <= dat.length);
        const script = ScriptFile.decode(id, new Packet(new Uint8Array(dat.subarray(dataOffset, dataOffset + size))));
        const sourcePath = script.info.sourceFilePath;
        assert.equal(path.isAbsolute(sourcePath), false, `script ${id} has absolute source path ${sourcePath}`);
        assert.equal(sourcePath.includes('..'), false, `script ${id} has traversal in source path ${sourcePath}`);
        assert.equal(sourcePath.includes('\\'), false, `script ${id} has a backslash in source path ${sourcePath}`);
        dataOffset += size;
        decodedCount++;
    }

    assert.equal(dataOffset, dat.length);
    assert.equal(decodedCount, count);
});

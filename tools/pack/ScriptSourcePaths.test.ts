import assert from 'node:assert/strict';
import path from 'node:path';
import test from 'node:test';

import ScriptFile from '#/engine/script/ScriptFile.js';
import Packet from '#/io/Packet.js';
import { rewriteScriptSourcePaths } from '#tools/pack/ScriptSourcePaths.js';

test('rewrites packed server script source paths relative to the content directory', () => {
    const contentDir = path.resolve('/fixture/content');
    const absolutePath = path.join(contentDir, 'scripts', '_test', 'scripts', 'sample.rs2');
    const scriptPrefix = Buffer.concat([
        Buffer.from(`sample\0${absolutePath}\0`, 'utf8'),
        Buffer.alloc(4), // lookup key
        Buffer.from([0, 0, 0]) // no parameters, no line mappings
    ]);
    const scriptTrailer = Buffer.concat([Buffer.alloc(13), Buffer.from([0, 1])]); // empty code and a one-byte trailer
    const sourceScript = Buffer.concat([scriptPrefix, scriptTrailer]);
    const sourceDat = Buffer.alloc(8 + sourceScript.length);
    sourceDat.writeInt32BE(1, 0);
    sourceDat.writeInt32BE(27, 4);
    sourceScript.copy(sourceDat, 8);

    const sourceIdx = Buffer.alloc(8);
    sourceIdx.writeInt32BE(sourceScript.length, 4);

    const result = rewriteScriptSourcePaths(sourceDat, sourceIdx, contentDir);
    const scriptSize = result.idx.readInt32BE(4);
    const script = ScriptFile.decode(0, new Packet(new Uint8Array(result.dat.subarray(8, 8 + scriptSize))));

    assert.equal(script.info.sourceFilePath, 'scripts/_test/scripts/sample.rs2');
    assert.equal(script.fileName, 'sample.rs2');
    assert.equal(result.dat.length, sourceDat.length - (absolutePath.length - script.info.sourceFilePath.length));
    assert.equal(scriptSize, result.dat.length - 8);
});

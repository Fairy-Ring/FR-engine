import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import Packet from '#/io/Packet.js';
import { compressGz, decompressGz } from '#/io/GZip.js';

type GZipFixture = {
    index: number;
    id: number;
    decodedBytes: number;
    gzipBytes: number;
    decodedBase64: string;
    gzipBase64: string;
};

const fixtureFile = new URL('./fixtures/gzip-377.json', import.meta.url);
const fixtures = JSON.parse(fs.readFileSync(fixtureFile, 'utf8')) as {
    provenance: string;
    fixtures: GZipFixture[];
};
const root = fs.mkdtempSync(path.join(os.tmpdir(), 'gzip-377-test-'));

try {
    assert.match(fixtures.provenance, /OpenRS2 cache 657, revision 377/);
    assert.equal(fixtures.fixtures.length, 10);

    for (const fixture of fixtures.fixtures) {
        const identity = `${fixture.index}:${fixture.id}`;
        const decoded = Buffer.from(fixture.decodedBase64, 'base64');
        const expected = Buffer.from(fixture.gzipBase64, 'base64');

        assert.equal(decoded.length, fixture.decodedBytes, `${identity} decoded length`);
        assert.equal(expected.length, fixture.gzipBytes, `${identity} gzip length`);
        const originalDecoded = decompressGz(expected);
        assert.ok(originalDecoded, `${identity} original gzip decode`);
        assert.deepEqual(Buffer.from(originalDecoded), decoded, `${identity} fixture decoded bytes`);

        const direct = compressGz(decoded);
        assert.ok(direct, `${identity} compressGz returned null`);
        assert.deepEqual(Buffer.from(direct), expected, `${identity} compressGz bytes`);

        const offset = 3;
        const input = Buffer.concat([Buffer.from([0xaa, 0xbb, 0xcc]), decoded, Buffer.from([0xdd])]);
        const sliced = compressGz(input, offset, decoded.length);
        assert.ok(sliced, `${identity} sliced compressGz returned null`);
        assert.deepEqual(Buffer.from(sliced), expected, `${identity} sliced compressGz bytes`);

        const outputPath = path.join(root, `${fixture.index}-${fixture.id}.gz`);
        new Packet(input).saveGz(outputPath, decoded.length, offset);
        assert.deepEqual(fs.readFileSync(outputPath), expected, `${identity} Packet.saveGz bytes`);
    }
} finally {
    fs.rmSync(root, { recursive: true, force: true });
}

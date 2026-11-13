import assert from 'node:assert/strict';
import path from 'node:path';
import test from 'node:test';
import fs from 'node:fs';
import os from 'node:os';

import ScriptFile from '#/engine/script/ScriptFile.js';
import Packet from '#/io/Packet.js';
import { rewriteScriptSourcePathFiles, rewriteScriptSourcePaths } from '#tools/pack/ScriptSourcePaths.js';

function createCache(sourcePaths: string | string[], encoding: BufferEncoding = 'utf8'): { dat: Buffer; idx: Buffer } {
    const paths = typeof sourcePaths === 'string' ? [sourcePaths] : sourcePaths;
    const scripts = paths.map(sourcePath => Buffer.concat([Buffer.from(`sample\0${sourcePath}\0`, encoding), Buffer.alloc(4), Buffer.from([0, 0, 0]), Buffer.alloc(13), Buffer.from([0, 1])]));
    const dat = Buffer.alloc(8 + scripts.reduce((total, script) => total + script.length, 0));
    dat.writeInt32BE(scripts.length, 0);
    dat.writeInt32BE(27, 4);
    const idx = Buffer.alloc(4 + scripts.length * 4);
    idx.writeInt32BE(scripts.length, 0);
    let dataOffset = 8;
    for (let id = 0; id < scripts.length; id++) {
        scripts[id].copy(dat, dataOffset);
        idx.writeInt32BE(scripts[id].length, 4 + id * 4);
        dataOffset += scripts[id].length;
    }
    return { dat, idx };
}

function decodedSourcePath(dat: Buffer, idx: Buffer): string {
    const size = idx.readInt32BE(4);
    const script = ScriptFile.decode(0, new Packet(new Uint8Array(dat.subarray(8, 8 + size))));
    return script.info.sourceFilePath;
}

test('rewrites packed server script source paths relative to the content directory', () => {
    const contentDir = path.resolve('/fixture/content');
    const absolutePath = path.join(contentDir, 'scripts', '_test', 'scripts', 'sample.rs2');
    const source = createCache(absolutePath);
    const result = rewriteScriptSourcePaths(source.dat, source.idx, contentDir);

    assert.equal(decodedSourcePath(result.dat, result.idx), 'scripts/_test/scripts/sample.rs2');
    assert.equal(result.dat.length, source.dat.length - (absolutePath.length - 'scripts/_test/scripts/sample.rs2'.length));
    assert.equal(result.idx.readInt32BE(4), result.dat.length - 8);
});

test('rewriting an already-relative cache is a byte-for-byte no-op', () => {
    const parent = fs.mkdtempSync(path.join(process.env.TMPDIR ?? os.tmpdir(), 'script-path-noop-'));
    const datPath = path.join(parent, 'script.dat');
    const idxPath = path.join(parent, 'script.idx');
    const source = createCache('scripts/_test/scripts/sample.rs2');
    fs.writeFileSync(datPath, source.dat);
    fs.writeFileSync(idxPath, source.idx);
    try {
        const beforeDat = fs.statSync(datPath).mtimeMs;
        const beforeIdx = fs.statSync(idxPath).mtimeMs;
        rewriteScriptSourcePathFiles(datPath, idxPath, '/fixture/content');

        assert.deepEqual(fs.readFileSync(datPath), source.dat);
        assert.deepEqual(fs.readFileSync(idxPath), source.idx);
        assert.equal(fs.statSync(datPath).mtimeMs, beforeDat);
        assert.equal(fs.statSync(idxPath).mtimeMs, beforeIdx);
    } finally {
        fs.rmSync(parent, { recursive: true, force: true });
    }
});

test('source paths round trip as Latin-1 bytes', () => {
    const contentDir = path.resolve('/fixture/content');
    const absolutePath = `${contentDir}/scripts/caf\u00e9.rs2`;
    const source = createCache(absolutePath, 'latin1');
    const result = rewriteScriptSourcePaths(source.dat, source.idx, contentDir);
    const sourceBytes = result.dat.subarray(8 + 'sample\0'.length, 8 + 'sample\0'.length + Buffer.byteLength('scripts/caf\u00e9.rs2', 'latin1'));

    assert.equal(sourceBytes.at(-5), 0xe9);
    assert.equal(decodedSourcePath(result.dat, result.idx), 'scripts/caf\u00e9.rs2');
});

test('symlinked content roots resolve to the compiler source root', () => {
    const parent = fs.mkdtempSync(path.join(process.env.TMPDIR ?? os.tmpdir(), 'script-path-symlink-'));
    const physicalRoot = path.join(parent, 'physical-content');
    const linkedRoot = path.join(parent, 'content-link');
    fs.mkdirSync(path.join(physicalRoot, 'scripts'), { recursive: true });
    fs.writeFileSync(path.join(physicalRoot, 'scripts', 'sample.rs2'), '');
    fs.symlinkSync(physicalRoot, linkedRoot, 'dir');
    try {
        const sourcePath = path.join(linkedRoot, 'scripts', 'sample.rs2');
        const relativeRoot = path.relative(process.cwd(), physicalRoot);
        const roots = [physicalRoot, `${physicalRoot}${path.sep}`, relativeRoot, `${relativeRoot}${path.sep}`, linkedRoot];
        for (const root of roots) {
            const source = createCache(sourcePath);
            const result = rewriteScriptSourcePaths(source.dat, source.idx, root);
            assert.equal(decodedSourcePath(result.dat, result.idx), 'scripts/sample.rs2');
        }
    } finally {
        fs.rmSync(parent, { recursive: true, force: true });
    }
});

test('an outside source path throws without changing either cache file', () => {
    const parent = fs.mkdtempSync(path.join(process.env.TMPDIR ?? os.tmpdir(), 'script-path-outside-'));
    const datPath = path.join(parent, 'script.dat');
    const idxPath = path.join(parent, 'script.idx');
    const contentDir = '/fixture/content';
    const source = createCache([`${contentDir}/scripts/inside.rs2`, '/outside/scripts/sample.rs2']);
    const originalIdx = Buffer.from(source.idx);
    fs.writeFileSync(datPath, source.dat);
    fs.writeFileSync(idxPath, source.idx);
    try {
        assert.throws(() => rewriteScriptSourcePaths(source.dat, source.idx, contentDir), /outside the content directory/);
        assert.deepEqual(source.idx, originalIdx);
        assert.throws(() => rewriteScriptSourcePathFiles(datPath, idxPath, '/fixture/content'), /outside the content directory/);
        assert.deepEqual(fs.readFileSync(datPath), source.dat);
        assert.deepEqual(fs.readFileSync(idxPath), source.idx);
    } finally {
        fs.rmSync(parent, { recursive: true, force: true });
    }
});

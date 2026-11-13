import fs from 'node:fs';
import path from 'node:path';

function resolveContentDirectory(contentDir: string): string {
    const absolutePath = path.resolve(contentDir);
    try {
        return fs.realpathSync(absolutePath);
    } catch (err) {
        if ((err as NodeJS.ErrnoException).code !== 'ENOENT') {
            throw err;
        }
        return absolutePath;
    }
}

function relativeScriptSourcePath(sourcePath: string, contentRoot: string): string {
    if (!path.isAbsolute(sourcePath)) {
        throw new Error(`Expected an absolute script source path, got ${sourcePath}`);
    }

    const relativePath = path.relative(contentRoot, sourcePath);
    if (!relativePath || relativePath === '..' || relativePath.startsWith(`..${path.sep}`) || path.isAbsolute(relativePath)) {
        throw new Error(`Script source path is outside the content directory: ${sourcePath}`);
    }

    const normalizedPath = relativePath.split(path.sep).join('/');
    if (normalizedPath.split('/').includes('..') || normalizedPath.includes('\\')) {
        throw new Error(`Script source path is not a safe relative path: ${sourcePath}`);
    }

    return normalizedPath;
}

export function normalizeScriptSourcePath(sourcePath: string, contentDir: string): string {
    return relativeScriptSourcePath(sourcePath, resolveContentDirectory(contentDir));
}

export function rewriteScriptSourcePaths(dat: Uint8Array, idx: Uint8Array, contentDir: string): { dat: Buffer; idx: Buffer } {
    const contentRoot = resolveContentDirectory(contentDir);

    const data = Buffer.from(dat.buffer, dat.byteOffset, dat.byteLength);
    const index = Buffer.from(idx.buffer, idx.byteOffset, idx.byteLength);
    if (data.length < 8 || index.length < 4) {
        throw new Error('Invalid compiled script cache');
    }

    const dataView = new DataView(data.buffer, data.byteOffset, data.byteLength);
    const indexView = new DataView(index.buffer, index.byteOffset, index.byteLength);
    const count = dataView.getInt32(0);
    if (count < 0 || index.length < 4 + count * 4) {
        throw new Error('Invalid compiled script index');
    }

    const chunks: Buffer[] = [data.subarray(0, 8)];
    let dataOffset = 8;
    let outputLength = 8;

    for (let id = 0; id < count; id++) {
        const indexOffset = 4 + id * 4;
        const size = indexView.getInt32(indexOffset);
        if (size < 0 || dataOffset + size > data.length) {
            throw new Error(`Invalid compiled script size for id ${id}`);
        }

        if (size === 0) continue;

        const entryStart = dataOffset;
        const entryEnd = entryStart + size;
        const scriptNameEnd = data.indexOf(0, entryStart);
        const sourcePathStart = scriptNameEnd + 1;
        const sourcePathEnd = data.indexOf(0, sourcePathStart);
        if (scriptNameEnd < entryStart || sourcePathEnd < sourcePathStart || sourcePathEnd >= entryEnd) {
            throw new Error(`Invalid compiled script source path for id ${id}`);
        }

        const sourcePath = data.toString('utf8', sourcePathStart, sourcePathEnd);
        const relativePath = Buffer.from(relativeScriptSourcePath(sourcePath, contentRoot), 'utf8');
        const newSize = size - (sourcePathEnd - sourcePathStart) + relativePath.length;
        if (newSize > 0x7fffffff) {
            throw new Error(`Compiled script ${id} exceeds the supported size`);
        }

        chunks.push(data.subarray(entryStart, sourcePathStart), relativePath, data.subarray(sourcePathEnd, entryEnd));
        outputLength += newSize;
        indexView.setInt32(indexOffset, newSize);
        dataOffset = entryEnd;
    }

    if (dataOffset !== data.length) {
        throw new Error('Compiled script data contains unexpected trailing bytes');
    }

    return { dat: Buffer.concat(chunks, outputLength), idx: index };
}

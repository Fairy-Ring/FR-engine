import zlib from 'zlib';

import pako from 'pako';

function compressGz(src: Uint8Array, off: number = 0, len: number = src.length): Uint8Array | null {
    try {
        // Pin the DEFLATE implementation: client-cache CRCs cover compressed bytes.
        const data = pako.gzip(src.subarray(off, off + len), {
            level: 6,
            memLevel: 8,
            strategy: 0,
            windowBits: 15
        });
        data[9] = 0;
        return data;
    } catch (err) {
        console.error(err);
        return null;
    }
}

function decompressGz(src: Uint8Array, off: number = 0, len: number = src.length): Uint8Array | null {
    try {
        return new Uint8Array(zlib.gunzipSync(src.subarray(off, off + len)));
    } catch (err) {
        console.error(err);
        return null;
    }
}

export { compressGz, decompressGz };

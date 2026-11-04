// Test-only preload. Measurements travel over Node IPC, never the LSP stream.
import inspector from 'node:inspector';
import { createRequire, syncBuiltinESMExports } from 'node:module';
const require = createRequire(import.meta.url);
const threads = require('node:worker_threads');
if (threads.isMainThread && process.send) {
    let active = 0;
    let started = 0;
    let stopped = 0;
    let maxActive = 0;
    const OriginalWorker = threads.Worker;
    threads.Worker = class CountedWorker extends OriginalWorker {
        constructor(...args) {
            super(...args);
            if (!String(args[0]).endsWith('/checker-worker.mjs')) return;
            started++;
            active++;
            maxActive = Math.max(maxActive, active);
            this.once('exit', () => {
                active--;
                stopped++;
            });
        }
    };
    syncBuiltinESMExports();
    const session = new inspector.Session();
    session.connect();
    process.on('message', message => {
        if (!message || message.kind !== 'runescript-memory') return;
        session.post('HeapProfiler.collectGarbage', error => {
            // Node reports the OS process RSS high-water mark in KiB, including workers.
            const peakRss = process.resourceUsage().maxRSS * 1024;
            process.send({ kind: 'runescript-memory', id: message.id, error: error?.message, usage: process.memoryUsage(), peakRss, workers: { active, started, stopped, maxActive } });
        });
    });
}

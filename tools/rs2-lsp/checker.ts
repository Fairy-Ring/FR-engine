import { Worker } from 'node:worker_threads';
import type { ChangedFile, Rs2Diagnostic } from './compiler.js';

export class Checker {
    private readonly worker: Worker;
    private readonly pending = new Map<number, { resolve(value: Rs2Diagnostic[]): void; reject(error: Error): void }>();
    private sequence = 0;
    private failure?: Error;
    private stopped = false;
    readonly ready: Promise<string>;

    constructor(contentRoot: string, engineDir: string) {
        this.worker = new Worker(new URL('./checker-worker.mjs', import.meta.url), { workerData: { contentRoot, engineDir } });
        const { promise, resolve: readyResolve, reject: readyReject } = Promise.withResolvers<string>();
        this.ready = promise;
        const fail = (error: Error) => {
            this.failure = error;
            readyReject(error);
            for (const request of this.pending.values()) request.reject(error);
            this.pending.clear();
        };
        this.worker.on('message', (message: { ready?: boolean; backend: string; id: number; error?: string; diagnostics: Rs2Diagnostic[] }) => {
            if (message.ready) {
                readyResolve(message.backend);
                return;
            }
            const request = this.pending.get(message.id);
            if (!request) return;
            this.pending.delete(message.id);
            if (message.error) request.reject(new Error(message.error));
            else request.resolve(message.diagnostics);
        });
        this.worker.on('error', fail);
        this.worker.on('exit', code => {
            if (!this.stopped) fail(new Error(`RuneScript compiler worker exited (${code})`));
        });
    }

    async check(changed?: ChangedFile[]): Promise<Rs2Diagnostic[]> {
        await this.ready;
        if (this.stopped || this.failure) throw this.failure ?? new Error('Compiler worker is disposed');
        const id = ++this.sequence;
        const { promise, resolve, reject } = Promise.withResolvers<Rs2Diagnostic[]>();
        this.pending.set(id, { resolve, reject });
        this.worker.postMessage({ id, changed });
        return promise;
    }

    async dispose(): Promise<void> {
        this.stopped = true;
        for (const request of this.pending.values()) request.reject(new Error('Compiler worker is disposed'));
        this.pending.clear();
        await this.worker.terminate();
    }
}

import { Worker } from 'node:worker_threads';
import { EngineCompatibilityError, type ChangedFile, type Rs2Diagnostic } from './compiler.js';
import type { Dialect } from './project.js';

type WorkerMessage = { dialect: Dialect } | { ready: true; backend: string } | { startupError: string; incompatibleEngine: boolean } | { id: number; error?: string; incompatibleEngine?: boolean; diagnostics: Rs2Diagnostic[] };

export class Checker {
    private readonly worker: Worker;
    private readonly pending = new Map<number, { resolve(value: Rs2Diagnostic[]): void; reject(error: Error): void }>();
    private sequence = 0;
    private failure?: Error;
    private stopped = false;
    private readonly readyResult = Promise.withResolvers<string>();
    private readonly dialectResult = Promise.withResolvers<Dialect>();
    readonly ready = this.readyResult.promise;
    readonly dialect = this.dialectResult.promise;

    constructor(contentRoot: string, engineDir: string) {
        this.worker = new Worker(new URL('./checker-worker.mjs', import.meta.url), { workerData: { contentRoot, engineDir } });
        // Consumers can await ready without requesting metadata, including when source loading fails.
        this.dialect.catch(error => {
            this.failure ??= error;
        });
        this.worker.on('message', (message: WorkerMessage) => {
            if ('dialect' in message) {
                this.dialectResult.resolve(message.dialect);
            } else if ('ready' in message) {
                this.readyResult.resolve(message.backend);
            } else if ('startupError' in message) {
                this.fail(message.incompatibleEngine ? new EngineCompatibilityError(message.startupError) : new Error(message.startupError));
            } else {
                const request = this.pending.get(message.id);
                if (!request) return;
                this.pending.delete(message.id);
                if (message.error) request.reject(message.incompatibleEngine ? new EngineCompatibilityError(message.error) : new Error(message.error));
                else request.resolve(message.diagnostics);
            }
        });
        this.worker.on('error', error => this.fail(error));
        this.worker.on('exit', code => {
            if (!this.stopped && !this.failure) this.fail(new Error(`RuneScript compiler worker exited (${code})`));
        });
    }

    private fail(error: Error): void {
        this.failure ??= error;
        this.readyResult.reject(error);
        this.dialectResult.reject(error);
        for (const request of this.pending.values()) request.reject(error);
        this.pending.clear();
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
        this.fail(new Error('Compiler worker is disposed'));
        await this.worker.terminate();
    }
}

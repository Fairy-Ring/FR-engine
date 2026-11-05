import { spawn, type ChildProcessWithoutNullStreams } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

interface RpcMessage {
    id?: number;
    method?: string;
    params?: unknown;
    result?: unknown;
    error?: { code: number; message: string };
}

interface ClientOptions {
    nodeArgs?: string[];
    ipc?: boolean;
}

const SHUTDOWN_GRACE_MS = 10000;
const KILL_GRACE_MS = 5000;
const live = new Set<ChildProcessWithoutNullStreams>();
// A server must never outlive its test process, even when a test aborts before its cleanup hook runs.
process.once('exit', () => {
    for (const child of live) child.kill('SIGKILL');
});

/**
 * Why the content-backed tests cannot run here, or false when the sibling content checkout exists.
 * These tests read the real corpus at <engine>/../content; an engine copied elsewhere has no such sibling.
 */
export function missingContentReason(engine: string, probe = 'scripts/quests/quest_zanaris/scripts/quest_zanaris.rs2'): string | false {
    const content = path.resolve(engine, '../content');
    if (fs.existsSync(path.join(content, probe))) return false;
    return `real content corpus not found at ${content} (these tests need a sibling content checkout of the engine; missing ${probe})`;
}

export class LspClient {
    readonly child: ChildProcessWithoutNullStreams;
    readonly notifications: RpcMessage[] = [];
    stderr = '';
    private buffer = Buffer.alloc(0);
    private sequence = 0;
    private readonly pending = new Map<number, { resolve(value: unknown): void; reject(error: Error): void; timer: NodeJS.Timeout }>();
    private readonly exited = Promise.withResolvers<void>();
    private stopped = false;
    private failure: Error | undefined;

    constructor(cwd: string, env: NodeJS.ProcessEnv = process.env, options: ClientOptions = {}) {
        const args = [...(options.nodeArgs ?? []), fileURLToPath(new URL('../launcher.mjs', import.meta.url)), '--stdio'];
        const child = options.ipc ? spawn(process.execPath, args, { cwd, env, stdio: ['pipe', 'pipe', 'pipe', 'ipc'] }) : spawn(process.execPath, args, { cwd, env });
        // Node's IPC overload does not express the three explicitly piped streams.
        if (!child.stdin || !child.stdout || !child.stderr) throw new Error('LSP client requires piped stdin, stdout and stderr');
        this.child = child as ChildProcessWithoutNullStreams;
        live.add(this.child);
        // Writes to a dead server surface through request failures, not as unhandled stream errors.
        this.child.stdin.on('error', () => {});
        this.child.stderr.on('data', chunk => {
            this.stderr += chunk.toString();
        });
        this.child.stdout.on('data', (chunk: Buffer) => {
            this.buffer = Buffer.concat([this.buffer, chunk]);
            for (;;) {
                const end = this.buffer.indexOf('\r\n\r\n');
                if (end < 0) return;
                const length = /Content-Length: (\d+)/i.exec(this.buffer.subarray(0, end).toString());
                if (!length) {
                    this.fail(new Error(`Invalid LSP frame: ${this.buffer.toString()}`));
                    return;
                }
                const count = Number(length[1]);
                if (this.buffer.length < end + 4 + count) return;
                const message = JSON.parse(this.buffer.subarray(end + 4, end + 4 + count).toString()) as RpcMessage;
                this.buffer = this.buffer.subarray(end + 4 + count);
                if (message.method && message.id !== undefined) {
                    this.send({ id: message.id, result: null });
                } else if (message.id !== undefined) {
                    const pending = this.pending.get(message.id);
                    if (!pending) continue;
                    this.pending.delete(message.id);
                    clearTimeout(pending.timer);
                    if (message.error) pending.reject(new Error(`${message.error.code}: ${message.error.message}`));
                    else pending.resolve(message.result);
                } else this.notifications.push(message);
            }
        });
        // A failed spawn (for example a missing cwd) emits 'error' and never 'exit'.
        this.child.on('error', error => {
            this.stopped = true;
            this.fail(error);
            this.exited.resolve();
        });
        this.child.on('close', () => live.delete(this.child));
        this.child.on('exit', (code, signal) => {
            this.stopped = true;
            this.fail(new Error(`LSP exited ${code ?? signal}: ${this.stderr}`));
            this.exited.resolve();
        });
    }
    private fail(error: Error): void {
        this.failure ??= error;
        for (const pending of this.pending.values()) {
            clearTimeout(pending.timer);
            pending.reject(error);
        }
        this.pending.clear();
    }
    private send(message: RpcMessage): void {
        if (this.stopped) return;
        const json = JSON.stringify({ jsonrpc: '2.0', ...message });
        this.child.stdin.write(`Content-Length: ${Buffer.byteLength(json)}\r\n\r\n${json}`);
    }
    notify(method: string, params: unknown = {}): void {
        this.send({ method, params });
    }
    request<T>(method: string, params: unknown = {}): Promise<T> {
        if (this.failure) return Promise.reject(this.failure);
        const id = ++this.sequence;
        const { promise, resolve, reject } = Promise.withResolvers<unknown>();
        const timer = setTimeout(() => {
            this.pending.delete(id);
            reject(new Error(`LSP timeout: ${method}\n${this.stderr}`));
        }, 60000);
        this.pending.set(id, { resolve, reject, timer });
        this.send({ id, method, params });
        return promise as Promise<T>;
    }
    /** Waits for exit, escalating to SIGKILL so a wedged server can never block the test run. */
    private async reap(graceMs: number): Promise<void> {
        const timer = setTimeout(() => this.child.kill('SIGKILL'), graceMs);
        try {
            await this.exited.promise;
        } finally {
            clearTimeout(timer);
        }
    }
    async close(): Promise<void> {
        if (this.stopped) return;
        try {
            await this.request('shutdown');
            this.notify('exit');
        } finally {
            if (!this.stopped) this.child.stdin.end();
            await this.reap(SHUTDOWN_GRACE_MS);
        }
    }
    async kill(): Promise<void> {
        if (!this.stopped) this.child.kill('SIGKILL');
        await this.reap(KILL_GRACE_MS);
    }
}

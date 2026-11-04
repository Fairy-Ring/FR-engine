import { spawn, type ChildProcessWithoutNullStreams } from 'node:child_process';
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

export class LspClient {
    readonly child: ChildProcessWithoutNullStreams;
    readonly notifications: RpcMessage[] = [];
    stderr = '';
    private buffer = Buffer.alloc(0);
    private sequence = 0;
    private readonly pending = new Map<number, { resolve(value: unknown): void; reject(error: Error): void; timer: NodeJS.Timeout }>();
    private readonly exited = Promise.withResolvers<void>();
    private stopped = false;

    constructor(cwd: string, env: NodeJS.ProcessEnv = process.env, options: ClientOptions = {}) {
        const args = [...(options.nodeArgs ?? []), fileURLToPath(new URL('../launcher.mjs', import.meta.url)), '--stdio'];
        const child = options.ipc ? spawn(process.execPath, args, { cwd, env, stdio: ['pipe', 'pipe', 'pipe', 'ipc'] }) : spawn(process.execPath, args, { cwd, env });
        // Node's IPC overload does not express the three explicitly piped streams.
        if (!child.stdin || !child.stdout || !child.stderr) throw new Error('LSP client requires piped stdin, stdout and stderr');
        this.child = child as ChildProcessWithoutNullStreams;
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
        this.child.on('error', error => this.fail(error));
        this.child.on('exit', code => {
            this.stopped = true;
            this.fail(new Error(`LSP exited ${code}: ${this.stderr}`));
            this.exited.resolve();
        });
    }
    private fail(error: Error): void {
        for (const pending of this.pending.values()) {
            clearTimeout(pending.timer);
            pending.reject(error);
        }
        this.pending.clear();
    }
    private send(message: RpcMessage): void {
        const json = JSON.stringify({ jsonrpc: '2.0', ...message });
        this.child.stdin.write(`Content-Length: ${Buffer.byteLength(json)}\r\n\r\n${json}`);
    }
    notify(method: string, params: unknown = {}): void {
        this.send({ method, params });
    }
    request<T>(method: string, params: unknown = {}): Promise<T> {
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
    async close(): Promise<void> {
        if (this.stopped) return;
        try {
            await this.request('shutdown');
            this.notify('exit');
        } finally {
            if (!this.stopped) this.child.stdin.end();
        }
        await this.exited.promise;
    }
    async kill(): Promise<void> {
        if (!this.stopped) this.child.kill();
        await this.exited.promise;
    }
}

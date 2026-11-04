interface ManagedProject {
    dispose(): Promise<void>;
}
interface Entry<T> {
    root: string;
    value: Promise<T>;
    users: number;
    touched: number;
    retiring: boolean;
    failed: boolean;
    abort: AbortController;
    removed: PromiseWithResolvers<void>;
    disposal?: Promise<void>;
}
interface Waiting<T> {
    root: string;
    resolve(entry: Entry<T>): void;
    reject(error: Error): void;
}

/** Holds a lease for each operation. A new root cannot load before an idle victim has stopped. */
export class ProjectCache<T extends ManagedProject> {
    private readonly entries = new Map<string, Entry<T>>();
    private readonly waiting: Waiting<T>[] = [];
    private clock = 0;
    private pumping = false;
    private closed = false;
    private wake = false;
    private failure?: Error;
    private closing?: Promise<void>;

    constructor(
        private readonly load: (root: string, signal: AbortSignal) => Promise<T>,
        readonly limit: number,
        private readonly evicted: (root: string) => void = () => {}
    ) {
        if (!Number.isInteger(limit) || limit < 1) throw new RangeError('Project residency limit must be a positive integer');
    }

    keys(): string[] {
        return [...this.entries.values()].filter(entry => !entry.retiring).map(entry => entry.root);
    }

    use<R>(root: string, action: (value: T) => R | Promise<R>): Promise<R> {
        if (this.closed || this.failure) return Promise.reject(this.failure ?? new Error('RuneScript project cache is closed'));
        const existing = this.entries.get(root);
        if (existing && !existing.retiring) return this.run(existing, action);
        const { promise, resolve, reject } = Promise.withResolvers<Entry<T>>();
        this.waiting.push({ root, resolve, reject });
        this.pump();
        return promise.then(entry => this.run(entry, action, true));
    }

    /** Watched-file and close notifications must not resurrect an evicted root. */
    useIfPresent<R>(root: string, action: (value: T) => R | Promise<R>): Promise<R> | undefined {
        if (this.closed || this.failure) return undefined;
        const entry = this.entries.get(root);
        return entry && !entry.retiring ? this.run(entry, action) : undefined;
    }

    private async run<R>(entry: Entry<T>, action: (value: T) => R | Promise<R>, reserved = false): Promise<R> {
        if (!reserved) entry.users++;
        entry.touched = ++this.clock;
        try {
            return await action(await entry.value);
        } finally {
            entry.users--;
            entry.touched = ++this.clock;
            if (entry.failed) entry.retiring = true;
            this.pump();
        }
    }

    async remove(root: string): Promise<void> {
        for (let i = this.waiting.length - 1; i >= 0; i--) {
            if (this.waiting[i].root !== root) continue;
            this.waiting.splice(i, 1)[0].reject(new Error(`RuneScript workspace removed: ${root}`));
        }
        const entry = this.entries.get(root);
        if (!entry) return;
        entry.retiring = true;
        this.pump();
        await entry.removed.promise;
    }

    close(): Promise<void> {
        return (this.closing ??= this.closeAll());
    }

    private async closeAll(): Promise<void> {
        this.closed = true;
        for (const request of this.waiting.splice(0)) request.reject(new Error('RuneScript project cache is closed'));
        const entries = [...this.entries.values()];
        for (const entry of entries) {
            entry.retiring = true;
            entry.abort.abort();
        }
        // Shutdown cancels active compiler operations too; their leases then reject and release.
        await Promise.all(entries.map(entry => this.retire(entry)));
    }

    private pump(): void {
        if (this.closed || this.failure) return;
        if (this.pumping) {
            this.wake = true;
            return;
        }
        this.pumping = true;
        this.wake = false;
        void this.drain()
            .catch(error => {
                this.failure = error instanceof Error ? error : new Error(String(error));
                for (const request of this.waiting.splice(0)) request.reject(this.failure);
            })
            .finally(() => {
                this.pumping = false;
                // A release during worker disposal must resume the queue, but a full cache must not spin.
                if (this.wake) this.pump();
            });
    }

    private async drain(): Promise<void> {
        for (const entry of this.entries.values()) if (entry.retiring && !entry.users) await this.retire(entry);
        while (!this.closed && this.waiting.length) {
            const request = this.waiting[0];
            const existing = this.entries.get(request.root);
            if (existing) {
                if (existing.retiring) return;
                existing.users++;
                this.waiting.shift()!.resolve(existing);
                continue;
            }
            if (this.entries.size >= this.limit) {
                let victim: Entry<T> | undefined;
                for (const entry of this.entries.values()) if (!entry.users && (!victim || entry.touched < victim.touched)) victim = entry;
                if (!victim) return;
                victim.retiring = true;
                await this.retire(victim);
                this.evicted(victim.root);
                continue;
            }
            const abort = new AbortController();
            const removed = Promise.withResolvers<void>();
            // Evictions can have no explicit remove() caller.
            void removed.promise.catch(() => {});
            const entry: Entry<T> = {
                root: request.root,
                value: Promise.resolve().then(() => {
                    if (abort.signal.aborted) throw new Error('RuneScript project load cancelled');
                    return this.load(request.root, abort.signal);
                }),
                users: 1,
                touched: ++this.clock,
                retiring: false,
                failed: false,
                abort,
                removed
            };
            entry.value = entry.value.catch(error => {
                entry.failed = true;
                throw error;
            });
            this.entries.set(request.root, entry);
            this.waiting.shift()!.resolve(entry);
        }
    }

    private retire(entry: Entry<T>): Promise<void> {
        return (entry.disposal ??= this.disposeEntry(entry));
    }

    private async disposeEntry(entry: Entry<T>): Promise<void> {
        entry.abort.abort();
        try {
            let value: T;
            try {
                value = await entry.value;
            } catch (error) {
                if (!entry.failed) throw error;
                this.entries.delete(entry.root);
                entry.removed.resolve();
                return;
            }
            await value.dispose();
            this.entries.delete(entry.root);
            entry.removed.resolve();
        } catch (error) {
            entry.removed.reject(error);
            throw error;
        }
    }
}

import assert from 'node:assert/strict';
import test from 'node:test';
import { ProjectCache } from '../project-cache.js';

// Gates exercise ownership transitions without sleeps or timing assumptions.
test('resident projects use LRU order, share loads and stop a victim before replacing it', async () => {
    const disposed: string[] = [];
    const loaded: string[] = [];
    const eviction = Promise.withResolvers<void>();
    const disposing = Promise.withResolvers<void>();
    const cache = new ProjectCache(async root => {
        loaded.push(root);
        return {
            root,
            async dispose() {
                if (root === 'b') {
                    disposing.resolve();
                    await eviction.promise;
                }
                disposed.push(root);
            }
        };
    }, 2);
    await Promise.all([cache.use('a', value => assert.equal(value.root, 'a')), cache.use('a', () => {})]);
    assert.deepEqual(loaded, ['a']);
    await cache.use('b', () => {});
    await cache.use('a', () => {});
    const third = cache.use('c', value => assert.equal(value.root, 'c'));
    await disposing.promise;
    assert.deepEqual(loaded, ['a', 'b']);
    assert.deepEqual(disposed, []);
    eviction.resolve();
    await third;
    assert.deepEqual(disposed, ['b']);
    assert.deepEqual(cache.keys().sort(), ['a', 'c']);
    assert.equal(
        cache.useIfPresent('b', () => assert.fail('evicted roots must stay unloaded')),
        undefined
    );
    await cache.close();
    assert.deepEqual(new Set(disposed), new Set(['a', 'b', 'c']));
});

test('a root remains pinned through its async operation and queued roots make progress', async () => {
    const entered = Promise.withResolvers<void>();
    const release = Promise.withResolvers<void>();
    const loaded: string[] = [];
    const disposed: string[] = [];
    const cache = new ProjectCache(async root => {
        loaded.push(root);
        return {
            root,
            async dispose() {
                disposed.push(root);
            }
        };
    }, 1);
    const first = cache.use('first', async value => {
        entered.resolve();
        await release.promise;
        assert.equal(value.root, 'first');
        assert.deepEqual(disposed, []);
    });
    await entered.promise;
    const second = cache.use('second', () => {});
    assert.deepEqual(loaded, ['first']);
    release.resolve();
    await Promise.all([first, second]);
    assert.deepEqual(loaded, ['first', 'second']);
    assert.deepEqual(disposed, ['first']);
    await cache.close();
});

test('failed loads free their slots and workspace removal waits for current users', async () => {
    let attempts = 0;
    const entered = Promise.withResolvers<void>();
    const release = Promise.withResolvers<void>();
    let stopped = 0;
    const cache = new ProjectCache(async () => {
        if (++attempts === 1) throw new Error('source unavailable');
        return {
            async dispose() {
                stopped++;
            }
        };
    }, 1);
    await assert.rejects(
        cache.use('root', () => {}),
        /source unavailable/
    );
    const active = cache.use('root', async () => {
        entered.resolve();
        await release.promise;
    });
    await entered.promise;
    const removed = cache.remove('root');
    assert.equal(stopped, 0);
    assert.deepEqual(cache.keys(), []);
    release.resolve();
    await Promise.all([active, removed]);
    assert.equal(stopped, 1);
    await cache.close();
    assert.equal(stopped, 1);
});

test('shutdown aborts pending initialization and rejects queued roots without starting them', async () => {
    const entered = Promise.withResolvers<void>();
    const loaded: string[] = [];
    const cache = new ProjectCache(async (root, signal) => {
        loaded.push(root);
        entered.resolve();
        const { promise, reject } = Promise.withResolvers<void>();
        signal.addEventListener('abort', () => reject(new Error('initialization cancelled')), { once: true });
        await promise;
        return { async dispose() {} };
    }, 1);
    const first = assert.rejects(
        cache.use('first', () => {}),
        /initialization cancelled/
    );
    await entered.promise;
    const second = assert.rejects(
        cache.use('second', () => {}),
        /cache is closed/
    );
    await Promise.all([cache.close(), first, second]);
    assert.deepEqual(loaded, ['first']);
    await assert.rejects(
        cache.use('third', () => {}),
        /cache is closed/
    );
});

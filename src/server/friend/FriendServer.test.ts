import assert from 'node:assert/strict';
import fs from 'node:fs';
import { EventEmitter } from 'node:events';
import { Server as HttpServer } from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { setImmediate } from 'node:timers/promises';
import test, { mock } from 'node:test';

const cwd = process.cwd();
const root = fs.mkdtempSync(path.join(os.tmpdir(), 'private-chat-test-'));
process.chdir(root);
process.env.DB_BACKEND = 'sqlite';
const database = new DatabaseSync('db.sqlite');
database.exec(fs.readFileSync(new URL('../../../prisma/singleworld/migrations/20251229170623_clean/migration.sql', import.meta.url), 'utf8'));
database.close();

// Database modules open a cwd-relative file at import time, after this isolated fixture exists.
const { db } = await import('#/db/query.js');
const { ChatModePrivate } = await import('#/engine/entity/ChatModes.js');
const { FriendServer, FriendsClientOpcodes, FriendsServerOpcodes } = await import('#/server/friend/FriendServer.js');
const { FriendServerRepository } = await import('#/server/friend/FriendServerRepository.js');
const { toBase37 } = await import('#/util/JString.js');
const sender = toBase37('alice');
const recipient = toBase37('bob');
const third = toBase37('carol');
let profileId = 0;

type Delivery = { type: number; friends?: [number, string][]; targetUsername37?: string; chat?: string };

async function fixture(mode: number, options: { recipientFriend?: boolean; senderFriend?: boolean; ignored?: boolean; staff?: number } = {}) {
    const profile = `privacy-${profileId++}`;
    if (options.recipientFriend) {
        await db.insertInto('friendlist').values({ profile, account_id: 2, friend_account_id: 1 }).execute();
    }
    if (options.senderFriend) {
        await db.insertInto('friendlist').values({ profile, account_id: 1, friend_account_id: 2 }).execute();
    }
    if (options.ignored) {
        await db.insertInto('ignorelist').values({ profile, account_id: 2, value: 'alice' }).execute();
    }
    const repository = new FriendServerRepository(profile);
    repository.initializeWorld(10, 10);
    repository.initializeWorld(11, 10);
    assert.equal(await repository.register(10, sender, ChatModePrivate.ON, options.staff ?? 0), true);
    assert.equal(await repository.register(11, recipient, mode), true);

    const delivered: Delivery[] = [];
    const statuses: Delivery[] = [];
    // Keep the real connection/message handlers, but do not open a transport listener.
    const listen = mock.method(HttpServer.prototype, 'listen', function (this: HttpServer) {
        return this;
    });
    let server: InstanceType<typeof FriendServer>;
    try {
        server = new FriendServer();
    } finally {
        listen.mock.restore();
    }
    server['repository'] = repository;
    server['profile'] = profile;
    const socketA = Object.assign(new EventEmitter(), { send: (message: string) => statuses.push(JSON.parse(message)) });
    const socketB = Object.assign(new EventEmitter(), { send: (message: string) => delivered.push(JSON.parse(message)) });
    server['server'].emit('connection', socketA);
    server['server'].emit('connection', socketB);
    const dispatch = async (socket: EventEmitter, type: number, fields: Record<string, unknown>) => {
        const [handler] = socket.listeners('message');
        await handler(Buffer.from(JSON.stringify({ type, profile, ...fields })));
    };
    await dispatch(socketA, FriendsClientOpcodes.WORLD_CONNECT, { world: 10 });
    await dispatch(socketB, FriendsClientOpcodes.WORLD_CONNECT, { world: 11 });
    const update = async (type: number, fields: Record<string, unknown> = {}) => {
        await dispatch(socketB, type, { username37: recipient.toString(), targetUsername37: sender.toString(), ...fields });
    };
    return { repository, server, delivered, statuses, profile, update };
}

function deferred() {
    return Promise.withResolvers<void>();
}

function holdQuery(sql: string) {
    const started = deferred();
    const release = deferred();
    const executor = db.getExecutor();
    const execute = executor.executeQuery.bind(executor);
    const held = mock.method(executor, 'executeQuery', async (...args: Parameters<typeof execute>) => {
        const result = await execute(...args);
        if (args[0].sql.includes(sql)) {
            started.resolve();
            await release.promise;
        }
        return result;
    });
    return {
        started: started.promise,
        release: () => {
            held.mock.restore();
            release.resolve();
        }
    };
}

test('private messages and online status use the recipient privacy and ignore rules', async t => {
    try {
        await db
            .insertInto('account')
            .values([
                { id: 1, username: 'alice', password: 'test' },
                { id: 2, username: 'bob', password: 'test' },
                { id: 3, username: 'carol', password: 'test' }
            ])
            .execute();

        for (const rule of [
            { name: 'On permits a stranger', mode: ChatModePrivate.ON, options: {}, allowed: true },
            { name: 'Friends rejects a stranger', mode: ChatModePrivate.FRIENDS, options: {}, allowed: false },
            { name: 'the sender friendship does not grant permission', mode: ChatModePrivate.FRIENDS, options: { senderFriend: true }, allowed: false },
            { name: 'Friends permits a recipient friend', mode: ChatModePrivate.FRIENDS, options: { recipientFriend: true }, allowed: true },
            { name: 'Off rejects even a recipient friend', mode: ChatModePrivate.OFF, options: { recipientFriend: true }, allowed: false },
            { name: 'ignore overrides On', mode: ChatModePrivate.ON, options: { ignored: true }, allowed: false },
            { name: 'ignore overrides Friends membership', mode: ChatModePrivate.FRIENDS, options: { recipientFriend: true, ignored: true }, allowed: false }
        ]) {
            await t.test(rule.name, async () => {
                const { repository, server, delivered } = await fixture(rule.mode, rule.options);
                assert.equal(repository.maySeeOnlineStatus(sender, recipient), rule.allowed, 'online visibility');
                await server['sendPrivateMessage'](sender, 0, 7, recipient, 'Hello');
                assert.equal(delivered.length, rule.allowed ? 1 : 0, 'relay delivery');
                if (rule.allowed) {
                    assert.deepEqual(delivered[0], {
                        type: FriendsServerOpcodes.PRIVATE_MESSAGE,
                        username37: sender.toString(),
                        targetUsername37: recipient.toString(),
                        staffLvl: 0,
                        pmId: 7,
                        chat: 'Hello'
                    });
                }
            });
        }

        for (const { staff, allowed, count } of [
            { staff: 1, allowed: false, count: 0 },
            { staff: 2, allowed: true, count: 1 },
            { staff: 3, allowed: true, count: 1 },
            { staff: 4, allowed: true, count: 1 }
        ]) {
            await t.test(`staff level ${staff} uses the registered staff privilege`, async () => {
                const { repository, server, delivered } = await fixture(ChatModePrivate.OFF, { ignored: true, staff });
                assert.equal(repository.maySeeOnlineStatus(sender, recipient), allowed);
                // Untrusted message metadata does not grant the ordinary player a bypass.
                await server['sendPrivateMessage'](sender, 4, 8, recipient, 'Hello');
                assert.equal(delivered.length, count);
            });
        }

        await t.test('online message handlers notify and apply every mode/list change to the next delivery', async () => {
            const { server, delivered, statuses, update } = await fixture(ChatModePrivate.ON, { senderFriend: true });
            for (const step of [
                { type: FriendsClientOpcodes.PLAYER_CHAT_SETMODE, fields: { privateChat: ChatModePrivate.FRIENDS }, world: 0, count: 0 },
                { type: FriendsClientOpcodes.FRIENDLIST_ADD, fields: {}, world: 11, count: 1 },
                { type: FriendsClientOpcodes.FRIENDLIST_DEL, fields: {}, world: 0, count: 0 },
                { type: FriendsClientOpcodes.PLAYER_CHAT_SETMODE, fields: { privateChat: ChatModePrivate.ON }, world: 11, count: 1 },
                { type: FriendsClientOpcodes.IGNORELIST_ADD, fields: {}, world: 0, count: 0 },
                { type: FriendsClientOpcodes.IGNORELIST_DEL, fields: {}, world: 11, count: 1 },
                { type: FriendsClientOpcodes.PLAYER_CHAT_SETMODE, fields: { privateChat: ChatModePrivate.OFF }, world: 0, count: 0 }
            ]) {
                statuses.length = 0;
                delivered.length = 0;
                await update(step.type, step.fields);
                assert.deepEqual(statuses, [{ type: FriendsServerOpcodes.UPDATE_FRIENDLIST, username37: sender.toString(), friends: [[step.world, recipient.toString()]] }]);
                delivered.length = 0;
                await server['sendPrivateMessage'](sender, 0, 11, recipient, 'After update');
                assert.equal(delivered.length, step.count);
            }
        });

        await t.test('registration loads persisted ignores before presence or delivery becomes available', async () => {
            const { repository, server, delivered } = await fixture(ChatModePrivate.ON, { ignored: true });
            assert.equal(repository.maySeeOnlineStatus(sender, recipient), false);
            await server['sendPrivateMessage'](sender, 0, 9, recipient, 'Hello');
            assert.equal(delivered.length, 0);
            assert.deepEqual(await repository.getIgnores(recipient), [sender]);
        });

        await t.test('incomplete registration stays hidden even from staff', async () => {
            const { repository } = await fixture(ChatModePrivate.ON, { staff: 2 });
            repository.unregister(recipient);
            const pending = repository.register(11, recipient, ChatModePrivate.ON);
            assert.equal(repository.maySeeOnlineStatus(sender, recipient), false);
            assert.equal(await pending, true);
            assert.equal(repository.maySeeOnlineStatus(sender, recipient), true);
        });

        await t.test('logout clears ignore cache and staff see offline world zero', async () => {
            const { repository, server, statuses, delivered } = await fixture(ChatModePrivate.ON, { ignored: true, senderFriend: true, staff: 2 });
            await repository.getIgnores(recipient);
            repository.unregister(recipient);
            assert.equal(repository['playerIgnores'].bob, undefined);
            assert.equal(repository.maySeeOnlineStatus(sender, recipient), false);
            await server['broadcastWorldToFollowers'](recipient);
            assert.equal(statuses[0].friends?.[0][0], 0);
            await server['sendPrivateMessage'](sender, 2, 10, recipient, 'Hello');
            assert.equal(delivered.length, 0);
        });

        await t.test('ignore hides the ignorer online status: keep the Lost City value pending a decision', async () => {
            const { repository, server, statuses } = await fixture(ChatModePrivate.ON, { ignored: true });
            assert.equal(repository.maySeeOnlineStatus(sender, recipient), false);
            await server['sendPlayerWorldUpdate'](sender, recipient);
            assert.equal(statuses[0].friends?.[0][0], 0);
        });

        await t.test('ignore blocks private delivery independently of the status-policy decision', async () => {
            const { repository, server, delivered } = await fixture(ChatModePrivate.ON, { ignored: true });
            assert.equal(repository.mayDeliverPrivateMessage(sender, recipient), false);
            await server['sendPrivateMessage'](sender, 0, 15, recipient, 'Ignored');
            assert.equal(delivered.length, 0);
        });

        await t.test('P1: cached lists created before register never authorize a message during loading', async () => {
            const { repository, server, delivered } = await fixture(ChatModePrivate.ON, { ignored: true });
            repository.unregister(recipient);
            await repository.deleteFriend(recipient, third);
            await repository.deleteIgnore(recipient, third);
            // Represent a pre-existing partial cache independently of late-mutation behavior.
            repository['playerFriends'].bob = [];
            repository['playerIgnores'].bob = [];
            const held = holdQuery('select "a"."username"');
            const pending = repository.register(11, recipient, ChatModePrivate.ON);
            try {
                await held.started;
                await server['sendPrivateMessage'](sender, 0, 12, recipient, 'During load');
                assert.equal(repository.maySeeOnlineStatus(sender, recipient), false);
                assert.equal(delivered.length, 0);
            } finally {
                held.release();
                await pending;
            }
            assert.equal(repository.maySeeOnlineStatus(sender, recipient), false);
        });

        for (const list of ['ignore', 'friend'] as const) {
            await t.test(`P3: logout during ${list} add still saves the database row without a cache exception`, async () => {
                const { repository, profile } = await fixture(ChatModePrivate.ON);
                const held = holdQuery('from "account"');
                const adding = list === 'ignore' ? repository.addIgnore(recipient, third) : repository.addFriend(recipient, third);
                try {
                    await held.started;
                    repository.unregister(recipient);
                } finally {
                    held.release();
                }
                await assert.doesNotReject(adding);
                if (list === 'ignore') {
                    const rows = await db.selectFrom('ignorelist').select('value').where('profile', '=', profile).execute();
                    assert.deepEqual(
                        rows.map(row => row.value),
                        ['carol']
                    );
                    assert.equal(repository['playerIgnores'].bob, undefined);
                } else {
                    const rows = await db.selectFrom('friendlist').select('friend_account_id').where('profile', '=', profile).execute();
                    assert.deepEqual(
                        rows.map(row => row.friend_account_id),
                        [3]
                    );
                    assert.equal(repository['playerFriends'].bob, undefined);
                }
            });
        }

        await t.test('world-scan logout clears both lists and cannot be undone by a pending load', async () => {
            const { repository, server, statuses, delivered } = await fixture(ChatModePrivate.ON, { senderFriend: true, ignored: true, staff: 2 });
            repository.unregister(recipient);
            const held = holdQuery('select "i"."value"');
            const pending = repository.register(11, recipient, ChatModePrivate.ON);
            try {
                await held.started;
                delete repository['worldByPlayer'].bob;
                repository.unregister(recipient);
            } finally {
                held.release();
                await pending;
            }
            assert.equal(repository['playerFriends'].bob, undefined);
            assert.equal(repository['playerIgnores'].bob, undefined);
            assert.equal(repository.maySeeOnlineStatus(sender, recipient), false);
            await server['broadcastWorldToFollowers'](recipient);
            assert.equal(statuses[0].friends?.[0][0], 0);
            await server['sendPrivateMessage'](sender, 2, 13, recipient, 'After scan logout');
            assert.equal(delivered.length, 0);
        });

        await t.test('between friend and ignore loads a concurrent list update cannot authorize delivery', async () => {
            const { repository, server, delivered } = await fixture(ChatModePrivate.ON, { ignored: true });
            repository.unregister(recipient);
            const held = holdQuery('select "i"."value"');
            const pending = repository.register(11, recipient, ChatModePrivate.ON);
            let adding: Promise<void> | undefined;
            try {
                await held.started;
                adding = repository.addIgnore(recipient, third);
                await server['sendPrivateMessage'](sender, 0, 14, recipient, 'Between loads');
                assert.equal(repository.maySeeOnlineStatus(sender, recipient), false);
                assert.equal(delivered.length, 0);
            } finally {
                held.release();
                await pending;
                await adding;
            }
            assert.deepEqual(repository['playerIgnores'].bob, [sender, third]);
        });

        for (const list of ['ignore', 'friend'] as const) {
            await t.test(`registration cannot overwrite a concurrent ${list} add with its earlier snapshot`, async () => {
                const { repository } = await fixture(ChatModePrivate.ON);
                repository.unregister(recipient);
                const held = holdQuery(list === 'ignore' ? 'select "i"."value"' : 'select "a"."username"');
                const pending = repository.register(11, recipient, ChatModePrivate.ON);
                let adding: Promise<void> | undefined;
                try {
                    await held.started;
                    adding = list === 'ignore' ? repository.addIgnore(recipient, third) : repository.addFriend(recipient, third);
                    // Let the real SQLite mutation finish while the older load result is held.
                    await setImmediate();
                } finally {
                    held.release();
                    await pending;
                    await adding;
                }
                assert.deepEqual(list === 'ignore' ? repository['playerIgnores'].bob : repository['playerFriends'].bob, [third]);
            });
        }

        await t.test('mutations for an offline account persist without retaining partial caches', async () => {
            const { repository } = await fixture(ChatModePrivate.ON);
            repository.unregister(recipient);
            repository.setChatMode(recipient, ChatModePrivate.ON);
            await repository.addFriend(recipient, third);
            await repository.addIgnore(recipient, third);
            await repository.deleteFriend(recipient, third);
            await repository.deleteIgnore(recipient, third);
            assert.equal(repository['playerFriends'].bob, undefined);
            assert.equal(repository['playerIgnores'].bob, undefined);
            assert.equal(repository.getPrivateChat(recipient), undefined);
        });
    } finally {
        await db.destroy();
        process.chdir(cwd);
        fs.rmSync(root, { recursive: true, force: true });
    }
});

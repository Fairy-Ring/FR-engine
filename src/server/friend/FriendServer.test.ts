import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import test from 'node:test';
import type { WebSocket } from 'ws';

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
const { FriendServer, FriendsServerOpcodes } = await import('#/server/friend/FriendServer.js');
const { FriendServerRepository } = await import('#/server/friend/FriendServerRepository.js');
const { toBase37 } = await import('#/util/JString.js');
const sender = toBase37('alice');
const recipient = toBase37('bob');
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
    // Exercise the real relay without opening a listening socket.
    const server = Object.create(FriendServer.prototype) as InstanceType<typeof FriendServer>;
    server['repository'] = repository;
    server['socketByWorld'] = {
        10: { send: (message: string) => statuses.push(JSON.parse(message)) } as unknown as WebSocket,
        11: { send: (message: string) => delivered.push(JSON.parse(message)) } as unknown as WebSocket
    };
    return { repository, server, delivered, statuses };
}

test('private messages and online status use the recipient privacy and ignore rules', async t => {
    try {
        await db
            .insertInto('account')
            .values([
                { id: 1, username: 'alice', password: 'test' },
                { id: 2, username: 'bob', password: 'test' }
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
                assert.equal(repository.isVisibleTo(sender, recipient), rule.allowed, 'online visibility');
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

        for (const staff of [1, 2, 3, 4]) {
            await t.test(`staff level ${staff} uses the registered staff privilege`, async () => {
                const { repository, server, delivered } = await fixture(ChatModePrivate.OFF, { ignored: true, staff });
                assert.equal(repository.isVisibleTo(sender, recipient), staff > 1);
                // Untrusted message metadata does not grant the ordinary player a bypass.
                await server['sendPrivateMessage'](sender, 4, 8, recipient, 'Hello');
                assert.equal(delivered.length, staff > 1 ? 1 : 0);
            });
        }

        await t.test('mode and friend/ignore changes notify the watching account immediately', async () => {
            const { repository, server, statuses } = await fixture(ChatModePrivate.ON, { senderFriend: true });
            const notify = async (world: number) => {
                statuses.length = 0;
                await server['broadcastWorldToFollowers'](recipient);
                assert.deepEqual(statuses, [
                    {
                        type: FriendsServerOpcodes.UPDATE_FRIENDLIST,
                        username37: sender.toString(),
                        friends: [[world, recipient.toString()]]
                    }
                ]);
            };
            await notify(11);
            repository.setChatMode(recipient, ChatModePrivate.FRIENDS);
            await notify(0);
            await repository.addFriend(recipient, sender);
            await notify(11);
            await repository.deleteFriend(recipient, sender);
            await notify(0);
            repository.setChatMode(recipient, ChatModePrivate.ON);
            await notify(11);
            await repository.addIgnore(recipient, sender);
            await notify(0);
            await repository.deleteIgnore(recipient, sender);
            await notify(11);
            repository.setChatMode(recipient, ChatModePrivate.OFF);
            await notify(0);
        });

        await t.test('registration loads persisted ignores before presence or delivery becomes available', async () => {
            const { repository, server, delivered } = await fixture(ChatModePrivate.ON, { ignored: true });
            assert.equal(repository.isVisibleTo(sender, recipient), false);
            await server['sendPrivateMessage'](sender, 0, 9, recipient, 'Hello');
            assert.equal(delivered.length, 0);
            assert.deepEqual(await repository.getIgnores(recipient), [sender]);
        });

        await t.test('incomplete registration stays hidden even from staff', async () => {
            const { repository } = await fixture(ChatModePrivate.ON, { staff: 2 });
            repository.unregister(recipient);
            const pending = repository.register(11, recipient, ChatModePrivate.ON);
            assert.equal(repository.isVisibleTo(sender, recipient), false);
            assert.equal(await pending, true);
            assert.equal(repository.isVisibleTo(sender, recipient), true);
        });

        await t.test('logout clears ignore cache and staff see offline world zero', async () => {
            const { repository, server, statuses, delivered } = await fixture(ChatModePrivate.ON, { ignored: true, senderFriend: true, staff: 2 });
            await repository.getIgnores(recipient);
            repository.unregister(recipient);
            assert.equal(repository['playerIgnores'].bob, undefined);
            assert.equal(repository.isVisibleTo(sender, recipient), false);
            await server['broadcastWorldToFollowers'](recipient);
            assert.equal(statuses[0].friends?.[0][0], 0);
            await server['sendPrivateMessage'](sender, 2, 10, recipient, 'Hello');
            assert.equal(delivered.length, 0);
        });
    } finally {
        await db.destroy();
        process.chdir(cwd);
        fs.rmSync(root, { recursive: true, force: true });
    }
});

import { db } from '#/db/query.js';
import { ChatModePrivate } from '#/engine/entity/ChatModes.js';
import Environment from '#/util/Environment.js';
import { fromBase37, toBase37 } from '#/util/JString.js';

/**
 * Stores friends data related to players.
 *
 * Responsible for database queries and caching.
 */
export class FriendServerRepository {
    private readonly profile: string;
    /**
     * playersByWorld[worldId][playerIndex] = username37 | null
     */
    private playersByWorld: (bigint | null)[][] = [];

    /**
     * worldByPlayer[username] = worldId
     */
    private worldByPlayer: Record<string, number> = {};

    /**
     * logged in player staff on any world
     */
    private playerStaff: Set<bigint> = new Set();

    /**
     * privateChatByPlayer[username] = privateChat
     */
    private privateChatByPlayer: Record<string, ChatModePrivate> = {};

    /**
     * playerFriends[username] = username37[]
     */
    private playerFriends: Record<string, bigint[]> = {};

    /**
     * playerIgnores[username] = username37[]
     */
    private playerIgnores: Record<string, bigint[]> = {};

    private loadedPlayers = new Set<bigint>();
    private registrations = new Map<bigint, symbol>();
    private listUpdates = new Map<bigint, Promise<unknown>>();

    constructor(profile: string) {
        this.profile = profile;
    }

    public initializeWorld(world: number, size: number) {
        if (this.playersByWorld[world]) {
            return;
        }

        this.playersByWorld[world] = new Array(size).fill(null);
    }

    public isInitialized(world: number) {
        return typeof this.playersByWorld[world] !== 'undefined';
    }

    public getWorld(username37: bigint) {
        const username = fromBase37(username37);

        return this.worldByPlayer[username];
    }

    public getPrivateChat(username37: bigint) {
        const username = fromBase37(username37);

        return this.privateChatByPlayer[username];
    }

    public async register(world: number, username37: bigint, privateChat: ChatModePrivate, staffLvl: number = 0) {
        const username = fromBase37(username37);

        // add player to new world
        const newIndex = this.playersByWorld[world].findIndex(p => p === null);
        if (newIndex === -1) {
            // TODO handle this better?
            console.error(`[Friends]: World ${world} is full`);
            return false;
        }

        if (staffLvl > 1 && !this.playerStaff.has(username37)) {
            this.playerStaff.add(username37);
        }

        this.playersByWorld[world][newIndex] = username37;
        this.worldByPlayer[username] = world;
        this.privateChatByPlayer[username] = privateChat;
        const registration = Symbol();
        this.registrations.set(username37, registration);
        this.loadedPlayers.delete(username37);
        return this.updateLists(username37, async () => {
            const friends = await this.loadFriends(username37);
            const ignores = await this.loadIgnores(username37);
            if (this.registrations.get(username37) !== registration) {
                return false;
            }
            this.playerFriends[username] = friends;
            this.playerIgnores[username] = ignores;
            this.loadedPlayers.add(username37);
            return true;
        });
    }

    public unregister(username37: bigint) {
        const username = fromBase37(username37);
        this.loadedPlayers.delete(username37);
        this.registrations.delete(username37);
        delete this.privateChatByPlayer[username];
        delete this.playerFriends[username];
        delete this.playerIgnores[username];

        // if we know what world they are on, remove them from that world specifically
        const world = this.worldByPlayer[username];
        if (world) {
            const player = this.playersByWorld[world].findIndex(p => p === username37);

            if (player !== -1) {
                this.playersByWorld[world][player] = null;
                delete this.worldByPlayer[username];
                this.playerStaff.delete(username37);
                return;
            }
        }

        // otherwise, look through all worlds
        for (let i = 0; i < this.playersByWorld.length; i++) {
            if (!this.playersByWorld[i]) {
                continue;
            }

            const player = this.playersByWorld[i].findIndex(p => p === username37);

            if (player !== -1) {
                this.playersByWorld[i][player] = null;
                delete this.worldByPlayer[username];
                this.playerStaff.delete(username37);
            }
        }
    }

    public async getFriends(username37: bigint) {
        await this.listUpdates.get(username37)?.catch(() => undefined);
        const username = fromBase37(username37);
        const friends = this.playerFriends[username] ?? [];

        const playerFriends: [number, bigint][] = [];
        for (const [worldId, worldPlayers] of this.playersByWorld.entries()) {
            if (!worldPlayers?.length) {
                continue;
            }

            const friendsOnWorld: bigint[] = worldPlayers.filter(p => p !== null).filter(p => friends.includes(p));

            if (friendsOnWorld.length === 0) {
                continue;
            }

            for (const friend of friendsOnWorld) {
                if (this.maySeeOnlineStatus(username37, friend) === false) {
                    continue;
                }

                // TODO cap to 100 friends here too?
                playerFriends.push([worldId, friend]);
            }
        }

        const remainingFriends = friends.filter(f => !playerFriends.some(p => p[1] === f));
        for (const friend of remainingFriends) {
            playerFriends.push([0, friend]);
        }

        return playerFriends;
    }

    public async getIgnores(username37: bigint) {
        await this.listUpdates.get(username37)?.catch(() => undefined);

        const username = fromBase37(username37);

        return this.playerIgnores[username] ?? [];
    }

    /**
     * Get all "followers" of a player,
     * i.e. players who have the player in their friend list
     */
    public getFollowers(username37: bigint) {
        return Object.entries(this.playerFriends)
            .filter(([_, friends]) => friends.includes(username37))
            .map(([username, _]) => toBase37(username));
    }

    public async deleteFriend(username37: bigint, targetUsername37: bigint) {
        return this.updateLists(username37, () => this.removeFriend(username37, targetUsername37));
    }

    private async removeFriend(username37: bigint, targetUsername37: bigint) {
        const username = fromBase37(username37);
        const targetUsername = fromBase37(targetUsername37);

        await db
            .deleteFrom('friendlist')
            .where('profile', '=', this.profile)
            .where('account_id', 'in', db.selectFrom('account').select('id').where('username', '=', username))
            .where('friend_account_id', 'in', db.selectFrom('account').select('id').where('username', '=', targetUsername))
            .execute();
        const friends = this.playerFriends[username];
        const index = friends?.indexOf(targetUsername37) ?? -1;
        if (index !== -1) {
            friends.splice(index, 1);
        }
    }

    public async addFriend(username37: bigint, targetUsername37: bigint) {
        return this.updateLists(username37, () => this.insertFriend(username37, targetUsername37));
    }

    private async insertFriend(username37: bigint, targetUsername37: bigint) {
        const username = fromBase37(username37);
        const targetUsername = fromBase37(targetUsername37);

        if (this.playerFriends[username]?.includes(targetUsername37)) {
            // console.error(`[Friends]: ${username} tried to add ${targetUsername} to their friend list, but they are already friends`);
            return;
        }

        // I tried to do all this in 1 query but Kyesly wasn't happy
        const account = await db.selectFrom('account').select(['id', 'members']).where('username', '=', username).limit(1).executeTakeFirst();
        const friendAccount = await db.selectFrom('account').select('id').where('username', '=', targetUsername).limit(1).executeTakeFirst();

        if (!account || !friendAccount) {
            // todo: respond to the client to delete their entry visually
            return;
        }

        const list = await db
            .selectFrom('friendlist')
            .where('account_id', '=', account.id)
            .select(({ fn }) => fn.countAll().as('count'))
            .executeTakeFirst();
        const limit = account.members ? 200 : 100;

        if (list && (list.count as number) >= limit) {
            return;
        }

        await db
            .insertInto('friendlist')
            .values({
                account_id: account.id,
                profile: this.profile,
                friend_account_id: friendAccount.id
            })
            .execute();
        this.playerFriends[username]?.push(targetUsername37);
    }

    public async addIgnore(username37: bigint, value37: bigint) {
        return this.updateLists(username37, () => this.insertIgnore(username37, value37));
    }

    private async insertIgnore(username37: bigint, value37: bigint) {
        const username = fromBase37(username37);

        if (this.playerIgnores[username]?.includes(value37)) {
            return;
        }

        const account = await db.selectFrom('account').select('id').where('username', '=', fromBase37(username37)).limit(1).executeTakeFirst();

        if (!account) {
            return;
        }

        const { id } = account;

        const list = await db
            .selectFrom('ignorelist')
            .where('account_id', '=', id)
            .select(({ fn }) => fn.countAll().as('count'))
            .executeTakeFirst();

        if (list && (list.count as number) >= 100) {
            return;
        }

        let query = db.insertInto('ignorelist').values({
            account_id: id,
            profile: this.profile,
            value: fromBase37(value37)
        });

        // todo: resolve this when kyseley 0.28 releases .ignore()
        //       https://github.com/kysely-org/kysely/issues/916
        if (Environment.DB_BACKEND === 'sqlite') {
            query = query.onConflict(oc => oc.doNothing());
        } else if (Environment.DB_BACKEND === 'mysql') {
            query = query.onDuplicateKeyUpdate({
                value: fromBase37(value37)
            });
        } else {
            console.error('[Friends] Unknown DB_BACKEND');
            return;
        }

        await query.execute();
        this.playerIgnores[username]?.push(value37);
    }

    public async deleteIgnore(username37: bigint, value37: bigint) {
        return this.updateLists(username37, () => this.removeIgnore(username37, value37));
    }

    private async removeIgnore(username37: bigint, value37: bigint) {
        const username = fromBase37(username37);

        await db
            .deleteFrom('ignorelist')
            .where('profile', '=', this.profile)
            .where('value', '=', fromBase37(value37))
            .where('account_id', 'in', db.selectFrom('account').select('id').where('username', '=', username))
            .execute();
        const ignores = this.playerIgnores[username];
        const index = ignores?.indexOf(value37) ?? -1;
        if (index !== -1) {
            ignores.splice(index, 1);
        }
    }

    public setChatMode(username37: bigint, privateChat: ChatModePrivate) {
        const username = fromBase37(username37);

        if (this.worldByPlayer[username] !== undefined) {
            this.privateChatByPlayer[username] = privateChat;
        }
    }

    public maySeeOnlineStatus(viewer37: bigint, other37: bigint) {
        // Keep Lost City's ignore-status value pending the historical-policy decision.
        return this.permitsPrivateContact(viewer37, other37, true);
    }

    public mayDeliverPrivateMessage(sender37: bigint, recipient37: bigint) {
        return this.permitsPrivateContact(sender37, recipient37, true);
    }

    private permitsPrivateContact(viewer37: bigint, other37: bigint, respectIgnore: boolean) {
        const isViewerStaff = this.playerStaff.has(viewer37);
        const otherUsername = fromBase37(other37);

        // Require an online, fully loaded recipient before the staff exception.
        if (!this.worldByPlayer[otherUsername] || !this.loadedPlayers.has(other37)) {
            return false;
        }

        if (isViewerStaff) {
            return true;
        }

        if (respectIgnore && this.playerIgnores[otherUsername]?.includes(viewer37)) {
            return false;
        }

        const otherChatMode = this.privateChatByPlayer[otherUsername] ?? ChatModePrivate.OFF;

        if (otherChatMode === ChatModePrivate.OFF) {
            return false;
        }

        if (otherChatMode === ChatModePrivate.FRIENDS) {
            return this.playerFriends[otherUsername]?.includes(viewer37) ?? false;
        }

        return true;
    }

    private async updateLists<T>(username37: bigint, update: () => Promise<T>): Promise<T> {
        // Serialize loads and mutations per account. Retain only outstanding work.
        const pending = (this.listUpdates.get(username37) ?? Promise.resolve()).then(update, update);
        this.listUpdates.set(username37, pending);
        try {
            return await pending;
        } finally {
            if (this.listUpdates.get(username37) === pending) {
                this.listUpdates.delete(username37);
            }
        }
    }

    private async loadFriends(username37: bigint) {
        const username = fromBase37(username37);
        const friendUsernames = await db
            .selectFrom('account as a')
            .innerJoin('friendlist as f', 'a.id', 'f.friend_account_id')
            .innerJoin('account as local', 'local.id', 'f.account_id')
            .select('a.username')
            .where('local.username', '=', username)
            .where('f.profile', '=', this.profile)
            .orderBy('f.created', 'asc')
            .execute();
        return friendUsernames.map(f => toBase37(f.username));
    }

    private async loadIgnores(username37: bigint) {
        const username = fromBase37(username37);
        const ignores = await db
            .selectFrom('account as local')
            .innerJoin('ignorelist as i', 'local.id', 'i.account_id')
            .select('i.value')
            .where('local.username', '=', username)
            .where('i.profile', '=', this.profile)
            .orderBy('i.created', 'asc')
            .execute();

        return ignores.map(f => toBase37(f.value));
    }
}

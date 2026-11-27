import assert from 'node:assert/strict';
import { test, TestContext } from 'node:test';

import '#/engine/World.js';

import NpcType from '#/cache/config/NpcType.js';
import { BlockWalk } from '#/engine/entity/BlockWalk.js';
import { EntityLifeCycle } from '#/engine/entity/EntityLifeCycle.js';
import { HitType } from '#/engine/entity/HitType.js';
import Npc from '#/engine/entity/Npc.js';
import { NpcStat } from '#/engine/entity/NpcStat.js';
import Player from '#/engine/entity/Player.js';
import { PlayerStat } from '#/engine/entity/PlayerStat.js';
import { ScriptOpcode } from '#/engine/script/ScriptOpcode.js';
import ScriptFile from '#/engine/script/ScriptFile.js';
import ScriptState from '#/engine/script/ScriptState.js';
import NpcOps from '#/engine/script/handlers/NpcOps.js';
import PlayerOps from '#/engine/script/handlers/PlayerOps.js';
import { check, HitTypeValid } from '#/engine/script/ScriptValidators.js';
import World from '#/engine/World.js';
import Packet from '#/io/Packet.js';
import { Packet as InfoPacket } from '#/network/rsbuf/packet.js';
import { NpcInfoDamage, NpcInfoDamage2, PlayerInfoDamage, PlayerInfoDamage2 } from '#/network/rsbuf/messages.js';
import { NpcInfoProt, PlayerInfoProt } from '#/network/rsbuf/index.js';

function makePlayer(): Player {
    const player = new Player('disease-test', 1n, 1n);
    player.levels[PlayerStat.HITPOINTS] = 10;
    player.baseLevels[PlayerStat.HITPOINTS] = 15;
    return player;
}

function makeNpc(t: TestContext): Npc {
    const configs = NpcType.configs;
    const type = new NpcType(100);
    NpcType.configs = [];
    NpcType.configs[type.id] = type;
    t.after(() => { NpcType.configs = configs; });

    const npc = new Npc(0, 8, 0, 1, 1, EntityLifeCycle.FOREVER, 1, type.id, BlockWalk.NONE);
    npc.levels[NpcStat.HITPOINTS] = 10;
    npc.baseLevels[NpcStat.HITPOINTS] = 15;
    return npc;
}

function encode(message: { encode(packet: InfoPacket): void }, decode: (packet: Packet) => number[]): number[] {
    const packet = new InfoPacket(4);
    message.encode(packet);
    assert.equal(packet.pos, 4);
    return decode(new Packet(packet.data));
}

test('HitTypeValid accepts disease and rejects values outside the hit type range', () => {
    assert.equal(check(3, HitTypeValid), HitType.DISEASE);
    assert.throws(() => check(-1, HitTypeValid));
    assert.throws(() => check(4, HitTypeValid));
});

test('player disease hitmarks use both slots and preserve hitpoints', () => {
    const player = makePlayer();
    const currentHitpoints = player.levels[PlayerStat.HITPOINTS];

    player.applyDamage(2, HitType.DISEASE);
    assert.equal(player.hitmarkDamage, 2);
    assert.equal(player.hitmarkType, HitType.DISEASE);
    assert.equal(player.masks & PlayerInfoProt.DAMAGE, PlayerInfoProt.DAMAGE);
    assert.equal(player.hitmarkSlot, 1);

    player.applyDamage(2, HitType.DISEASE);
    assert.equal(player.hitmark2Damage, 2);
    assert.equal(player.hitmark2Type, HitType.DISEASE);
    assert.equal(player.masks & PlayerInfoProt.DAMAGE2, PlayerInfoProt.DAMAGE2);
    assert.equal(player.hitmarkSlot, 2);

    player.applyDamage(-5, HitType.DISEASE);
    assert.equal(player.hitmarkDamage, 0);
    player.applyDamage(300, HitType.DISEASE);
    assert.equal(player.hitmark2Damage, 255);
    assert.equal(player.levels[PlayerStat.HITPOINTS], currentHitpoints);
});

test('NPC disease hitmarks use both slots and preserve hitpoints', t => {
    const npc = makeNpc(t);
    const currentHitpoints = npc.levels[NpcStat.HITPOINTS];

    npc.applyDamage(2, HitType.DISEASE);
    assert.equal(npc.hitmarkDamage, 2);
    assert.equal(npc.hitmarkType, HitType.DISEASE);
    assert.equal(npc.masks & NpcInfoProt.DAMAGE, NpcInfoProt.DAMAGE);
    assert.equal(npc.hitmarkSlot, 1);

    npc.applyDamage(2, HitType.DISEASE);
    assert.equal(npc.hitmark2Damage, 2);
    assert.equal(npc.hitmark2Type, HitType.DISEASE);
    assert.equal(npc.masks & NpcInfoProt.DAMAGE2, NpcInfoProt.DAMAGE2);
    assert.equal(npc.hitmarkSlot, 2);

    npc.applyDamage(-5, HitType.DISEASE);
    assert.equal(npc.hitmarkDamage, 0);
    npc.applyDamage(300, HitType.DISEASE);
    assert.equal(npc.hitmark2Damage, 255);
    assert.equal(npc.levels[NpcStat.HITPOINTS], currentHitpoints);
});

test('disease hitmark info messages encode type 3 and unchanged hitpoints', t => {
    const player = makePlayer();
    player.applyDamage(2, HitType.DISEASE);
    player.applyDamage(2, HitType.DISEASE);

    assert.deepEqual(
        encode(
            new PlayerInfoDamage(player.hitmarkDamage, player.hitmarkType, player.levels[PlayerStat.HITPOINTS], player.baseLevels[PlayerStat.HITPOINTS]),
            packet => [packet.g1_alt1(), packet.g1_alt3(), packet.g1_alt2(), packet.g1()]
        ),
        [2, HitType.DISEASE, 10, 15]
    );
    assert.deepEqual(
        encode(
            new PlayerInfoDamage2(player.hitmark2Damage, player.hitmark2Type, player.levels[PlayerStat.HITPOINTS], player.baseLevels[PlayerStat.HITPOINTS]),
            packet => [packet.g1_alt3(), packet.g1_alt2(), packet.g1_alt3(), packet.g1()]
        ),
        [2, HitType.DISEASE, 10, 15]
    );

    const npc = makeNpc(t);
    npc.applyDamage(2, HitType.DISEASE);
    npc.applyDamage(2, HitType.DISEASE);
    assert.deepEqual(
        encode(
            new NpcInfoDamage(npc.hitmarkDamage, npc.hitmarkType, npc.levels[NpcStat.HITPOINTS], npc.baseLevels[NpcStat.HITPOINTS]),
            packet => [packet.g1_alt1(), packet.g1_alt1(), packet.g1(), packet.g1_alt3()]
        ),
        [2, HitType.DISEASE, 10, 15]
    );
    assert.deepEqual(
        encode(
            new NpcInfoDamage2(npc.hitmark2Damage, npc.hitmark2Type, npc.levels[NpcStat.HITPOINTS], npc.baseLevels[NpcStat.HITPOINTS]),
            packet => [packet.g1_alt3(), packet.g1_alt3(), packet.g1(), packet.g1_alt2()]
        ),
        [2, HitType.DISEASE, 10, 15]
    );
    assert.equal(player.levels[PlayerStat.HITPOINTS], 10);
    assert.equal(npc.levels[NpcStat.HITPOINTS], 10);
});

test('ordinary hit types continue to subtract and clamp hitpoints', t => {
    const player = makePlayer();
    const npc = makeNpc(t);

    for (const type of [HitType.BLOCK, HitType.DAMAGE, HitType.POISON]) {
        player.levels[PlayerStat.HITPOINTS] = 3;
        player.applyDamage(2, type);
        assert.equal(player.levels[PlayerStat.HITPOINTS], 1);
        player.applyDamage(5, type);
        assert.equal(player.levels[PlayerStat.HITPOINTS], 0);

        npc.levels[NpcStat.HITPOINTS] = 3;
        npc.applyDamage(2, type);
        assert.equal(npc.levels[NpcStat.HITPOINTS], 1);
        npc.applyDamage(5, type);
        assert.equal(npc.levels[NpcStat.HITPOINTS], 0);
    }
});

test('damage script opcodes accept disease hit type', t => {
    const player = makePlayer();
    const npc = makeNpc(t);
    t.mock.method(World, 'getPlayerByUid', () => player);

    const playerState = new ScriptState(new ScriptFile(-1));
    playerState.pushInt(0);
    playerState.pushInt(HitType.DISEASE);
    playerState.pushInt(2);
    PlayerOps[ScriptOpcode.DAMAGE](playerState);
    assert.equal(player.hitmarkType, HitType.DISEASE);
    assert.equal(player.levels[PlayerStat.HITPOINTS], 10);

    const npcState = new ScriptState(new ScriptFile(-1));
    npcState.activeNpc = npc;
    npcState.pushInt(HitType.DISEASE);
    npcState.pushInt(2);
    NpcOps[ScriptOpcode.NPC_DAMAGE](npcState);
    assert.equal(npc.hitmarkType, HitType.DISEASE);
    assert.equal(npc.levels[NpcStat.HITPOINTS], 10);
});

import assert from 'node:assert/strict';
import { after, test, TestContext } from 'node:test';

// Initialize NetworkPlayer before Player through the existing World import cycle.
import '#/engine/World.js';
import LocType from '#/cache/config/LocType.js';
import NpcType from '#/cache/config/NpcType.js';
import ObjType from '#/cache/config/ObjType.js';
import { CoordGrid } from '#/engine/CoordGrid.js';
import { BlockWalk } from '#/engine/entity/BlockWalk.js';
import Entity from '#/engine/entity/Entity.js';
import { EntityLifeCycle } from '#/engine/entity/EntityLifeCycle.js';
import { Interaction } from '#/engine/entity/Interaction.js';
import Loc from '#/engine/entity/Loc.js';
import { MoveSpeed } from '#/engine/entity/MoveSpeed.js';
import { MoveStrategy } from '#/engine/entity/MoveStrategy.js';
import Npc from '#/engine/entity/Npc.js';
import Obj from '#/engine/entity/Obj.js';
import PathingEntity from '#/engine/entity/PathingEntity.js';
import Player from '#/engine/entity/Player.js';
import { canTravel, findNaivePath, reachedEntity } from '#/engine/GameMap.js';
import rsmod, { CollisionType, LocAngle, LocShape } from '#/engine/routefinder/index.js';
import ScriptFile from '#/engine/script/ScriptFile.js';
import { ScriptOpcode } from '#/engine/script/ScriptOpcode.js';
import ScriptProvider from '#/engine/script/ScriptProvider.js';
import ServerTriggerType from '#/engine/script/ServerTriggerType.js';
import ServerGameMessage from '#/network/game/server/ServerGameMessage.js';
import MessageGame from '#/network/game/server/model/MessageGame.js';

class ObservedPlayer extends Player {
    readonly messages: string[] = [];

    override write(message: ServerGameMessage): void {
        if (message instanceof MessageGame) {
            this.messages.push(message.msg);
        }
    }
}

const npcType = new NpcType(0);
npcType.op = ['Talk-to', 'Attack', 'Test', 'Test', 'Test'];
const locType = new LocType(0);
locType.op = ['Open', 'Test', 'Test', 'Test', 'Test'];
const objType = new ObjType(0);
const previousTypes = [NpcType.configs[0], LocType.configs[0], ObjType.configs[0]] as const;
NpcType.configs[0] = npcType;
LocType.configs[0] = locType;
ObjType.configs[0] = objType;
after(() => {
    for (const [configs, previous] of [
        [NpcType.configs, previousTypes[0]],
        [LocType.configs, previousTypes[1]],
        [ObjType.configs, previousTypes[2]]
    ] as const) {
        if (previous) {
            Reflect.set(configs, 0, previous);
        } else {
            Reflect.deleteProperty(configs, 0);
        }
    }
});

const lookup = Reflect.get(ScriptProvider, 'scriptLookup') as Map<number, ScriptFile>;
function install(t: TestContext, trigger: ServerTriggerType, target: Entity, repeat?: ScriptOpcode, range?: number): void {
    const key = target instanceof Player ? trigger : trigger | (0x2 << 8);
    const previous = lookup.get(key);
    const script = new ScriptFile(0);
    script.info.scriptName = `[${ServerTriggerType[trigger].toLowerCase()},interactionreach_fixture]`;
    if (range !== undefined) {
        script.opcodes = [ScriptOpcode.PUSH_CONSTANT_INT, ScriptOpcode.P_APRANGE, ScriptOpcode.RETURN];
        script.intOperands = [range, 0, 0];
        script.stringOperands = ['', '', ''];
    } else {
        script.opcodes = [ScriptOpcode.PUSH_CONSTANT_STRING, ScriptOpcode.MES];
        script.intOperands = [0, 0];
        script.stringOperands = ['operated', ''];
        if (repeat !== undefined) {
            script.opcodes.push(ScriptOpcode.PUSH_CONSTANT_INT, repeat);
            script.intOperands.push(1, 0);
            script.stringOperands.push('', '');
        }
        script.opcodes.push(ScriptOpcode.RETURN);
        script.intOperands.push(0);
        script.stringOperands.push('');
    }
    lookup.set(key, script);
    t.after(() => {
        if (previous) lookup.set(key, previous);
        else lookup.delete(key);
    });
}

let fixtureNumber = 0;
function fixture(kind: 'npc' | 'player' | 'loc' | 'obj' = 'npc', size: number = 1, origin?: { x: number; z: number }) {
    const x = origin?.x ?? 3204 + fixtureNumber++ * 32;
    const z = origin?.z ?? 6404;
    for (let tx = x - 5; tx <= x + 6; tx++) {
        for (let tz = z - 5; tz <= z + 6; tz++) {
            rsmod.__set(tx, tz, 0, 0);
        }
    }
    const player = new ObservedPlayer('interactionreach', 1n, 1n);
    Object.assign(player, { x, z, isActive: true, moveSpeed: MoveSpeed.WALK, moveStrategy: MoveStrategy.NAIVE });
    let target: Entity;
    if (kind === 'npc') {
        target = new Npc(0, x + 1, z, size, size, EntityLifeCycle.FOREVER, 1, 0, BlockWalk.NPC);
        rsmod.changeNpc(target.x, target.z, 0, size, true);
    } else if (kind === 'player') {
        target = new ObservedPlayer('recipient', 2n, 2n);
        Object.assign(target, { x: x + 1, z, slot: 2 });
        rsmod.changePlayerOcc(target.x, target.z, 0, 1, true);
    } else if (kind === 'loc') {
        target = new Loc(0, x + 1, z, 1, 1, EntityLifeCycle.FOREVER, 0, LocShape.CENTREPIECE_STRAIGHT, LocAngle.WEST);
        rsmod.changeLoc(target.x, target.z, 0, 1, 1, true, true);
    } else {
        target = new Obj(0, x + 1, z, EntityLifeCycle.FOREVER, 0, 1);
    }
    target.isActive = true;
    if (target instanceof PathingEntity) target.moveSpeed = MoveSpeed.WALK;
    rsmod.changePlayerOcc(x, z, 0, 1, true);
    player.queueWaypoint(x, z);
    assert.equal(player.inOperableDistance(target), true);
    return { player, target, x, z };
}

function sidestep(target: Entity): void {
    assert(target instanceof PathingEntity);
    const z = target.z;
    target.queueWaypoint(target.x, z + 1);
    target.updateMovement();
    assert.equal(target.z, z + 1);
}

function start(player: ObservedPlayer, target: Entity, trigger: ServerTriggerType, interaction: Interaction = Interaction.ENGINE): void {
    assert.equal(player.setInteraction(interaction, target, trigger), true);
}

function operated(player: ObservedPlayer, steps: number): void {
    assert.deepEqual(player.messages, ['operated']);
    assert.equal(player.stepsTaken, steps);
    assert.equal(player.target, null);
}

for (const trigger of [ServerTriggerType.APNPC2, ServerTriggerType.APNPC3, ServerTriggerType.APNPC4, ServerTriggerType.APNPC5, ServerTriggerType.APNPCU, ServerTriggerType.APNPCT]) {
    test(`${ServerTriggerType[trigger]} repairs a sidestepped NPC endpoint without changing OP reach`, t => {
        const { player, target } = fixture();
        install(t, trigger + 7, target);
        start(player, target, trigger);
        sidestep(target);
        assert.equal(player.inOperableDistance(target), false);
        player.processInteraction();
        operated(player, 1);
        assert.equal(player.inOperableDistance(target), true);
    });
}

for (const trigger of [ServerTriggerType.APPLAYER1, ServerTriggerType.APPLAYER2, ServerTriggerType.APPLAYER4, ServerTriggerType.APPLAYER5, ServerTriggerType.APPLAYERU, ServerTriggerType.APPLAYERT]) {
    test(`${ServerTriggerType[trigger]} repairs a sidestepped recipient endpoint`, t => {
        const { player, target } = fixture('player');
        install(t, trigger + 7, target);
        start(player, target, trigger);
        sidestep(target);
        player.processInteraction();
        operated(player, 1);
        assert.equal(player.inOperableDistance(target), true);
    });
}

for (const kind of ['npc', 'player'] as const) {
    test(`${kind} melee AP keeps the published first swing on the tick after a sidestep`, t => {
        const { player, target, x, z } = fixture(kind);
        const trigger = kind === 'npc' ? ServerTriggerType.APNPC2 : ServerTriggerType.APPLAYER2;
        install(t, trigger, target, undefined, 0);
        install(t, trigger + 7, target);
        start(player, target, trigger);
        sidestep(target);
        player.processInteraction();
        assert.deepEqual(player.messages, []);
        assert.equal(player.stepsTaken, 0);
        assert.deepEqual({ x: player.x, z: player.z }, { x, z });
        assert.equal(player.hasWaypoints(), false, 'the self endpoint is consumed without a step');
        assert.equal(player.apRangeCalled, true, 'pre-movement P_APRANGE prevents the published refusal');
        assert.equal(player.target, target);
        assert.equal(player.apRange, 0);
        player.resetEntity(false);
        player.processInteraction();
        operated(player, 1);
        assert.deepEqual({ x: player.x, z: player.z }, { x: x + 1, z });
    });

    test(`${kind} ranged AP already within range operates without walking after a sidestep`, t => {
        const { player, target } = fixture(kind);
        const trigger = kind === 'npc' ? ServerTriggerType.APNPCT : ServerTriggerType.APPLAYERT;
        install(t, trigger, target);
        start(player, target, trigger);
        player.apRange = 2;
        sidestep(target);
        player.processInteraction();
        operated(player, 0);
    });

    test(`${kind} on another plane is cleared before movement or operation`, t => {
        const { player, target } = fixture(kind);
        const trigger = kind === 'npc' ? ServerTriggerType.APNPC1 : ServerTriggerType.APPLAYER1;
        install(t, trigger + 7, target);
        start(player, target, trigger);
        target.level = 1;
        player.processInteraction();
        assert.deepEqual(player.messages, []);
        assert.equal(player.target, null);
        assert.equal(player.stepsTaken, 0);
    });
}

test('ranged NPC attack in range keeps the published stationary operation after a distant sidestep', t => {
    const { player, target, x, z } = fixture();
    assert(target instanceof Npc);
    target.queueWaypoint(x + 3, z);
    target.updateMovement();
    target.resetEntity(false);
    target.updateMovement();
    assert.equal(target.x, x + 3);
    target.resetEntity(false);
    const trigger = ServerTriggerType.APNPC2;
    install(t, trigger, target);
    start(player, target, trigger);
    player.apRange = 4;
    sidestep(target);
    assert.equal(player.inOperableDistance(target), false);
    assert.equal(Reflect.get(player, 'inApproachDistance').call(player, player.apRange, target), true);
    player.processInteraction();
    operated(player, 0);
    assert.deepEqual({ x: player.x, z: player.z }, { x, z });
});

test('size-2 NPC leaving an edge for a diagonal corner requires one legal pursuit step', t => {
    const { player, target } = fixture('npc', 2);
    install(t, ServerTriggerType.OPNPC1, target);
    start(player, target, ServerTriggerType.APNPC1);
    sidestep(target);
    player.processInteraction();
    operated(player, 1);
});

test('sidestepping NPC behind a continuous fence remains refused and never operates across it', t => {
    const { player, target, x, z } = fixture();
    install(t, ServerTriggerType.OPNPC1, target);
    start(player, target, ServerTriggerType.APNPC1);
    for (let tz = z - 5; tz <= z + 5; tz++) {
        rsmod.changeWall(x + 1, tz, 0, LocAngle.WEST, LocShape.WALL_STRAIGHT, true, true);
    }
    sidestep(target);
    for (let tick = 0; tick < 4 && player.target; tick++) {
        if (tick > 0) player.resetEntity(false);
        player.processInteraction();
        assert.equal(player.x, x, 'the player never crosses the fence');
        assert.equal(player.inOperableDistance(target), false);
    }
    assert.deepEqual(player.messages, ["I can't reach that!"]);
    assert.equal(player.target, null);
});

test('blocked diagonal corner cannot be crossed or operated', t => {
    const { player, target, x, z } = fixture();
    install(t, ServerTriggerType.OPNPC1, target);
    start(player, target, ServerTriggerType.APNPC1);
    sidestep(target);
    rsmod.changeLoc(x + 1, z, 0, 1, 1, true, true);
    rsmod.changeLoc(x, z + 1, 0, 1, 1, true, true);
    player.processInteraction();
    assert.deepEqual(player.messages, ["I can't reach that!"]);
    assert.equal(player.stepsTaken, 0);
    assert.equal(player.target, null);
});

test('ranged AP cannot bypass a fence that blocks line of sight', t => {
    const { player, target, x, z } = fixture();
    install(t, ServerTriggerType.APNPCT, target);
    start(player, target, ServerTriggerType.APNPCT);
    player.apRange = 2;
    for (let tz = z - 5; tz <= z + 5; tz++) {
        rsmod.changeWall(x + 1, tz, 0, LocAngle.WEST, LocShape.WALL_STRAIGHT, true, true);
    }
    sidestep(target);
    for (let tick = 0; tick < 4 && player.target; tick++) {
        if (tick > 0) player.resetEntity(false);
        player.processInteraction();
    }
    assert.deepEqual(player.messages, ["I can't reach that!"]);
    assert.equal(player.target, null);
});

for (const kind of ['loc', 'obj'] as const) {
    test(`${kind} operation beside a sidestepping NPC retains its existing scenery semantics`, t => {
        const { player, target } = fixture(kind);
        const trigger = kind === 'loc' ? ServerTriggerType.APLOC1 : ServerTriggerType.APOBJ1;
        install(t, trigger + 7, target);
        const npc = new Npc(0, player.x - 1, player.z, 1, 1, EntityLifeCycle.FOREVER, 2, 0, BlockWalk.NPC);
        npc.isActive = true;
        npc.moveSpeed = MoveSpeed.WALK;
        start(player, target, trigger);
        sidestep(npc);
        player.processInteraction();
        operated(player, 0);
    });

    test(`${kind} approach trigger within range remains independent of entity endpoint reuse`, t => {
        const { player, target } = fixture(kind);
        const trigger = kind === 'loc' ? ServerTriggerType.APLOC1 : ServerTriggerType.APOBJ1;
        install(t, trigger, target);
        start(player, target, trigger);
        player.processInteraction();
        operated(player, 0);
    });
}

for (const [kind, repeat, trigger] of [
    ['npc', ScriptOpcode.P_OPNPC, ServerTriggerType.APNPC1],
    ['player', ScriptOpcode.P_OPPLAYER, ServerTriggerType.APPLAYER1],
    ['loc', ScriptOpcode.P_OPLOC, ServerTriggerType.APLOC1]
] as const) {
    test(`${kind} script-installed repeat retains nextTarget and repairs only the pathing target`, t => {
        const { player, target } = fixture(kind);
        install(t, trigger + 7, target, repeat);
        start(player, target, trigger, Interaction.SCRIPT);
        player.processInteraction();
        assert.deepEqual(player.messages, ['operated']);
        assert.equal(player.target, target);
        player.resetEntity(false);
        if (target instanceof PathingEntity) {
            sidestep(target);
            player.queueWaypoint(player.x, player.z);
        }
        player.processInteraction();
        assert.deepEqual(player.messages, ['operated', 'operated']);
        assert.equal(player.target, target);
        assert.equal(player.stepsTaken, kind === 'loc' ? 0 : 1);
    });
}

test('script-installed NPC interaction without a client endpoint already follows the sidestep', t => {
    const { player, target } = fixture();
    install(t, ServerTriggerType.OPNPC1, target);
    player.clearWaypoints();
    start(player, target, ServerTriggerType.APNPC1, Interaction.SCRIPT);
    sidestep(target);
    player.processInteraction();
    operated(player, 1);
});

test('following still selects the previous target step and never dispatches an OP', t => {
    const { player, target, x, z } = fixture('player');
    assert(target instanceof Player);
    install(t, ServerTriggerType.OPPLAYER3, target);
    target.followX = x + 1;
    target.followZ = z;
    start(player, target, ServerTriggerType.APPLAYER3);
    sidestep(target);
    player.processInteraction();
    assert.deepEqual(player.messages, []);
    assert.equal(player.target, target);
    assert.deepEqual({ x: player.x, z: player.z }, { x: x + 1, z });
});

test('a legal side of a diagonal remains usable when the other side has a blocking loc', t => {
    const { player, target, x, z } = fixture();
    install(t, ServerTriggerType.OPNPC1, target);
    start(player, target, ServerTriggerType.APNPC1);
    sidestep(target);
    rsmod.changeLoc(x, z + 1, 0, 1, 1, true, true);
    player.processInteraction();
    operated(player, 1);
    assert.deepEqual({ x: player.x, z: player.z }, { x: x + 1, z });
});

test('a blocked far-target route that the old predicate already recalculated keeps its pending result', t => {
    const { player, target, x, z } = fixture();
    assert(target instanceof Npc);
    install(t, ServerTriggerType.OPNPC1, target);
    start(player, target, ServerTriggerType.APNPC1);
    rsmod.changeWall(x + 1, z, 0, LocAngle.WEST, LocShape.WALL_STRAIGHT, true, true);
    target.queueWaypoint(target.x + 1, target.z);
    target.updateMovement();
    assert.equal(target.x, x + 2);
    player.processInteraction();
    assert.deepEqual(player.messages, []);
    assert.equal(player.target, target);
    assert.equal(player.stepsTaken, 0);
    assert.equal(player.hasWaypoints(), true);
});

test('contact fallback uses the open side of attempt 149’s two-wide altar', t => {
    const { player, target, x, z } = fixture('npc', 1, { x: 3245, z: 3207 });
    assert(target instanceof Npc);
    rsmod.changeNpc(target.x, target.z, 0, 1, false);
    target.x = x;
    target.z = z + 1;
    rsmod.changeNpc(target.x, target.z, 0, 1, true);
    rsmod.changeLoc(3243, 3207, 0, 2, 1, false, true);
    assert.equal(player.inOperableDistance(target), true);
    install(t, ServerTriggerType.OPNPC1, target);
    start(player, target, ServerTriggerType.APNPC1);
    target.queueWaypoint(x - 1, z + 1);
    target.updateMovement();
    assert.deepEqual({ x: target.x, z: target.z }, { x: 3244, z: 3208 });
    assert.equal(player.inOperableDistance(target), false);
    const candidate = CoordGrid.unpackCoord(findNaivePath(0, x, z, target.x, target.z, 1, 1, 1, 1, 0, CollisionType.NORMAL)[0]);
    assert.deepEqual({ x: candidate.x, z: candidate.z }, { x: 3244, z: 3207 });
    assert.equal(canTravel(0, x, z, -1, 0, 1, player.blockWalkFlag(), CollisionType.NORMAL), false);
    assert.equal(canTravel(0, x, z, 0, 1, 1, player.blockWalkFlag(), CollisionType.NORMAL), true);
    assert.equal(reachedEntity(0, x, z + 1, target.x, target.z, 1, 1, 1), true);
    player.processInteraction();
    operated(player, 1);
    assert.deepEqual({ x: player.x, z: player.z }, { x: 3245, z: 3208 });
});

test('contact fallback refuses a legal alternate tile whose target edge is blocked', t => {
    const { player, target, x, z } = fixture();
    install(t, ServerTriggerType.OPNPC1, target);
    start(player, target, ServerTriggerType.APNPC1);
    sidestep(target);
    rsmod.changeLoc(x + 1, z, 0, 1, 1, true, true);
    rsmod.changeWall(x + 1, z + 1, 0, LocAngle.WEST, LocShape.WALL_STRAIGHT, true, true);
    assert.equal(canTravel(0, x, z, 1, 0, 1, player.blockWalkFlag(), CollisionType.NORMAL), false);
    assert.equal(canTravel(0, x, z, 0, 1, 1, player.blockWalkFlag(), CollisionType.NORMAL), true);
    assert.equal(reachedEntity(0, x, z + 1, target.x, target.z, 1, 1, 1), false);
    player.processInteraction();
    assert.deepEqual(player.messages, ["I can't reach that!"]);
    assert.equal(player.stepsTaken, 0);
    assert.equal(player.target, null);
});

test('contact fallback leaves a legal first naive step unchanged', t => {
    const { player, target, x, z } = fixture();
    install(t, ServerTriggerType.OPNPC1, target);
    start(player, target, ServerTriggerType.APNPC1);
    sidestep(target);
    assert.equal(canTravel(0, x, z, 1, 0, 1, player.blockWalkFlag(), CollisionType.NORMAL), true);
    assert.equal(canTravel(0, x, z, 0, 1, 1, player.blockWalkFlag(), CollisionType.NORMAL), true);
    player.processInteraction();
    operated(player, 1);
    assert.deepEqual({ x: player.x, z: player.z }, { x: x + 1, z });
});

test('walking attempt 172 keeps the client route past one blocking stool and operates on tick 4', t => {
    const { player, target } = fixture('npc', 1, { x: 3245, z: 3206 });
    assert(target instanceof Npc);
    rsmod.changeNpc(target.x, target.z, 0, 1, false);
    Object.assign(target, { x: 3241, z: 3205 });
    rsmod.changeNpc(target.x, target.z, 0, 1, true);
    rsmod.changeLoc(3243, 3205, 0, 1, 1, false, true);
    player.queueWaypoint(3241, 3206);
    install(t, ServerTriggerType.OPNPC1, target);
    start(player, target, ServerTriggerType.APNPC1);
    target.queueWaypoint(3240, 3205);
    target.updateMovement();
    assert.deepEqual({ x: target.x, z: target.z }, { x: 3240, z: 3205 });
    for (let tick = 0; tick <= 4; tick++) {
        if (tick > 0) player.resetEntity(false);
        player.processInteraction();
        assert.deepEqual({ x: player.x, z: player.z }, { x: 3244 - tick, z: 3206 });
        assert.equal(player.stepsTaken, 1);
        assert.deepEqual(player.messages, tick === 4 ? ['operated'] : []);
        assert.equal(player.target, tick === 4 ? null : target);
    }
});

test('walking past an own tile walled from the stepped NPC still operates on tick 2', t => {
    const { player, target, x, z } = fixture();
    assert(target instanceof Npc);
    rsmod.changeNpc(target.x, target.z, 0, 1, false);
    target.z = z + 1;
    rsmod.changeNpc(target.x, target.z, 0, 1, true);
    rsmod.changePlayerOcc(x, z, 0, 1, false);
    player.z = z - 1;
    rsmod.changePlayerOcc(player.x, player.z, 0, 1, true);
    rsmod.changeWall(x + 1, z, 0, LocAngle.WEST, LocShape.WALL_STRAIGHT, true, true);
    player.queueWaypoint(x, z + 1);
    install(t, ServerTriggerType.OPNPC1, target);
    start(player, target, ServerTriggerType.APNPC1);
    const positions = [
        { x, z },
        { x, z: z + 1 },
        { x: x + 1, z: z + 1 }
    ];
    for (let tick = 0; tick <= 2; tick++) {
        if (tick > 0) player.resetEntity(false);
        if (tick === 1) {
            target.resetEntity(false);
            target.queueWaypoint(x + 1, z);
            target.updateMovement();
            assert.equal(target.z, z);
        }
        player.processInteraction();
        assert.deepEqual({ x: player.x, z: player.z }, positions[tick]);
        assert.equal(player.stepsTaken, 1);
        assert.deepEqual(player.messages, tick === 2 ? ['operated'] : []);
        assert.equal(player.target, tick === 2 ? null : target);
    }
});

for (const [condition, message] of [
    ['stunned', "You're stunned!"],
    ['frozen', 'A magical force stops you from moving.']
] as const) {
    test(`${condition} walktrigger clears the self endpoint before pathing and keeps the published refusal`, t => {
        const { player, target, x, z } = fixture();
        install(t, ServerTriggerType.OPNPC1, target);
        start(player, target, ServerTriggerType.APNPC1);
        sidestep(target);
        const scripts = Reflect.get(ScriptProvider, 'scripts') as ScriptFile[];
        const id = scripts.length;
        const walktrigger = new ScriptFile(id);
        walktrigger.info.scriptName = `[walktrigger,${condition}]`;
        // The active stun/freeze branch: message, p_walk(coord), reinstall the walktrigger.
        walktrigger.opcodes = [ScriptOpcode.PUSH_CONSTANT_STRING, ScriptOpcode.MES, ScriptOpcode.COORD, ScriptOpcode.P_WALK, ScriptOpcode.PUSH_CONSTANT_INT, ScriptOpcode.WALKTRIGGER, ScriptOpcode.RETURN];
        walktrigger.intOperands = [0, 0, 0, 0, id, 0, 0];
        walktrigger.stringOperands = [message, '', '', '', '', '', ''];
        scripts.push(walktrigger);
        t.after(() => {
            scripts.length = id;
        });
        player.walktrigger = id;
        player.processInteraction();
        assert.deepEqual(player.messages, [message, message, "I can't reach that!"]);
        assert.deepEqual({ x: player.x, z: player.z }, { x, z });
        assert.equal(player.stepsTaken, 0);
        assert.equal(player.hasWaypoints(), false);
        assert.equal(player.target, null);
        assert.equal(player.walktrigger, id);
    });
}

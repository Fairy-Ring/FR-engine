import assert from 'node:assert/strict';
import { after, test } from 'node:test';

// Initialize NetworkPlayer before Player through the existing World import cycle.
import '#/engine/World.js';
import NpcType from '#/cache/config/NpcType.js';
import { BlockWalk } from '#/engine/entity/BlockWalk.js';
import { EntityLifeCycle } from '#/engine/entity/EntityLifeCycle.js';
import { Interaction } from '#/engine/entity/Interaction.js';
import { MoveSpeed } from '#/engine/entity/MoveSpeed.js';
import { MoveStrategy } from '#/engine/entity/MoveStrategy.js';
import Npc from '#/engine/entity/Npc.js';
import Player from '#/engine/entity/Player.js';
import rsmod, { LocAngle, LocShape } from '#/engine/routefinder/index.js';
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

// Install a real three-instruction OPNPC1 script. Trigger lookup and VM execution
// remain production code. Only the outbound network boundary is observed above.
const npcType = new NpcType(0);
const previousNpcType = NpcType.configs[0];
NpcType.configs[0] = npcType;
const lookup = Reflect.get(ScriptProvider, 'scriptLookup') as Map<number, ScriptFile>;
const key = ServerTriggerType.OPNPC1 | (0x2 << 8) | (npcType.id << 10);
const previousScript = lookup.get(key);
const script = new ScriptFile(0);
script.info.scriptName = '[opnpc1,talkreach_fixture]';
script.opcodes = [ScriptOpcode.PUSH_CONSTANT_STRING, ScriptOpcode.MES, ScriptOpcode.RETURN];
script.intOperands = [0, 0, 0];
script.stringOperands = ['talkreach operated', '', ''];
lookup.set(key, script);

after(() => {
    if (previousNpcType) {
        NpcType.configs[0] = previousNpcType;
    } else {
        delete NpcType.configs[0];
    }
    if (previousScript) {
        lookup.set(key, previousScript);
    } else {
        lookup.delete(key);
    }
});

let fixtureNumber = 0;
function fixture(dx: number, dz: number, clientWaypoint: boolean = true, size: number = 1) {
    const x = 3204 + fixtureNumber++ * 32;
    const z = 3204;
    for (let tx = x - 4; tx <= x + 4; tx++) {
        for (let tz = z - 4; tz <= z + 4; tz++) {
            rsmod.__set(tx, tz, 0, 0);
        }
    }
    const player = new ObservedPlayer('talkreach', 1n, 1n);
    Object.assign(player, { x, z, isActive: true, moveSpeed: MoveSpeed.WALK, moveStrategy: MoveStrategy.NAIVE });
    const npc = new Npc(0, x + dx, z + dz, size, size, EntityLifeCycle.FOREVER, 1, npcType.id, BlockWalk.NPC);
    npc.isActive = true;
    npc.moveSpeed = MoveSpeed.WALK;
    rsmod.changeNpc(npc.x, npc.z, 0, size, true);
    rsmod.changePlayerOcc(player.x, player.z, 0, 1, true);
    assert.equal(player.inOperableDistance(npc), true, 'the click begins at an operable edge');
    // Native MOVE_OPCLICK while already adjacent has one waypoint: this tile.
    if (clientWaypoint) {
        player.queueWaypoint(player.x, player.z);
    }
    assert.equal(player.setInteraction(Interaction.ENGINE, npc, ServerTriggerType.APNPC1), true);
    return { player, npc };
}

function moveNpc(npc: Npc, dx: number, dz: number): void {
    const before = { x: npc.x, z: npc.z };
    npc.queueWaypoint(npc.x + dx, npc.z + dz);
    npc.updateMovement();
    assert.deepEqual({ x: npc.x, z: npc.z }, { x: before.x + dx, z: before.z + dz });
}

function assertOperated(player: ObservedPlayer): void {
    assert.deepEqual(player.messages, ['talkreach operated']);
    assert.equal(player.target, null);
}

for (const [dx, dz] of [
    [1, 0],
    [-1, 0],
    [0, 1],
    [0, -1]
] as const) {
    test(`stationary cardinal NPC ${dx},${dz} operates without movement`, () => {
        const { player } = fixture(dx, dz);
        player.processInteraction();
        assertOperated(player);
        assert.equal(player.stepsTaken, 0);
    });

    for (const side of [-1, 1]) {
        const stepX = dz * side;
        const stepZ = dx * side;
        test(`NPC ${dx},${dz} steps perpendicular ${stepX},${stepZ}: replace consumed client endpoint`, () => {
            const { player, npc } = fixture(dx, dz);
            // World processes NPC movement after input and before player interaction.
            moveNpc(npc, stepX, stepZ);
            assert.equal(player.inOperableDistance(npc), false, 'diagonal adjacency cannot operate');
            player.processInteraction();
            assertOperated(player);
            assert.equal(player.stepsTaken, 1, 'follow the moving target to a cardinal edge');
        });
    }

    test(`NPC ${dx},${dz} moves directly away: existing repath remains valid`, () => {
        const { player, npc } = fixture(dx, dz);
        moveNpc(npc, dx, dz);
        player.processInteraction();
        assertOperated(player);
        assert.equal(player.stepsTaken, 1);
    });
}

test('OPNPC1 without a client waypoint can follow the same perpendicular step', () => {
    const { player, npc } = fixture(1, 0, false);
    moveNpc(npc, 0, 1);
    player.processInteraction();
    assertOperated(player);
    assert.equal(player.stepsTaken, 1);
});

test('a second click after the refusal can operate from the unchanged player tile', () => {
    const { player, npc } = fixture(1, 0);
    moveNpc(npc, 0, 1);
    rsmod.changeLoc(player.x + 1, player.z, 0, 1, 1, true, true);
    rsmod.changeLoc(player.x, player.z + 1, 0, 1, 1, true, true);
    const before = { x: player.x, z: player.z };
    player.processInteraction();
    assert.deepEqual(player.messages, ["I can't reach that!"]);
    assert.deepEqual({ x: player.x, z: player.z }, before);
    assert.equal(player.target, null);
    rsmod.changeLoc(player.x + 1, player.z, 0, 1, 1, true, false);
    rsmod.changeLoc(player.x, player.z + 1, 0, 1, 1, true, false);
    player.messages.length = 0;
    player.resetEntity(false);
    assert.equal(player.setInteraction(Interaction.ENGINE, npc, ServerTriggerType.APNPC1), true);
    player.processInteraction();
    assertOperated(player);
});

test('large NPC still operable at an edge does not require player movement', () => {
    const { player } = fixture(1, 0, true, 2);
    player.processInteraction();
    assertOperated(player);
    assert.equal(player.stepsTaken, 0);
});

test('a genuinely sealed target still receives the reach refusal', () => {
    const { player, npc } = fixture(1, 0);
    for (const angle of [LocAngle.WEST, LocAngle.NORTH, LocAngle.EAST, LocAngle.SOUTH]) {
        rsmod.changeWall(npc.x, npc.z, 0, angle, LocShape.WALL_STRAIGHT, false, true);
    }
    assert.equal(player.inOperableDistance(npc), false, 'the wall blocks the otherwise-adjacent edge');
    player.processInteraction();
    assert.deepEqual(player.messages, ["I can't reach that!"]);
    assert.equal(player.target, null);
});

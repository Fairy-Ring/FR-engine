import assert from 'node:assert/strict';
import { test, TestContext } from 'node:test';

// Initialize NetworkPlayer before Player through the existing World import cycle.
import '#/engine/World.js';
import LocType from '#/cache/config/LocType.js';
import NpcType from '#/cache/config/NpcType.js';
import ParamType from '#/cache/config/ParamType.js';
import { BlockWalk } from '#/engine/entity/BlockWalk.js';
import { EntityLifeCycle } from '#/engine/entity/EntityLifeCycle.js';
import { Interaction } from '#/engine/entity/Interaction.js';
import Loc from '#/engine/entity/Loc.js';
import Npc from '#/engine/entity/Npc.js';
import Player from '#/engine/entity/Player.js';
import rsmod, { LocAngle, LocShape } from '#/engine/routefinder/index.js';
import ScriptFile from '#/engine/script/ScriptFile.js';
import { ScriptOpcode } from '#/engine/script/ScriptOpcode.js';
import ScriptProvider from '#/engine/script/ScriptProvider.js';
import ScriptRunner from '#/engine/script/ScriptRunner.js';
import ScriptState from '#/engine/script/ScriptState.js';
import ServerTriggerType from '#/engine/script/ServerTriggerType.js';
import ServerGameMessage from '#/network/game/server/ServerGameMessage.js';
import MessageGame from '#/network/game/server/model/MessageGame.js';

type Kind = 'loc' | 'npc';
type Tier = 'exact' | 'category' | 'global';
type Instruction = [ScriptOpcode, number?, string?];

class ObservedPlayer extends Player {
    readonly messages: string[] = [];

    override write(message: ServerGameMessage): void {
        if (message instanceof MessageGame) this.messages.push(message.msg);
    }
}

function script(name: string, instructions: Instruction[]): ScriptFile {
    const result = new ScriptFile(0);
    result.info.scriptName = name;
    result.opcodes = instructions.map(([opcode]) => opcode);
    result.intOperands = instructions.map(([, operand]) => operand ?? 0);
    result.stringOperands = instructions.map(([, , operand]) => operand ?? '');
    return result;
}

function install(t: TestContext, trigger: ServerTriggerType, tier: Tier, type: LocType | NpcType, label: string, identity: Kind | null = null): ScriptFile {
    const lookup = Reflect.get(ScriptProvider, 'scriptLookup') as Map<number, ScriptFile>;
    const key = tier === 'exact' ? trigger | (0x2 << 8) | (type.id << 10) : tier === 'category' ? trigger | (0x1 << 8) | (type.category << 10) : trigger;
    const previous = lookup.get(key);
    const instructions: Instruction[] = [[ScriptOpcode.PUSH_CONSTANT_STRING, 0, label], [ScriptOpcode.MES]];
    if (identity === 'loc') instructions.push([ScriptOpcode.LOC_TYPE], [ScriptOpcode.TOSTRING], [ScriptOpcode.MES]);
    if (identity === 'npc') instructions.push([ScriptOpcode.PUSH_CONSTANT_INT, 0], [ScriptOpcode.NPC_PARAM], [ScriptOpcode.TOSTRING], [ScriptOpcode.MES]);
    instructions.push([ScriptOpcode.RETURN]);
    const result = script(`[${ServerTriggerType[trigger].toLowerCase()},${label}]`, instructions);
    lookup.set(key, result);
    t.after(() => {
        if (previous) lookup.set(key, previous);
        else lookup.delete(key);
    });
    return result;
}

let serial = 0;
function fixture(t: TestContext, kind: Kind, operation: number | 'U' | 'T' = 1, multi = true) {
    const Type = kind === 'loc' ? LocType : NpcType;
    const parent = new Type(0);
    const child = new Type(1);
    parent.category = 10;
    child.category = 11;
    parent.op = ['Open', 'Hidden', 'Third', 'Fourth', 'Fifth'];
    child.op = ['Talk-to', 'Smash-ice', 'Third', 'Fourth', 'Fifth'];
    parent.params.set(0, 71);
    child.params.set(0, 17);
    if (multi) {
        parent.multivarp = 0;
        if (parent instanceof LocType) parent.multiloc = [child.id];
        else parent.multinpc = [child.id];
    }
    for (const type of [parent, child]) {
        const previous = Type.configs[type.id];
        Reflect.set(Type.configs, type.id, type);
        t.after(() => {
            if (previous) Reflect.set(Type.configs, type.id, previous);
            else Reflect.deleteProperty(Type.configs, type.id);
        });
    }
    const params = Reflect.get(ParamType, 'configs') as ParamType[];
    const previousParam = params[0];
    params[0] = new ParamType(0);
    t.after(() => {
        if (previousParam) params[0] = previousParam;
        else Reflect.deleteProperty(params, 0);
    });
    const x = 3204 + serial++ * 8;
    const z = 6404;
    for (let tx = x - 2; tx <= x + 3; tx++) {
        for (let tz = z - 2; tz <= z + 2; tz++) rsmod.__set(tx, tz, 0, 0);
    }
    const player = new ObservedPlayer('multiformtest', 1n, 1n);
    Object.assign(player, { x, z, isActive: true });
    player.vars.fill(0);
    const target = kind === 'loc' ? new Loc(0, x + 1, z, 1, 1, EntityLifeCycle.FOREVER, parent.id, LocShape.CENTREPIECE_STRAIGHT, LocAngle.WEST) : new Npc(0, x + 1, z, 1, 1, EntityLifeCycle.FOREVER, 1, parent.id, BlockWalk.NONE);
    target.isActive = true;
    const ap = ServerTriggerType[`AP${kind.toUpperCase()}${operation}` as keyof typeof ServerTriggerType] as ServerTriggerType;
    assert.equal(player.setInteraction(Interaction.ENGINE, target, ap, operation === 'T' ? 300 : -1), true);
    assert.equal(player.inOperableDistance(target), true);
    return { player, target, parent, child, ap, op: ap + 7 };
}

function interact(player: ObservedPlayer): void {
    for (let tick = 0; tick < 3; tick++) {
        if (player.tryInteract(true)) return;
    }
    assert.fail('interaction did not execute a script or the default response');
}

for (const kind of ['loc', 'npc'] as const) {
    for (const operation of [1, 2, 3, 4, 5, 'U'] as const) {
        for (const tier of ['exact', 'category', 'global'] as const) {
            test(`${kind} ${operation}: child ${tier} keeps both parent phases out`, t => {
                const { player, parent, child, ap, op } = fixture(t, kind, operation);
                const chosen = install(t, op, tier, child, 'child');
                install(t, op, 'exact', parent, 'parent-op');
                install(t, ap, 'exact', parent, 'parent-ap');
                assert.equal(player.getOpTrigger(), chosen);
                assert.equal(player.getApTrigger(), null);
                interact(player);
                assert.deepEqual(player.messages, ['child']);
            });
        }

        test(`${kind} ${operation}: child AP alone excludes parent OP`, t => {
            const { player, parent, child, ap, op } = fixture(t, kind, operation);
            const chosen = install(t, ap, 'exact', child, 'child-ap');
            install(t, op, 'exact', parent, 'parent-op');
            assert.equal(player.getOpTrigger(), null);
            assert.equal(player.getApTrigger(), chosen);
            interact(player);
            assert.deepEqual(player.messages, ['child-ap']);
        });

        for (const tier of ['exact', 'category'] as const) {
            test(`${kind} ${operation}: empty child pair uses parent ${tier} and original identity`, t => {
                const { player, target, parent, ap, op } = fixture(t, kind, operation);
                const chosen = install(t, op, tier, parent, 'parent', kind);
                const approach = install(t, ap, tier, parent, 'parent-ap');
                if (tier === 'exact') {
                    install(t, op, 'category', parent, 'lower-priority-parent');
                    install(t, ap, 'category', parent, 'lower-priority-parent-ap');
                }
                assert.equal(player.getOpTrigger(), chosen);
                assert.equal(player.getApTrigger(), approach);
                assert.equal(player.target, target);
                assert.equal(player.targetSubject.type, parent.id);
                interact(player);
                assert.deepEqual(player.messages, ['parent', String(kind === 'loc' ? parent.id : 71)]);
                assert.equal(target.type, parent.id);
            });
        }

        test(`${kind} ${operation}: empty child and parent pairs retain the default message`, t => {
            const { player } = fixture(t, kind, operation);
            assert.equal(player.getOpTrigger(), null);
            assert.equal(player.getApTrigger(), null);
            interact(player);
            assert.equal(player.messages.at(-1), 'Nothing interesting happens.');
        });
    }

    test(`${kind}: non-multi keeps exact, category, global and empty dispatch`, t => {
        const { player, parent, ap, op } = fixture(t, kind, 1, false);
        const exact = install(t, op, 'exact', parent, 'exact');
        install(t, op, 'category', parent, 'category');
        install(t, op, 'global', parent, 'global');
        assert.equal(player.getOpTrigger(), exact);
        assert.equal(player.getApTrigger(), null);
        const lookup = Reflect.get(ScriptProvider, 'scriptLookup') as Map<number, ScriptFile>;
        lookup.delete(op | (0x2 << 8) | (parent.id << 10));
        assert.equal(player.getOpTrigger()?.name, '[op' + kind + '1,category]');
        lookup.delete(op | (0x1 << 8) | (parent.category << 10));
        assert.equal(player.getOpTrigger()?.name, '[op' + kind + '1,global]');
        lookup.delete(op);
        assert.equal(player.getOpTrigger(), null);
        assert.equal(player.getApTrigger(), null);
        assert.equal(ap + 7, op);
    });

    for (const operation of [1, 'T'] as const) {
        test(`${kind} ${operation}: a missing resolved config stays null before any lookup`, t => {
            const { player, parent, child, ap, op } = fixture(t, kind, operation);
            const Type = kind === 'loc' ? LocType : NpcType;
            Reflect.deleteProperty(Type.configs, child.id);
            assert.equal(Type.get(child.id), undefined);
            install(t, op, 'global', parent, 'global-op');
            install(t, ap, 'global', parent, 'global-ap');
            install(t, op, 'exact', parent, 'parent-op');
            install(t, ap, 'exact', parent, 'parent-ap');
            if (operation === 'T') {
                install(t, op, 'exact', new LocType(300), 'component');
                install(t, ap, 'exact', new LocType(300), 'component-ap');
            }
            assert.equal(player.getOpTrigger(), null);
            assert.equal(player.getApTrigger(), null);
        });
    }

    test(`${kind}: spell component exact remains ahead of both entity categories`, t => {
        const { player, parent, child, ap, op } = fixture(t, kind, 'T');
        const component = new LocType(300);
        const chosen = install(t, op, 'exact', component, 'component');
        install(t, op, 'category', child, 'child-category');
        install(t, ap, 'category', parent, 'parent-ap');
        assert.equal(player.getOpTrigger(), chosen);
        assert.equal(player.getApTrigger(), null);
        interact(player);
        assert.deepEqual(player.messages, ['component']);
    });

    test(`${kind}: empty spell child pair falls back to parent category, never parent exact`, t => {
        const { player, parent, ap, op } = fixture(t, kind, 'T');
        install(t, op, 'exact', parent, 'wrong-parent-exact');
        const chosen = install(t, ap, 'category', parent, 'parent-category');
        assert.equal(player.getOpTrigger(), null);
        assert.equal(player.getApTrigger(), chosen);
        interact(player);
        assert.deepEqual(player.messages, ['parent-category']);
    });

    test(`${kind}: p_op${kind} uses fallback without replacing the active parent`, t => {
        const { player, target, parent, op } = fixture(t, kind);
        const chosen = install(t, op, 'exact', parent, 'script-origin', kind);
        player.target = null;
        const origin = script('[proc,origin]', [[ScriptOpcode.PUSH_CONSTANT_INT, 1], [kind === 'loc' ? ScriptOpcode.P_OPLOC : ScriptOpcode.P_OPNPC], [ScriptOpcode.RETURN]]);
        const state = ScriptRunner.init(origin, player, target);
        player.executeScript(state, true);
        assert.equal(state.execution, ScriptState.FINISHED);
        assert.equal(player.target, target);
        assert.equal(player.getOpTrigger(), chosen);
        interact(player);
        assert.deepEqual(player.messages, ['script-origin', String(kind === 'loc' ? parent.id : 71)]);
    });
}

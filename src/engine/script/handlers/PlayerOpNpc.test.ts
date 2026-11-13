import assert from 'node:assert/strict';
import { test, TestContext } from 'node:test';

import NpcType from '#/cache/config/NpcType.js';
import VarBitType from '#/cache/config/VarBitType.js';
import VarPlayerType from '#/cache/config/VarPlayerType.js';
import World from '#/engine/World.js';
import { BlockWalk } from '#/engine/entity/BlockWalk.js';
import { EntityLifeCycle } from '#/engine/entity/EntityLifeCycle.js';
import { Interaction } from '#/engine/entity/Interaction.js';
import Npc from '#/engine/entity/Npc.js';
import { NetworkPlayer } from '#/engine/entity/NetworkPlayer.js';
import Player from '#/engine/entity/Player.js';
import ScriptFile from '#/engine/script/ScriptFile.js';
import { ScriptOpcode } from '#/engine/script/ScriptOpcode.js';
import ScriptState from '#/engine/script/ScriptState.js';
import ServerTriggerType from '#/engine/script/ServerTriggerType.js';
import PlayerOps from '#/engine/script/handlers/PlayerOps.js';
import OpNpcHandler from '#/network/game/client/handler/OpNpcHandler.js';
import OpNpc from '#/network/game/client/model/OpNpc.js';
import * as rsbuf from '#/network/rsbuf/index.js';

function fixture(t: TestContext) {
    const configs = NpcType.configs;
    const base = new NpcType(100);
    const visible = new NpcType(101);
    const other = new NpcType(102);
    base.multivarbit = 0;
    base.multinpc = [visible.id, other.id, -1];
    visible.op = ['Talk-to', 'Smash', null, 'Inspect', null];
    other.op = [null, null, 'Trade', null, 'Use'];
    NpcType.configs = [];
    for (const type of [base, visible, other]) NpcType.configs[type.id] = type;

    const varp = new VarPlayerType(0);
    const varbit = new VarBitType(0);
    varbit.basevar = 0;
    varbit.startbit = 1;
    varbit.endbit = 3;
    const getVar = VarPlayerType.get;
    const getVarBit = VarBitType.get;
    t.mock.method(VarPlayerType, 'get', (id: number) => id === 0 ? varp : getVar(id));
    t.mock.method(VarBitType, 'get', (id: number) => id === 0 ? varbit : getVarBit(id));

    const player = new Player('popnpc', 1n, 1n);
    player.slot = 1;
    player.vars = new Int32Array(1);
    t.mock.method(player, 'write', () => {});
    const stop = t.mock.method(player, 'stopAction');
    const interact = t.mock.method(player, 'setInteraction');
    const npc = new Npc(0, 8, 0, 1, 1, EntityLifeCycle.FOREVER, 1, base.id, BlockWalk.NONE);
    npc.isActive = true;
    t.mock.method(World, 'getNpc', (slot: number) => slot === npc.nid ? npc : null);

    t.after(() => {
        rsbuf.removePlayer(player.slot);
        rsbuf.removeNpc(npc.nid);
        NpcType.configs = configs;
    });
    rsbuf.addPlayer(player.slot);
    rsbuf.addNpc(npc.nid, npc.type);
    rsbuf.computeNpc(8, 0, 0, npc.nid, npc.type, false, false, -1, -1, true, 0, -1, -1, -1, -1, -1, 0, 0, 0, 0, 1, 1, -1, 0, null, -1, 0, 0);
    rsbuf.npcInfo(0, player.slot, 0, 0, false);
    assert.equal(rsbuf.hasNpc(player.slot, npc.nid), true);

    function invoke(op: number, operand = 0, active = player) {
        const script = new ScriptFile(-1);
        script.intOperands = [operand];
        const state = new ScriptState(script);
        state.pc = 0;
        state.activePlayer = active;
        state.activeNpc = npc;
        state.pushInt(op);
        PlayerOps[ScriptOpcode.P_OPNPC](state);
    }
    return { base, visible, other, player, npc, stop, interact, invoke };
}

test('p_opnpc rearms an option on the active player multi form, not the empty base', t => {
    const { player, npc, stop, interact, invoke } = fixture(t);
    invoke(2);
    assert.equal(player.target === npc, true);
    assert.equal(player.targetOp, ServerTriggerType.APNPC2);
    assert.equal(stop.mock.calls.length, 1);
    assert.deepEqual(interact.mock.calls[0].arguments, [Interaction.SCRIPT, npc, ServerTriggerType.APNPC2]);
});

test('p_opnpc does not stop or replace an interaction when the selected form lacks the option', t => {
    const { player, npc, stop, interact, invoke } = fixture(t);
    player.setInteraction(Interaction.ENGINE, npc, ServerTriggerType.APNPC1);
    interact.mock.resetCalls();
    for (const value of [1, 2, 3, 7]) {
        player.vars[0] = value << 1;
        invoke(2);
        assert.equal(player.target === npc, true, `varbit state ${value}`);
        assert.equal(player.targetOp, ServerTriggerType.APNPC1, `varbit state ${value}`);
    }
    assert.equal(stop.mock.calls.length, 0);
    assert.equal(interact.mock.calls.length, 0);
});

test('p_opnpc uses the secondary active player and its varbit', t => {
    const { player, npc, invoke } = fixture(t);
    player.vars[0] = 1 << 1;
    const secondary = new Player('popnpc2', 2n, 2n);
    secondary.vars = new Int32Array(1);
    t.mock.method(secondary, 'write', () => {});
    invoke(2, 1, secondary);
    assert.equal(secondary.target === npc, true);
    assert.equal(player.target, null);
});

test('p_opnpc preserves plain NPC options, hidden script options and invalid operation errors', t => {
    const { base, player, npc, stop, invoke } = fixture(t);
    base.multivarbit = -1;
    for (const ops of [null, [null, null, null, null, null], ['Talk-to', 'Attack', null, null, null], [null, 'hidden', null, null, null]]) {
        base.op = ops;
        player.clearInteraction();
        stop.mock.resetCalls();
        invoke(2);
        assert.equal(player.target === npc, Boolean(ops?.[1]));
        assert.equal(stop.mock.calls.length, ops?.[1] ? 1 : 0);
    }
    for (const op of [0, 6]) assert.throws(() => invoke(op), /Invalid opnpc/);
});

test('p_opnpc and the real click handler make the same decision for every multi state and option', t => {
    const { base, player, npc, stop, interact, invoke } = fixture(t);
    const click = new OpNpcHandler();
    for (const source of ['varbit', 'varp'] as const) {
        base.multivarp = source === 'varp' ? 0 : -1;
        for (const fallback of [null, ['Fallback', null, null, null, null]]) {
            base.op = fallback;
            for (const value of [-1, 0, 1, 2, 3, 7]) {
                if (source === 'varbit' && value < 0) continue;
                player.vars[0] = source === 'varbit' ? value << 1 : value;
                for (let op = 1; op <= 5; op++) {
                    player.clearInteraction();
                    const accepted = click.handle(new OpNpc(op, npc.nid), player as NetworkPlayer);
                    assert.equal(player.target === npc, accepted);
                    player.clearInteraction();
                    stop.mock.resetCalls();
                    interact.mock.resetCalls();
                    invoke(op);
                    const context = `${source}=${value}, op=${op}, fallback=${fallback !== null}`;
                    assert.equal(player.target === npc, accepted, context);
                    assert.equal(stop.mock.calls.length, accepted ? 1 : 0, context);
                    if (accepted) assert.deepEqual(interact.mock.calls[0].arguments, [Interaction.SCRIPT, npc, ServerTriggerType.APNPC1 + op - 1], context);
                }
            }
        }
    }
});

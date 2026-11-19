import assert from 'node:assert/strict';
import { test, TestContext } from 'node:test';

import NpcType from '#/cache/config/NpcType.js';
import VarBitType from '#/cache/config/VarBitType.js';
import VarPlayerType from '#/cache/config/VarPlayerType.js';
import '#/engine/World.js';
import { BlockWalk } from '#/engine/entity/BlockWalk.js';
import { EntityLifeCycle } from '#/engine/entity/EntityLifeCycle.js';
import Npc from '#/engine/entity/Npc.js';
import Player from '#/engine/entity/Player.js';
import ScriptFile from '#/engine/script/ScriptFile.js';
import { ScriptOpcode } from '#/engine/script/ScriptOpcode.js';
import ScriptState from '#/engine/script/ScriptState.js';
import NpcOps from '#/engine/script/handlers/NpcOps.js';

function fixture(t: TestContext, source: 'varp' | 'varbit' = 'varp') {
    const configs = NpcType.configs;
    const base = new NpcType(100);
    const attackable = new NpcType(101);
    const peaceful = new NpcType(102);
    base.multinpc = [attackable.id, peaceful.id, -1];
    base.multivarp = source === 'varp' ? 0 : -1;
    base.multivarbit = source === 'varbit' ? 0 : -1;
    attackable.op = ['Talk-to', 'Attack', null, null, null];
    peaceful.op = ['Talk-to', null, null, null, null];
    NpcType.configs = [];
    for (const type of [base, attackable, peaceful]) NpcType.configs[type.id] = type;
    t.after(() => { NpcType.configs = configs; });

    const varp = new VarPlayerType(0);
    const varbit = new VarBitType(0);
    varbit.basevar = 0;
    varbit.startbit = 1;
    varbit.endbit = 3;
    const getVar = VarPlayerType.get;
    const getVarBit = VarBitType.get;
    t.mock.method(VarPlayerType, 'get', (id: number) => id === 0 ? varp : getVar(id));
    t.mock.method(VarBitType, 'get', (id: number) => id === 0 ? varbit : getVarBit(id));

    function player(value: number) {
        const player = new Player('hasop', 1n, 1n);
        player.vars = Int32Array.of(source === 'varp' ? value : value << 1);
        return player;
    }
    const npc = new Npc(0, 8, 0, 1, 1, EntityLifeCycle.FOREVER, 1, base.id, BlockWalk.NONE);

    function invoke(active: Player | null, op = 2, operand = 0, secondary: Player | null = null): number {
        const script = new ScriptFile(-1);
        script.intOperands = [operand];
        const state = new ScriptState(script);
        state.pc = 0;
        if (active) state.activePlayer = active;
        if (secondary) {
            state._activePlayer = active;
            state._activePlayer2 = secondary;
        }
        state.activeNpc = npc;
        state.pushInt(op);
        NpcOps[ScriptOpcode.NPC_HASOP](state);
        return state.popInt();
    }
    return { base, player, invoke };
}

for (const source of ['varp', 'varbit'] as const) {
    test(`npc_hasop uses the ${source} form seen by each active player`, t => {
        const { player, invoke } = fixture(t, source);
        const attacker = player(0);
        const observer = player(1);
        assert.equal(invoke(attacker), 1, 'the visible Attack option is not lost on the empty base');
        assert.equal(invoke(observer), 0, 'another player sees a form without Attack');
        assert.equal(invoke(attacker), 1, 'the shared NPC does not retain the other player\'s form');
        assert.equal(invoke(observer, 1), 1, 'other visible options remain available');
    });

    test(`npc_hasop preserves the existing resolver fallback for hidden and out-of-range ${source} forms`, t => {
        const { base, player, invoke } = fixture(t, source);
        for (const value of [2, 3, 7]) {
            assert.equal(invoke(player(value)), 0, `empty base fallback for state ${value}`);
        }
        base.op = [null, 'Attack', null, null, null];
        assert.equal(invoke(player(2)), 1, 'a hidden form retains the existing base fallback policy');
    });
}

test('npc_hasop uses the secondary player when no primary player is active', t => {
    const { player, invoke } = fixture(t);
    assert.equal(invoke(player(0), 2, 1), 1);
    assert.equal(invoke(player(1), 2, 1), 0);
});

test('npc_hasop prefers the primary player when both player pointers are active', t => {
    const { player, invoke } = fixture(t);
    for (const operand of [0, 1]) {
        assert.equal(invoke(player(0), 2, operand, player(1)), 1, 'primary sees Attack');
        assert.equal(invoke(player(1), 2, operand, player(0)), 0, 'secondary Attack does not override primary');
    }
});

test('npc_hasop leaves plain NPC operations unchanged', t => {
    const { base, player, invoke } = fixture(t);
    base.multinpc = [];
    for (const ops of [null, [null, null, null, null, null], ['Talk-to', 'Attack', null, null, null]]) {
        base.op = ops;
        assert.equal(invoke(player(0)), ops?.[1] ? 1 : 0);
        assert.equal(invoke(player(1)), ops?.[1] ? 1 : 0);
    }
});

test('npc_hasop without an active player uses only the base operations', t => {
    const { base, invoke } = fixture(t);
    assert.equal(invoke(null), 0, 'no player means no visible-form selector');
    base.op = [null, 'Attack', null, null, null];
    assert.equal(invoke(null), 1);
    assert.equal(invoke(null, 2, 1), 1, 'the secondary NPC pointer also retains base behavior');
});

import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';

import NpcType from '#/cache/config/NpcType.js';
import '#/engine/World.js';
import Player from '#/engine/entity/Player.js';
import ScriptFile from '#/engine/script/ScriptFile.js';
import { ScriptOpcode, ScriptOpcodeMap, ScriptOpcodeNameMap } from '#/engine/script/ScriptOpcode.js';
import ScriptOpcodePointers from '#/engine/script/ScriptOpcodePointers.js';
import ScriptPointer from '#/engine/script/ScriptPointer.js';
import ScriptState from '#/engine/script/ScriptState.js';
import PlayerOps from '#/engine/script/handlers/PlayerOps.js';

function stateFor(operand: number): ScriptState {
    const script = new ScriptFile(-1);
    script.intOperands = [operand];
    const state = new ScriptState(script);
    state.pc = 0;
    return state;
}

test('current-form command is typed, append-only and preserves all existing name/number pairs', () => {
    const declaration = readFileSync(new URL('../../../../../content/scripts/engine.rs2', import.meta.url), 'utf8');
    assert.match(declaration, /^\[command,p_gettransmogrify\]\(\)\(npc\)$/m);
    assert.equal(ScriptOpcode.P_GETTRANSMOGRIFY, 2142);
    assert.equal(ScriptOpcode.P_TEMPRUN, 2141);
    assert.equal(ScriptOpcode.P_TRANSMOGRIFY, 2094);
    assert.equal(ScriptOpcode.NPC_ADD, 2500);
    assert.equal(ScriptOpcodeMap.get('P_GETTRANSMOGRIFY'), 2142);
    assert.equal(ScriptOpcodeNameMap.get(2142), 'P_GETTRANSMOGRIFY');
    const existing = [...ScriptOpcodeMap].filter(([name]) => name !== 'P_GETTRANSMOGRIFY');
    assert.equal(existing.length, 417);
    // Snapshot of the complete published d388cce3 command name/number registration.
    assert.equal(createHash('sha256').update(JSON.stringify(existing)).digest('hex'), '6a6a6b102acb01791cca7252985c4dd3046872b22d2ad313ce112f57a8563566');
    assert.deepEqual(
        [...ScriptOpcodeMap].filter(([, number]) => number === 2142),
        [['P_GETTRANSMOGRIFY', 2142]]
    );
});

test('current-form read admits ordinary primary and secondary pointers, without protected access', () => {
    assert.deepEqual(ScriptOpcodePointers[ScriptOpcode.P_GETTRANSMOGRIFY], {
        require: ['active_player'],
        require2: ['active_player2']
    });
    assert.deepEqual(ScriptOpcodePointers[ScriptOpcode.P_GETTRANSMOGRIFY], ScriptOpcodePointers[ScriptOpcode.STAT_BASE]);
    for (const operand of [0, 1]) {
        const state = stateFor(operand);
        state.activePlayer = Object.freeze({ npcId: 1480 + operand }) as Player;
        state.pointerAdd(operand === 0 ? ScriptPointer.ActivePlayer : ScriptPointer.ActivePlayer2);
        assert.equal(state.pointerGet(operand === 0 ? ScriptPointer.ProtectedActivePlayer : ScriptPointer.ProtectedActivePlayer2), false);
        PlayerOps[ScriptOpcode.P_GETTRANSMOGRIFY](state);
        assert.equal(state.popInt(), 1480 + operand);
        assert.throws(() => PlayerOps[ScriptOpcode.P_GETTRANSMOGRIFY](stateFor(operand)), /null active_player/);
    }
});

test('setter-to-getter returns each ninja and human null without writing player state', () => {
    const previousConfigs = NpcType.configs;
    NpcType.configs = new Array<NpcType>(1482);
    try {
        for (const operand of [0, 1]) {
            const player = { npcId: -1 };
            const state = stateFor(operand);
            state.activePlayer = player as Player;
            for (const form of [1480, 1481, -1]) {
                state.pushInt(form);
                PlayerOps[ScriptOpcode.P_TRANSMOGRIFY](state);
                assert.equal(player.npcId, form);
                const writes: PropertyKey[] = [];
                state.activePlayer = new Proxy(player, {
                    set: (_target, key) => {
                        writes.push(key);
                        throw new Error('read attempted a state write');
                    },
                    defineProperty: () => {
                        throw new Error('read attempted to define state');
                    },
                    deleteProperty: () => {
                        throw new Error('read attempted to delete state');
                    }
                }) as Player;
                const pointers = [ScriptPointer.ActivePlayer, ScriptPointer.ActivePlayer2, ScriptPointer.ProtectedActivePlayer, ScriptPointer.ProtectedActivePlayer2].map(pointer => state.pointerGet(pointer));
                PlayerOps[ScriptOpcode.P_GETTRANSMOGRIFY](state);
                assert.equal(state.popInt(), form);
                assert.equal(state.isp, 0);
                assert.deepEqual(
                    [ScriptPointer.ActivePlayer, ScriptPointer.ActivePlayer2, ScriptPointer.ProtectedActivePlayer, ScriptPointer.ProtectedActivePlayer2].map(pointer => state.pointerGet(pointer)),
                    pointers
                );
                assert.deepEqual(writes, []);
                assert.deepEqual(player, { npcId: form });
                state.activePlayer = player as Player;
            }
        }
    } finally {
        NpcType.configs = previousConfigs;
    }
});

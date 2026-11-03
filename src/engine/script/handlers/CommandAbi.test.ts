import assert from 'node:assert/strict';

import LocType from '#/cache/config/LocType.js';
import World from '#/engine/World.js';
import { EntityLifeCycle } from '#/engine/entity/EntityLifeCycle.js';
import Loc from '#/engine/entity/Loc.js';
import { ScriptOpcode, ScriptOpcodeMap } from '#/engine/script/ScriptOpcode.js';
import ScriptState from '#/engine/script/ScriptState.js';
import PlayerOps from '#/engine/script/handlers/PlayerOps.js';
import ServerOps from '#/engine/script/handlers/ServerOps.js';

// Command names the content port relies on.
assert.equal(ScriptOpcodeMap.get('IF_ADDRESUMEBUTTON'), ScriptOpcode.IF_ADDRESUMEBUTTON);
assert.equal(ScriptOpcodeMap.has('IF_SETRESUMEBUTTONS'), false);
assert.equal(ScriptOpcodeMap.has('SETSKINCOLOUR'), false);
assert.equal(ScriptOpcodeMap.get('SETIDKCOLOUR'), ScriptOpcode.SETIDKCOLOUR);

function stateWith(ints: number[], activePlayer: object): ScriptState {
    const queue = [...ints];
    return {
        activePlayer,
        popInt: () => queue.shift(),
        popInts: (n: number) => queue.splice(0, n)
    } as unknown as ScriptState;
}

// if_addresumebutton appends one button per call.
{
    const player = { resumeButtons: [] as number[] };
    const handler = PlayerOps[ScriptOpcode.IF_ADDRESUMEBUTTON];
    handler(stateWith([7425], player));
    handler(stateWith([7426], player));
    assert.deepEqual(player.resumeButtons, [7425, 7426]);
}

// setidkcolour(slot, colour) writes the colour into the slot, and rejects a negative slot.
{
    const player = { colors: [0, 0, 0, 0, 0] };
    PlayerOps[ScriptOpcode.SETIDKCOLOUR](stateWith([4, 6], player));
    assert.deepEqual(player.colors, [0, 0, 0, 0, 6]);
    assert.throws(() => PlayerOps[ScriptOpcode.SETIDKCOLOUR](stateWith([-1, 6], player)), /Invalid idk slot/);
}

// map_loc probes the south and west neighbour zones with getZoneIfExists and never creates a zone.
{
    const previousConfigs = LocType.configs;
    const bigType = new LocType(300);
    bigType.active = 1;
    LocType.configs = [];
    LocType.configs[300] = bigType;

    const bigLoc = new Loc(0, 3199, 3199, 2, 2, EntityLifeCycle.FOREVER, 300, 10, 0);
    bigLoc.isActive = true;

    const originalIfExists = World.gameMap.getZoneIfExists;
    const originalGetZone = World.gameMap.getZone;
    const probed: string[] = [];
    World.gameMap.getZoneIfExists = ((x: number, z: number, level: number) => {
        probed.push(`${x},${z},${level}`);
        if (x === 3192 && z === 3192) {
            return {
                *getAllLocsSafe() {
                    yield bigLoc;
                },
                *getAllLocsUnsafe() {
                    yield bigLoc;
                }
            };
        }
        return undefined;
    }) as unknown as typeof World.gameMap.getZoneIfExists;
    World.gameMap.getZone = (() => {
        throw new Error('map_loc must not create zones');
    }) as typeof World.gameMap.getZone;

    try {
        const pushed: number[] = [];
        const state = {
            popInt: () => (3 << 28) | 0, // overwritten below
            pushInt: (v: number) => pushed.push(v)
        };
        // CoordGrid packs level in bits 28-29, x in bits 14-27, z in bits 0-13.
        const coord = (0 << 28) | (3200 << 14) | 3200;
        state.popInt = () => coord;
        ServerOps[ScriptOpcode.MAP_LOC](state as unknown as ScriptState);
        assert.deepEqual(pushed, [1]);
        assert.deepEqual(probed, ['3192,3192,0']);

        pushed.length = 0;
        probed.length = 0;
        ServerOps[ScriptOpcode.MAP_LOCADDUNSAFE](state as unknown as ScriptState);
        assert.deepEqual(pushed, [1]);

        // a coordinate the big loc does not cover reports 0 after probing all four neighbour zones that exist
        pushed.length = 0;
        probed.length = 0;
        state.popInt = () => (0 << 28) | (3203 << 14) | 3203;
        ServerOps[ScriptOpcode.MAP_LOC](state as unknown as ScriptState);
        assert.deepEqual(pushed, [0]);
        assert.equal(probed.length, 4);
    } finally {
        World.gameMap.getZoneIfExists = originalIfExists;
        World.gameMap.getZone = originalGetZone;
        LocType.configs = previousConfigs;
    }
}

console.log('RuneScript command ABI handlers ok');
process.exit(0);

import assert from 'node:assert/strict';

import World from '#/engine/World.js';
import { CoordGrid } from '#/engine/CoordGrid.js';
import Player from '#/engine/entity/Player.js';
import ScriptProvider from '#/engine/script/ScriptProvider.js';
import SetMultiway from '#/network/game/server/model/SetMultiway.js';

const player = Object.create(Player.prototype) as Player;
const queued: string[] = [];
const writes: unknown[] = [];
let multiCoord = -1;

Object.assign(player, {
    x: 39 * 64 + 8 * 3 + 1,
    z: 60 * 64 + 8 * 3 + 1,
    level: 0,
    lastMapZone: -1,
    lastZone: -1,
    buildArea: { rebuildZones: () => { throw new Error('trigger path must not rebuild zones'); } },
    enqueueScript: (script: { info: { scriptName: string } }) => queued.push(script.info.scriptName),
    write: (message: unknown) => writes.push(message)
});

const originalGetByName = ScriptProvider.getByName;
const originalGameMap = World.gameMap;
ScriptProvider.getByName = ((name: string) => ({ info: { scriptName: name } })) as typeof ScriptProvider.getByName;
Object.defineProperty(World, 'gameMap', {
    configurable: true,
    value: { isMulti: (coord: number) => coord === multiCoord }
});

try {
    const queue = (previousX: number, previousZ: number, previousLevel: number, initialLogin: boolean) =>
        (player as unknown as { queueZoneTransitionTriggers: (...args: [number, number, number, boolean]) => void }).queueZoneTransitionTriggers(previousX, previousZ, previousLevel, initialLogin);

    queue(player.x, player.z, player.level, true);
    assert.deepEqual(queued, ['[mapzone,0_39_60]', '[zone,0_39_60_24_24]']);
    assert.notEqual(player.lastMapZone, -1);
    assert.notEqual(player.lastZone, -1);

    queued.length = 0;
    (Player.prototype as unknown as { onTileUpdated: (x: number, z: number, level: number) => void }).onTileUpdated.call(player, player.x, player.z, player.level);
    assert.deepEqual(queued, [], 'same packed location must not enqueue duplicate triggers');

    const previousX = player.x;
    const previousZ = player.z;
    player.x += 8;
    queued.length = 0;
    (Player.prototype as unknown as { onTileUpdated: (x: number, z: number, level: number) => void }).onTileUpdated.call(player, previousX, previousZ, player.level);
    assert.deepEqual(queued, ['[zoneexit,0_39_60_24_24]', '[zone,0_39_60_32_24]']);

    queued.length = 0;
    const mapPreviousX = player.x;
    player.x = 40 * 64 + 1;
    (Player.prototype as unknown as { onTileUpdated: (x: number, z: number, level: number) => void }).onTileUpdated.call(player, mapPreviousX, player.z, player.level);
    assert.deepEqual(queued, [
        '[mapzoneexit,0_39_60]',
        '[mapzone,0_40_60]',
        '[zoneexit,0_39_60_32_24]',
        '[zone,0_40_60_0_24]'
    ]);

    queued.length = 0;
    const levelPrevious = player.level;
    player.level = 1;
    multiCoord = CoordGrid.packCoord(player.level, (player.x >> 3) << 3, (player.z >> 3) << 3);
    (Player.prototype as unknown as { onTileUpdated: (x: number, z: number, level: number) => void }).onTileUpdated.call(player, player.x, player.z, levelPrevious);
    assert.deepEqual(queued, ['[zoneexit,0_40_60_0_24]', '[zone,1_40_60_0_24]']);
    assert.equal(writes.filter(message => message instanceof SetMultiway).length, 1);
    assert.equal((writes.find(message => message instanceof SetMultiway) as SetMultiway).hidden, true);
} finally {
    ScriptProvider.getByName = originalGetByName;
    Object.defineProperty(World, 'gameMap', { configurable: true, value: originalGameMap });
}

console.log('Player zone trigger behavior ok');
process.exit(0);

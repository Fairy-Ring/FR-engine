import NpcType from '#/cache/config/NpcType.js';
import type Player from '#/engine/entity/Player.js';

export default function resolveNpcType(type: NpcType, player: Player): NpcType {
    if (type.multivarp !== -1) {
        const state = player.getVar(type.multivarp) as number;
        if (state >= 0 && state < type.multinpc.length && type.multinpc[state] !== -1) {
            return NpcType.get(type.multinpc[state]);
        }
    } else if (type.multivarbit !== -1) {
        const state = player.getVarBit(type.multivarbit);
        if (state >= 0 && state < type.multinpc.length && type.multinpc[state] !== -1) {
            return NpcType.get(type.multinpc[state]);
        }
    }
    return type;
}

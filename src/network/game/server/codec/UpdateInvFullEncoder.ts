import Component from '#/cache/config/Component.js';
import Packet from '#/io/Packet.js';
import ServerGameMessageEncoder from '#/network/game/server/ServerGameMessageEncoder.js';
import ServerGameProt from '#/network/game/server/ServerGameProt.js';
import UpdateInvFull from '#/network/game/server/model/UpdateInvFull.js';

export default class UpdateInvFullEncoder extends ServerGameMessageEncoder<UpdateInvFull> {
    prot = ServerGameProt.UPDATE_INV_FULL;

    encode(buf: Packet, message: UpdateInvFull): void {
        const { component, inv } = message;

        const comType = Component.get(component);
        const size = Math.min(inv.capacity, comType.width * comType.height);

        // only send up to the last slot in use (anything beyond is cleared by the client)
        let max = 0;
        for (let slot = 0; slot < size; slot++) {
            if (inv.get(slot)) {
                max = slot + 1;
            }
        }

        buf.p2(component);
        buf.p2(max);
        for (let slot = 0; slot < max; slot++) {
            const obj = inv.get(slot);

            if (obj) {
                buf.p2_alt3(obj.id + 1);

                if (obj.count >= 255) {
                    buf.p1_alt2(255);
                    buf.p4_alt1(obj.count);
                } else {
                    buf.p1_alt2(obj.count);
                }
            } else {
                buf.p2_alt3(0);
                buf.p1_alt2(0);
            }
        }
    }

    test(message: UpdateInvFull): number {
        const { component, inv } = message;

        const comType = Component.get(component);
        const size = Math.min(inv.capacity, comType.width * comType.height);

        // same max as encode(): last used slot + 1
        let max = 0;
        for (let slot = 0; slot < size; slot++) {
            if (inv.get(slot)) {
                max = slot + 1;
            }
        }

        let length: number = 0;
        length += 4; // p2 component + p2 count
        for (let slot = 0; slot < max; slot++) {
            const obj = inv.get(slot);
            if (obj) {
                length += 2;

                if (obj.count >= 255) {
                    length += 5;
                } else {
                    length += 1;
                }
            } else {
                length += 3;
            }
        }
        return length;
    }
}

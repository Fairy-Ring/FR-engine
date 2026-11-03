import Packet from '#/io/Packet.js';

export function packCategoryConfigs(categories: ReadonlyMap<number, string>): Packet {
    let length = 2;
    for (let id = 0; id < categories.size; id++) {
        // Opcode, LF-terminated name, then end-of-config opcode.
        length += (categories.get(id)?.length ?? 0) + 3;
    }

    const dat = new Packet(new Uint8Array(length));
    dat.p2(categories.size);
    for (let id = 0; id < categories.size; id++) {
        dat.p1(1);
        dat.pjstr(categories.get(id) ?? '');
        dat.p1(0);
    }
    return dat;
}

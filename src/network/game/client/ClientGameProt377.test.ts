import assert from 'node:assert/strict';
import test from 'node:test';

import Packet from '#/io/Packet.js';
import ClientGameProt from '#/network/game/client/ClientGameProt.js';
import ClientGameProtRepository from '#/network/game/client/ClientGameProtRepository.js';

function bytes(hex: string): Uint8Array {
    return Uint8Array.from(Buffer.from(hex, 'hex'));
}

// Independent golden bodies from Client-Java 377 Client.java p1isaac sites.
// Packet.java:295-372 defines the byte transforms. Unequal high/low bytes and
// nonzero slots distinguish wrong endianness, field order and alt transforms.
// Length prefixes are removed by NetworkPlayer.read before decoder dispatch.
const cases: [ClientGameProt, string, Record<string, unknown>][] = [
    [ClientGameProt.OPLOC1, '12b445235634', { op: 1, x: 4660, z: 9029, loc: 13398 }],
    [ClientGameProt.OPLOC2, '3456123423c5', { op: 2, x: 4660, z: 9029, loc: 13398 }],
    [ClientGameProt.OPLOC3, '23c55634b412', { op: 3, x: 4660, z: 9029, loc: 13398 }],
    [ClientGameProt.OPLOC4, '123445233456', { op: 4, x: 4660, z: 9029, loc: 13398 }],
    [ClientGameProt.OPLOC5, '563445231234', { op: 5, x: 4660, z: 9029, loc: 13398 }],
    [ClientGameProt.OPOBJ1, '12b42345d634', { op: 1, x: 4660, z: 9029, obj: 13398 }],
    [ClientGameProt.OPOBJ2, '123423c5d634', { op: 2, x: 4660, z: 9029, obj: 13398 }],
    [ClientGameProt.OPOBJ3, 'd634b41223c5', { op: 3, x: 4660, z: 9029, obj: 13398 }],
    [ClientGameProt.OPOBJ4, '34d645231234', { op: 4, x: 4660, z: 9029, obj: 13398 }],
    [ClientGameProt.OPOBJ5, '563412b42345', { op: 5, x: 4660, z: 9029, obj: 13398 }],
    [ClientGameProt.OPHELD1, '56f867455634', { op: 1, obj: 13398, slot: 17767, com: 22136 }],
    [ClientGameProt.OPHELD2, '7856563445e7', { op: 2, obj: 13398, slot: 17767, com: 22136 }],
    [ClientGameProt.OPHELD3, 'e745d6347856', { op: 3, obj: 13398, slot: 17767, com: 22136 }],
    [ClientGameProt.OPHELD4, '674534d65678', { op: 4, obj: 13398, slot: 17767, com: 22136 }],
    [ClientGameProt.OPHELD5, '6745d634f856', { op: 5, obj: 13398, slot: 17767, com: 22136 }],
    [ClientGameProt.INV_BUTTON1, '34d656784567', { op: 1, obj: 13398, slot: 17767, com: 22136 }],
    [ClientGameProt.INV_BUTTON2, '45e756347856', { op: 2, obj: 13398, slot: 17767, com: 22136 }],
    [ClientGameProt.INV_BUTTON3, '5634e7455678', { op: 3, obj: 13398, slot: 17767, com: 22136 }],
    [ClientGameProt.INV_BUTTON4, 'f85667453456', { op: 4, obj: 13398, slot: 17767, com: 22136 }],
    [ClientGameProt.INV_BUTTON5, 'e745d6347856', { op: 5, obj: 13398, slot: 17767, com: 22136 }],
    [ClientGameProt.OPNPC1, '5634', { op: 1, npcSlot: 13398 }],
    [ClientGameProt.OPNPC2, '34d6', { op: 2, npcSlot: 13398 }],
    [ClientGameProt.OPNPC3, 'd634', { op: 3, npcSlot: 13398 }],
    [ClientGameProt.OPNPC4, '5634', { op: 4, npcSlot: 13398 }],
    [ClientGameProt.OPNPC5, '5634', { op: 5, npcSlot: 13398 }],
    [ClientGameProt.OPPLAYER1, 'd634', { op: 1, playerSlot: 13398 }],
    [ClientGameProt.OPPLAYER2, '34d6', { op: 2, playerSlot: 13398 }],
    [ClientGameProt.OPPLAYER3, '5634', { op: 3, playerSlot: 13398 }],
    [ClientGameProt.OPPLAYER4, '5634', { op: 4, playerSlot: 13398 }],
    [ClientGameProt.OPPLAYER5, '34d6', { op: 5, playerSlot: 13398 }],
    [ClientGameProt.OPLOCT, '6789563412b44523', { x: 4660, z: 9029, loc: 13398, spellCom: 26505 }],
    [ClientGameProt.OPLOCU, '5634bc9a9a78452389abb412', { x: 4660, z: 9029, loc: 13398, useObj: 30874, useSlot: 35243, useCom: 39612 }],
    [ClientGameProt.OPOBJT, '563423458967b412', { x: 4660, z: 9029, obj: 13398, spellCom: 26505 }],
    [ClientGameProt.OPOBJU, '2b89781ac523b412bc9a5634', { x: 4660, z: 9029, obj: 13398, useObj: 30874, useSlot: 35243, useCom: 39612 }],
    [ClientGameProt.OPHELDT, '678956f845e734d6', { obj: 13398, slot: 17767, com: 22136, spellCom: 26505 }],
    [ClientGameProt.OPHELDU, '3456ab899a783c9a45e756f8', { obj: 13398, slot: 17767, com: 22136, useObj: 30874, useSlot: 35243, useCom: 39612 }],
    [ClientGameProt.OPNPCT, '67095634', { npcSlot: 13398, spellCom: 26505 }],
    [ClientGameProt.OPNPCU, '34569a783c9a89ab', { npcSlot: 13398, useObj: 30874, useSlot: 35243, useCom: 39612 }],
    [ClientGameProt.OPPLAYERT, '34568967', { playerSlot: 13398, spellCom: 26505 }],
    [ClientGameProt.OPPLAYERU, '9a782b899abc34d6', { playerSlot: 13398, useObj: 30874, useSlot: 35243, useCom: 39612 }],
    [ClientGameProt.INV_BUTTOND, 'b4128156f86745', { com: 22136, slot: 17767, targetSlot: 4660, mode: 1 }],
    [ClientGameProt.EVENT_CAMERA_POSITION, '23015604', { pitch: 291, yaw: 1110 }],
    [ClientGameProt.EVENT_APPLET_FOCUS, '01', { focus: 1 }],
    [ClientGameProt.EVENT_MOUSE_CLICK, '12345678', { info: 305419896 }],
    [ClientGameProt.IF_BUTTON, '5678', { com: 22136 }],
    [ClientGameProt.RESUME_PAUSEBUTTON, '5678', { com: 22136 }],
    [ClientGameProt.RESUME_P_COUNTDIALOG, '12345678', { input: 305419896 }],
    [ClientGameProt.TUT_CLICKSIDE, '0c', { tab: 12 }],
    [ClientGameProt.CHAT_SETMODE, '010200', { publicChat: 1, privateChat: 2, tradeDuel: 0 }],
    [ClientGameProt.FRIENDLIST_ADD, '0123456789abcdef', { username: 0x0123456789abcdefn }],
    [ClientGameProt.FRIENDLIST_DEL, '0123456789abcdef', { username: 0x0123456789abcdefn }],
    [ClientGameProt.IGNORELIST_ADD, '0123456789abcdef', { username: 0x0123456789abcdefn }],
    [ClientGameProt.IGNORELIST_DEL, '0123456789abcdef', { username: 0x0123456789abcdefn }],
    [ClientGameProt.MESSAGE_PRIVATE, '0123456789abcdef61bb40', { username: 0x0123456789abcdefn, input: bytes('61bb40') }],
    [ClientGameProt.MESSAGE_PUBLIC, 'fb8561bb40', { colour: 5, effect: 5, input: bytes('61bb40') }],
    [ClientGameProt.IDK_SAVEDESIGN, '01020304050607ff0102030405', { gender: 1, idkit: [2, 3, 4, 5, 6, 7, -1], color: [1, 2, 3, 4, 5] }],
    [ClientGameProt.CLIENT_CHEAT, '746573740a', { input: 'test' }],
    [ClientGameProt.CLOSE_MODAL, '', {}],
    [ClientGameProt.IDLE_TIMER, '', {}],
    [ClientGameProt.EVENT_MOUSE_MOVE, '123456789abc', { data: bytes('123456789abc') }],
    [ClientGameProt.SEND_SNAPSHOT, '0123456789abcdef0c01', { offender: 0x0123456789abcdefn, reason: 12, moderatorMute: true }],
    [
        ClientGameProt.MOVE_GAMECLICK,
        'b41201c5237f82fd7c',
        {
            path: [
                { x: 4660, z: 9029 },
                { x: 4787, z: 9027 },
                { x: 4657, z: 9033 }
            ],
            ctrlHeld: 1,
            opClick: false
        }
    ],
    [
        ClientGameProt.MOVE_OPCLICK,
        'b41201c5237f82fd7c',
        {
            path: [
                { x: 4660, z: 9029 },
                { x: 4787, z: 9027 },
                { x: 4657, z: 9033 }
            ],
            ctrlHeld: 1,
            opClick: true
        }
    ],
    [
        ClientGameProt.MOVE_MINIMAPCLICK,
        'b41201c5237f82fd7c0102012304390506070812342345',
        {
            path: [
                { x: 4660, z: 9029 },
                { x: 4787, z: 9027 },
                { x: 4657, z: 9033 }
            ],
            ctrlHeld: 1,
            opClick: false
        }
    ]
];

for (const [prot, hex, expected] of cases) {
    test(`Java 377 opcode ${prot.id} decodes every field`, () => {
        const decoder = ClientGameProtRepository.getDecoder(prot);
        assert.ok(decoder, `missing decoder for ${prot.id}`);
        const buf = new Packet(bytes(hex));
        if (prot.length >= 0) {
            assert.equal(buf.length, prot.length, 'fixed frame length');
        }
        const message = decoder.decode(buf, buf.length);
        for (const [field, value] of Object.entries(expected)) {
            assert.deepEqual((message as unknown as Record<string, unknown>)[field], value, `${prot.id}.${field}`);
        }
        // The minimap's 14 telemetry bytes are deliberately not interpreted.
        assert.equal(buf.pos, buf.length - (prot === ClientGameProt.MOVE_MINIMAPCLICK ? 14 : 0), 'consumed payload');
    });
}

// These frames are admitted and deliberately discarded, not decoded as an
// alternative wire layout. Preserve that distinction in the 80-packet audit.
const ignored: [ClientGameProt, number][] = [
    [ClientGameProt.NO_TIMEOUT, 0],
    [ClientGameProt.EVENT_HAS_WINDOW, 4],
    [ClientGameProt.EVENT_SYNTH_ERROR, 2],
    [ClientGameProt.ANTICHEAT_OPLOGIC1, 4],
    [ClientGameProt.ANTICHEAT_OPLOGIC2, 1],
    [ClientGameProt.ANTICHEAT_OPLOGIC3, 4],
    [ClientGameProt.ANTICHEAT_OPLOGIC4, 3],
    [ClientGameProt.ANTICHEAT_OPLOGIC5, 1],
    [ClientGameProt.ANTICHEAT_CYCLELOGIC1, -1],
    [ClientGameProt.ANTICHEAT_CYCLELOGIC2, 0],
    [ClientGameProt.ANTICHEAT_CYCLELOGIC3, 4],
    [ClientGameProt.ANTICHEAT_CYCLELOGIC4, 3],
    [ClientGameProt.ANTICHEAT_CYCLELOGIC5, 0],
    [ClientGameProt.ANTICHEAT_CYCLELOGIC6, 2],
    [ClientGameProt.RESUME_P_NAMEDIALOG, 8],
    [ClientGameProt.MAP_BUILD_COMPLETE, 0]
];

// Literal Java opcode/body-size census. -1 denotes the one-byte size prefix.
const javaHeaders: [ClientGameProt, number, number][] = [
    [ClientGameProt.NO_TIMEOUT, 40, 0],
    [ClientGameProt.IDLE_TIMER, 202, 0],
    [ClientGameProt.EVENT_MOUSE_CLICK, 19, 4],
    [ClientGameProt.EVENT_MOUSE_MOVE, 171, -1],
    [ClientGameProt.EVENT_APPLET_FOCUS, 187, 1],
    [ClientGameProt.EVENT_CAMERA_POSITION, 140, 4],
    [ClientGameProt.EVENT_HAS_WINDOW, 78, 4],
    [ClientGameProt.EVENT_SYNTH_ERROR, 80, 2],
    [ClientGameProt.ANTICHEAT_OPLOGIC1, 95, 4],
    [ClientGameProt.ANTICHEAT_OPLOGIC2, 165, 1],
    [ClientGameProt.ANTICHEAT_OPLOGIC3, 157, 4],
    [ClientGameProt.ANTICHEAT_OPLOGIC4, 222, 3],
    [ClientGameProt.ANTICHEAT_OPLOGIC5, 126, 1],
    [ClientGameProt.ANTICHEAT_CYCLELOGIC1, 244, -1],
    [ClientGameProt.ANTICHEAT_CYCLELOGIC2, 168, 0],
    [ClientGameProt.ANTICHEAT_CYCLELOGIC3, 197, 4],
    [ClientGameProt.ANTICHEAT_CYCLELOGIC4, 173, 3],
    [ClientGameProt.ANTICHEAT_CYCLELOGIC5, 248, 0],
    [ClientGameProt.ANTICHEAT_CYCLELOGIC6, 22, 2],
    [ClientGameProt.OPOBJ1, 77, 6],
    [ClientGameProt.OPOBJ2, 100, 6],
    [ClientGameProt.OPOBJ3, 71, 6],
    [ClientGameProt.OPOBJ4, 54, 6],
    [ClientGameProt.OPOBJ5, 230, 6],
    [ClientGameProt.OPOBJT, 83, 8],
    [ClientGameProt.OPOBJU, 211, 12],
    [ClientGameProt.OPNPC1, 112, 2],
    [ClientGameProt.OPNPC2, 67, 2],
    [ClientGameProt.OPNPC3, 13, 2],
    [ClientGameProt.OPNPC4, 42, 2],
    [ClientGameProt.OPNPC5, 8, 2],
    [ClientGameProt.OPNPCT, 104, 4],
    [ClientGameProt.OPNPCU, 57, 8],
    [ClientGameProt.OPLOC1, 181, 6],
    [ClientGameProt.OPLOC2, 241, 6],
    [ClientGameProt.OPLOC3, 50, 6],
    [ClientGameProt.OPLOC4, 136, 6],
    [ClientGameProt.OPLOC5, 55, 6],
    [ClientGameProt.OPLOCT, 210, 8],
    [ClientGameProt.OPLOCU, 152, 12],
    [ClientGameProt.OPPLAYER1, 245, 2],
    [ClientGameProt.OPPLAYER2, 233, 2],
    [ClientGameProt.OPPLAYER3, 194, 2],
    [ClientGameProt.OPPLAYER4, 116, 2],
    [ClientGameProt.OPPLAYER5, 45, 2],
    [ClientGameProt.OPPLAYERT, 31, 4],
    [ClientGameProt.OPPLAYERU, 143, 8],
    [ClientGameProt.OPHELD1, 203, 6],
    [ClientGameProt.OPHELD2, 24, 6],
    [ClientGameProt.OPHELD3, 161, 6],
    [ClientGameProt.OPHELD4, 228, 6],
    [ClientGameProt.OPHELD5, 4, 6],
    [ClientGameProt.OPHELDT, 36, 8],
    [ClientGameProt.OPHELDU, 1, 12],
    [ClientGameProt.INV_BUTTON1, 3, 6],
    [ClientGameProt.INV_BUTTON2, 177, 6],
    [ClientGameProt.INV_BUTTON3, 91, 6],
    [ClientGameProt.INV_BUTTON4, 231, 6],
    [ClientGameProt.INV_BUTTON5, 158, 6],
    [ClientGameProt.IF_BUTTON, 79, 2],
    [ClientGameProt.RESUME_PAUSEBUTTON, 226, 2],
    [ClientGameProt.CLOSE_MODAL, 110, 0],
    [ClientGameProt.RESUME_P_COUNTDIALOG, 75, 4],
    [ClientGameProt.TUT_CLICKSIDE, 119, 1],
    [ClientGameProt.RESUME_P_NAMEDIALOG, 206, 8],
    [ClientGameProt.MAP_BUILD_COMPLETE, 6, 0],
    [ClientGameProt.MOVE_OPCLICK, 247, -1],
    [ClientGameProt.SEND_SNAPSHOT, 184, 10],
    [ClientGameProt.MOVE_MINIMAPCLICK, 213, -1],
    [ClientGameProt.INV_BUTTOND, 123, 7],
    [ClientGameProt.IGNORELIST_DEL, 160, 8],
    [ClientGameProt.IGNORELIST_ADD, 217, 8],
    [ClientGameProt.IDK_SAVEDESIGN, 163, 13],
    [ClientGameProt.CHAT_SETMODE, 176, 3],
    [ClientGameProt.MESSAGE_PRIVATE, 227, -1],
    [ClientGameProt.FRIENDLIST_DEL, 141, 8],
    [ClientGameProt.FRIENDLIST_ADD, 120, 8],
    [ClientGameProt.CLIENT_CHEAT, 56, -1],
    [ClientGameProt.MESSAGE_PUBLIC, 49, -1],
    [ClientGameProt.MOVE_GAMECLICK, 28, -1]
];

test('all 80 Java 377 packet descriptors are audited exactly once', () => {
    const audited = [...cases.map(([prot]) => prot), ...ignored.map(([prot]) => prot)];
    assert.equal(audited.length, 80);
    assert.equal(new Set(audited).size, 80);
    assert.deepEqual(new Set(audited), new Set(ClientGameProt.byId.filter(Boolean)));
    assert.equal(javaHeaders.length, 80);
    assert.deepEqual(new Set(javaHeaders.map(([prot]) => prot)), new Set(audited));
    for (const [prot, id, length] of javaHeaders) {
        assert.equal(prot.id, id, `Java opcode ${id}`);
        assert.equal(prot.length, length, `Java opcode ${id} framing`);
    }
    for (const [prot, length] of ignored) {
        assert.equal(prot.length, length, `discarded opcode ${prot.id} framing`);
        assert.equal(ClientGameProtRepository.getDecoder(prot), undefined);
    }
});

import assert from 'node:assert/strict';
import { test, TestContext } from 'node:test';

import ObjType from '#/cache/config/ObjType.js';
import '#/engine/World.js';
import Player from '#/engine/entity/Player.js';
import ScriptFile from '#/engine/script/ScriptFile.js';
import { ScriptOpcode } from '#/engine/script/ScriptOpcode.js';
import ScriptState from '#/engine/script/ScriptState.js';
import PlayerOps from '#/engine/script/handlers/PlayerOps.js';
import Packet from '#/io/Packet.js';
import IfSetObjectEncoder from '#/network/game/server/codec/IfSetObjectEncoder.js';
import IfSetObject from '#/network/game/server/model/IfSetObject.js';

function fixture(t: TestContext) {
    const configs = ObjType.configs;
    const obj = new ObjType(0x123);
    ObjType.configs = [];
    ObjType.configs[obj.id] = obj;
    t.after(() => {
        ObjType.configs = configs;
    });

    const player = new Player('ifsetobject', 1n, 1n);
    const write = t.mock.method(player, 'write', () => {});
    const state = new ScriptState(new ScriptFile(-1));
    state.activePlayer = player;

    function invoke(object: number, scale = 250, component = 0x1234) {
        state.pushInt(component);
        state.pushInt(object);
        state.pushInt(scale);
        PlayerOps[ScriptOpcode.IF_SETOBJECT](state);
    }

    function encodedMessage() {
        assert.equal(write.mock.calls.length, 1);
        const message = write.mock.calls[0].arguments[0];
        assert.ok(message instanceof IfSetObject);
        const packet = new Packet(new Uint8Array(6));
        new IfSetObjectEncoder().encode(packet, message);
        assert.equal(packet.pos, 6);
        packet.pos = 0;
        return { message, packet };
    }

    return { obj, write, invoke, encodedMessage };
}

test('if_setobject null sends the 377 object clear sentinel in client field order', t => {
    const { invoke, encodedMessage } = fixture(t);
    invoke(-1, 1);
    const { message, packet } = encodedMessage();
    assert.equal(message.obj, -1);
    assert.deepEqual([...packet.data], [0x00, 0x01, 0xff, 0xff, 0xb4, 0x12]);
    // Client-Java packet 21 reads scale, object, component using these primitives.
    assert.equal(packet.g2(), 1);
    assert.equal(packet.g2_alt1(), 65535);
    assert.equal(packet.g2_alt3(), 0x1234);
    assert.equal(packet.pos, 6);
});

test('if_setobject preserves valid object bytes', t => {
    const { obj, invoke, encodedMessage } = fixture(t);
    invoke(obj.id);
    const { message, packet } = encodedMessage();
    assert.equal(message.obj, obj.id);
    assert.deepEqual([...packet.data], [0x00, 0xfa, 0x23, 0x01, 0xb4, 0x12]);
    assert.equal(packet.g2(), 250);
    assert.equal(packet.g2_alt1(), obj.id);
    assert.equal(packet.g2_alt3(), 0x1234);
});

test('if_setobject still rejects invalid non-null objects without sending', t => {
    const { invoke, write } = fixture(t);
    for (const id of [-2, ObjType.count, 65535]) {
        assert.throws(() => invoke(id), {
            message: `An input for a Obj type was not valid to use. Input was ${id}.`
        });
    }
    assert.equal(write.mock.calls.length, 0);
});

test('if_setobject keeps component and scale validation for null and valid objects', t => {
    const { obj, invoke, write } = fixture(t);
    for (const id of [-1, obj.id]) {
        assert.throws(() => invoke(id, -1), { message: 'An input number was null(-1).' });
        assert.throws(() => invoke(id, 1, -1), { message: 'An input number was null(-1).' });
    }
    assert.equal(write.mock.calls.length, 0);
});

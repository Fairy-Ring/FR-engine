import assert from 'node:assert/strict';

import Component from '#/cache/config/Component.js';
import { Inventory } from '#/engine/Inventory.js';
import Packet from '#/io/Packet.js';
import UpdateInvFullEncoder from '#/network/game/server/codec/UpdateInvFullEncoder.js';
import UpdateInvFull from '#/network/game/server/model/UpdateInvFull.js';

// A 4x7 interface inventory. The cache is not loaded in unit tests, and Component's
// table is private, so the test seeds one entry through this deliberate cast.
const ComponentTable = Component as unknown as { components: unknown[] };
const COM = 9001;
ComponentTable.components[COM] = { width: 4, height: 7 };

const encoder = new UpdateInvFullEncoder();

function encode(inv: Inventory): { buf: Packet; predicted: number } {
    const message = new UpdateInvFull(COM, inv);
    const buf = Packet.alloc(1);
    encoder.encode(buf, message);
    return { buf, predicted: encoder.test(message) };
}

// Empty inventory: only the header, count 0 (the Java 377 client then clears every slot).
{
    const { buf, predicted } = encode(new Inventory(0, 28));
    assert.equal(buf.pos, 4, 'empty inventory encodes the 4-byte header only');
    assert.equal(predicted, buf.pos, 'test() matches the encoded length for an empty inventory');
    buf.pos = 0;
    assert.equal(buf.g2(), COM);
    assert.equal(buf.g2(), 0, 'count is 0');
}

// Items in slots 0 and 2 (slot 1 empty), one stack of 255 or more; slot 29 lies outside the 28-slot interface.
{
    const inv = new Inventory(0, 30);
    inv.set(0, { id: 995, count: 7 });
    inv.set(2, { id: 379, count: 300 });
    inv.set(29, { id: 1, count: 1 });
    const { buf, predicted } = encode(inv);
    assert.equal(predicted, buf.pos, 'test() matches the encoded length');
    buf.pos = 0;
    assert.equal(buf.g2(), COM);
    assert.equal(buf.g2(), 3, 'count stops after the last occupied slot inside the interface');
    assert.equal(buf.g2_alt3(), 996);
    assert.equal(buf.g1_alt2(), 7);
    assert.equal(buf.g2_alt3(), 0, 'empty slot id');
    assert.equal(buf.g1_alt2(), 0, 'empty slot count');
    assert.equal(buf.g2_alt3(), 380);
    assert.equal(buf.g1_alt2(), 255, 'large stack marker');
    assert.equal(buf.g4_alt1(), 300);
    assert.equal(buf.pos, predicted, 'nothing follows the last occupied slot');
}

console.log('UpdateInvFullEncoder length and layout ok');

import assert from 'node:assert/strict';
import test from 'node:test';

import WordEnc from '#/cache/wordenc/WordEnc.js';
import type Player from '#/engine/entity/Player.js';
import MessagePublicHandler from '#/network/game/client/handler/MessagePublicHandler.js';
import MessagePublic from '#/network/game/client/model/MessagePublic.js';
import { PlayerInfoProt } from '#/network/rsbuf/index.js';

WordEnc.load('');

function player(): Player {
    return {
        socialProtect: false,
        muted_until: null,
        staffModLevel: 0,
        chatColour: 0,
        chatEffect: 0,
        chatRights: 0,
        logMessage: '',
        chatMessage: new Uint8Array(),
        masks: 0
    } as unknown as Player;
}

const hello = Uint8Array.of(0x61, 0xbb, 0x40);
const handler = new MessagePublicHandler();

// Client-Java 377 Client.java:4978-5033 emits all twelve colours and six effects.
for (let colour = 0; colour <= 11; colour++) {
    for (let effect = 0; effect <= 5; effect++) {
        test(`public colour ${colour} effect ${effect} reaches the player update`, () => {
            const target = player();
            assert.equal(handler.handle(new MessagePublic(hello, colour, effect), target), true);
            assert.equal(target.chatColour, colour);
            assert.equal(target.chatEffect, effect);
            assert.equal(target.logMessage?.trim(), 'Hello');
            assert.deepEqual(target.chatMessage, hello);
            assert.notEqual(target.masks & PlayerInfoProt.CHAT, 0);
            assert.equal(target.socialProtect, true);
        });
    }
}

test('invalid styles, muted accounts and repeat chat remain rejected', () => {
    for (const [colour, effect] of [
        [-1, 0],
        [12, 0],
        [0, -1],
        [0, 6]
    ]) {
        const target = player();
        assert.equal(handler.handle(new MessagePublic(hello, colour, effect), target), false);
        assert.equal(target.masks, 0);
    }
    const muted = player();
    muted.muted_until = new Date(Date.now() + 60_000);
    assert.equal(handler.handle(new MessagePublic(hello, 1, 3), muted), false);
    const repeated = player();
    repeated.socialProtect = true;
    assert.equal(handler.handle(new MessagePublic(hello, 1, 3), repeated), false);
});

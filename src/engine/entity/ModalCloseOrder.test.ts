import assert from 'node:assert/strict';
import test from 'node:test';

// Initialize NetworkPlayer before Player through their existing World import cycle.
import '#/engine/World.js';
import LinkList from '#/datastruct/LinkList.js';
import { ModalState } from '#/engine/entity/ModalState.js';
import { NetworkPlayer } from '#/engine/entity/NetworkPlayer.js';
import { PlayerQueueType } from '#/engine/entity/PlayerQueueRequest.js';
import ScriptFile from '#/engine/script/ScriptFile.js';
import { ScriptOpcode } from '#/engine/script/ScriptOpcode.js';
import ScriptRunner from '#/engine/script/ScriptRunner.js';
import ScriptState from '#/engine/script/ScriptState.js';
import Packet from '#/io/Packet.js';
import CloseModalHandler from '#/network/game/client/handler/CloseModalHandler.js';
import CloseModal from '#/network/game/client/model/CloseModal.js';
import ServerGameProt from '#/network/game/server/ServerGameProt.js';
import IfSetAnim from '#/network/game/server/model/IfSetAnim.js';
import IfSetNpcHead from '#/network/game/server/model/IfSetNpcHead.js';
import IfSetText from '#/network/game/server/model/IfSetText.js';
import MessageGame from '#/network/game/server/model/MessageGame.js';
import NullClientSocket from '#/server/NullClientSocket.js';

function fixture(modalState: ModalState = ModalState.CHAT): { player: NetworkPlayer; packets: Uint8Array[]; ids: () => number[] } {
    const packets: Uint8Array[] = [];
    const player = Object.assign(Object.create(NetworkPlayer.prototype) as NetworkPlayer, {
        client: { out: Packet.alloc(1), send: (bytes: Uint8Array) => packets.push(bytes.slice()) },
        queue: new LinkList(),
        weakQueue: new LinkList(),
        invListeners: [],
        delayed: false,
        protect: false,
        modalState,
        modalMain: (modalState & ModalState.MAIN) !== 0 ? 200 : -1,
        modalChat: (modalState & ModalState.CHAT) !== 0 ? 100 : -1,
        modalSide: (modalState & ModalState.SIDE) !== 0 ? 300 : -1,
        modalTutorial: -1,
        overlay: -1,
        lastOverlay: -1,
        refreshModal: false,
        requestModalClose: false,
        activeScript: null,
        resumeButtons: [],
        vars: [],
        buildArea: { clear() {}, rebuild() {} },
        tabs: new Array(14).fill(-1),
        stats: [],
        levels: [],
        runenergy: 10000,
        masks: 0,
        entitymask: 0
    });
    return { player, packets, ids: () => packets.map(bytes => bytes[0]) };
}

function page(player: NetworkPlayer, label: string): void {
    player.write(new IfSetNpcHead(101, 1));
    player.write(new IfSetAnim(101, 588));
    player.write(new IfSetText(102, 'Guide'));
    player.write(new IfSetText(103, label));
    player.openChatModal(100);
}

function script(instructions: [ScriptOpcode, (number | string)?][]): ScriptFile {
    const file = new ScriptFile(0);
    instructions.forEach(([opcode, operand = 0], pc) => {
        file.opcodes[pc] = opcode;
        file.intOperands[pc] = typeof operand === 'number' ? operand : 0;
        file.stringOperands[pc] = typeof operand === 'string' ? operand : '';
    });
    return file;
}

function dialogueScript(close: boolean): ScriptFile {
    const instructions: [ScriptOpcode, (number | string)?][] = close ? [[ScriptOpcode.IF_CLOSE]] : [];
    instructions.push(
        [ScriptOpcode.PUSH_CONSTANT_INT, 103],
        [ScriptOpcode.PUSH_CONSTANT_STRING, 'Next page'],
        [ScriptOpcode.IF_SETTEXT],
        [ScriptOpcode.PUSH_CONSTANT_INT, 100],
        [ScriptOpcode.IF_OPENCHAT],
        [ScriptOpcode.P_PAUSEBUTTON],
        [ScriptOpcode.RETURN]
    );
    return script(instructions);
}

for (const [name, state] of [
    ['main', ModalState.MAIN],
    ['chat', ModalState.CHAT],
    ['side', ModalState.SIDE],
    ['main-side', ModalState.MAIN | ModalState.SIDE]
] as const) {
    test(`close ${name} reaches the wire before the next script's setters`, () => {
        const { player, ids } = fixture(state);
        player.closeModal();
        page(player, 'First page');
        player.encodeOut();
        page(player, 'Second page');
        player.encodeOut();
        assert.deepEqual(ids(), [29, 162, 2, 232, 232, 109, 162, 2, 232, 232, 109]);
    });
}

test('walking away sends close before subsequent tick output, with no duplicate close', () => {
    const { player, ids } = fixture();
    player.clearPendingAction();
    player.write(new MessageGame('Later output'));
    player.encodeOut();
    player.closeModal();
    player.encodeOut();
    assert.deepEqual(ids(), [ServerGameProt.IF_CLOSE.id, ServerGameProt.MESSAGE_GAME.id]);
    assert.equal(player.modalState, ModalState.NONE);
});

test('content if_close writes before setters from that same script', () => {
    const { player, ids } = fixture();
    const state = ScriptRunner.init(dialogueScript(true), player);
    player.executeScript(state, true);
    assert.equal(state.execution, ScriptState.PAUSEBUTTON);
    player.encodeOut();
    assert.deepEqual(ids(), [29, 232, 109]);
});

test('strong queues close before executing their real dialogue script', () => {
    const { player, ids } = fixture();
    player.enqueueScript(dialogueScript(false), PlayerQueueType.STRONG);
    player.processQueues();
    player.encodeOut();
    assert.equal(player.activeScript?.execution, ScriptState.PAUSEBUTTON);
    assert.deepEqual(ids(), [29, 232, 109]);
});

test('client close requests retain queue-phase timing but emit close before later writes', () => {
    const { player, ids } = fixture();
    new CloseModalHandler().handle(new CloseModal(), player);
    assert.deepEqual(ids(), []);
    assert.equal(player.modalState, ModalState.CHAT);
    player.processQueues();
    player.write(new MessageGame('After queue phase'));
    player.encodeOut();
    assert.deepEqual(ids(), [29, ServerGameProt.MESSAGE_GAME.id]);
});

test('normal logout sends close before logout without requiring encodeOut', () => {
    const { player, ids } = fixture();
    // World.processLogouts closes first, then removePlayer calls logout before client output.
    player.closeModal();
    player.logout();
    assert.deepEqual(ids(), [29, ServerGameProt.LOGOUT.id]);
});

for (const target of ['main', 'side', 'main-side'] as const) {
    test(`close then reopen ${target} orders close before content, while the open remains deferred`, () => {
        const { player, ids } = fixture();
        player.closeModal();
        player.write(new IfSetText(201, 'Prepared before open'));
        if (target === 'main') {
            player.openMainModal(200);
        } else if (target === 'side') {
            player.openSideModal(300);
        } else {
            player.openMainSideModal(200, 300);
        }
        assert.deepEqual(ids(), [29, 232]);
        player.encodeOut();
        assert.deepEqual(ids(), [29, 232, target === 'main' ? 159 : target === 'side' ? 246 : 128]);
    });
}

test('closing a modal leaves the overlay intact and orders its deferred replacement after content', () => {
    const { player, ids } = fixture();
    player.overlay = 400;
    player.lastOverlay = 400;
    player.closeModal();
    player.write(new IfSetText(501, 'Overlay text'));
    player.openMainOverlay(500);
    player.encodeOut();
    assert.deepEqual(ids(), [29, 232, 50]);
    assert.equal(player.overlay, 500);
});

test('finishing a suspended dialogue closes before later script packets', () => {
    const { player, ids } = fixture();
    const state = ScriptRunner.init(script([[ScriptOpcode.RETURN]]), player);
    player.activeScript = state;
    player.executeScript(state, true);
    player.write(new MessageGame('After dialogue completion'));
    player.encodeOut();
    assert.deepEqual(ids(), [29, ServerGameProt.MESSAGE_GAME.id]);
    assert.equal(player.activeScript, null);
});

test('each close/open lifecycle boundary survives within one tick', () => {
    const { player, ids } = fixture();
    player.closeModal();
    page(player, 'First replacement');
    player.closeModal();
    page(player, 'Second replacement');
    player.encodeOut();
    assert.deepEqual(ids(), [29, 162, 2, 232, 232, 109, 29, 162, 2, 232, 232, 109]);
});

test('an overlay alone does not turn closeModal into an IF_CLOSE request', () => {
    const { player, ids } = fixture(ModalState.NONE);
    player.overlay = 400;
    player.lastOverlay = 400;
    player.closeModal();
    player.encodeOut();
    assert.deepEqual(ids(), []);
    assert.equal(player.overlay, 400);
});

test('same-chat replacement without close keeps both open events and emits no close', () => {
    const { player, ids } = fixture();
    page(player, 'First page');
    page(player, 'Second page');
    player.encodeOut();
    assert.deepEqual(ids(), [162, 2, 232, 232, 109, 162, 2, 232, 232, 109]);
});

test('modal open at reconnect closes once before a later open', () => {
    for (const state of [ModalState.MAIN, ModalState.CHAT, ModalState.SIDE, ModalState.MAIN | ModalState.SIDE, ModalState.NONE]) {
        const { player, ids } = fixture(state);
        const socket = player.client;
        player.client = new NullClientSocket() as never;
        player.client = socket;
        player.onReconnect();
        player.closeModal();
        player.encodeOut();
        const closes = state === ModalState.NONE ? 0 : 1;
        assert.equal(ids().filter(id => id === 29).length, closes);
        assert.equal(player.modalState, ModalState.NONE);
        assert.deepEqual([player.modalMain, player.modalChat, player.modalSide], [-1, -1, -1]);
        player.onReconnect();
        player.encodeOut();
        assert.equal(ids().filter(id => id === 29).length, closes);
        const beforePage = ids().length;
        page(player, 'After reconnect');
        player.encodeOut();
        assert.deepEqual(ids().slice(beforePage), [162, 2, 232, 232, 109]);
        if (closes) {
            assert.ok(ids().indexOf(29) < beforePage);
        }
    }
});

test('closed while disconnected, then reconnect closes once before a later open', () => {
    for (const state of [ModalState.MAIN, ModalState.CHAT, ModalState.SIDE, ModalState.MAIN | ModalState.SIDE]) {
        const { player, ids } = fixture(state);
        const socket = player.client;
        player.client = new NullClientSocket() as never;
        player.closeModal();
        player.encodeOut();
        player.closeModal();
        assert.deepEqual(ids(), []);
        assert.equal(player.modalState, ModalState.NONE);
        player.client = socket;
        player.onReconnect();
        player.closeModal();
        player.encodeOut();
        assert.equal(ids().filter(id => id === 29).length, 1, `state ${state}: ${JSON.stringify(ids())}`);
        assert.deepEqual([player.modalMain, player.modalChat, player.modalSide], [-1, -1, -1]);
        player.onReconnect();
        player.encodeOut();
        assert.equal(ids().filter(id => id === 29).length, 1);
        const beforePage = ids().length;
        page(player, 'After disconnected close');
        player.encodeOut();
        assert.deepEqual(ids().slice(beforePage), [162, 2, 232, 232, 109]);
        assert.ok(ids().indexOf(29) < beforePage);
    }
});

test('tut_close clears the sticky root and flag without closing an ordinary modal', () => {
    const { player, ids } = fixture();
    player.openTutorial(400);
    const state = ScriptRunner.init(script([[ScriptOpcode.TUT_CLOSE], [ScriptOpcode.RETURN]]), player);
    player.executeScript(state, true);
    assert.equal(state.execution, ScriptState.FINISHED);
    assert.equal(player.modalTutorial, -1);
    assert.equal(player.modalState, ModalState.CHAT);
    assert.equal(player.modalChat, 100);
    assert.deepEqual(ids(), [ServerGameProt.TUT_OPEN.id, ServerGameProt.TUT_OPEN.id]);
    player.closeTutorial();
    assert.equal(ids().length, 2, 'repeated tutorial close sends no duplicate packet');
});

for (const ordinary of [ModalState.NONE, ModalState.CHAT, ModalState.MAIN, ModalState.SIDE]) {
    test(`ordinary close preserves sticky state alongside modal ${ordinary}`, () => {
        const { player, ids } = fixture(ordinary);
        player.openTutorial(400);
        player.clearPendingAction();
        player.encodeOut();
        assert.equal(player.modalTutorial, 400);
        assert.equal(player.modalState, ModalState.TUT);
        assert.equal(player.containsModalInterface(), false);
        assert.equal(player.canAccess(), true);
        assert.deepEqual(ids(), ordinary === ModalState.NONE ? [158] : [158, 29]);
        player.closeTutorial();
        assert.equal(player.modalState, ModalState.NONE);
        assert.equal(player.modalTutorial, -1);
    });
}

test('client close and delayed-script completion preserve the sticky prompt until tut_close', () => {
    const { player, ids } = fixture(ModalState.NONE);
    player.openTutorial(400);
    new CloseModalHandler().handle(new CloseModal(), player);
    player.processQueues();
    const state = ScriptRunner.init(script([[ScriptOpcode.RETURN]]), player);
    player.activeScript = state;
    player.executeScript(state, true);
    assert.equal(player.activeScript, null);
    assert.equal(player.modalState, ModalState.TUT);
    assert.equal(player.modalTutorial, 400);
    assert.deepEqual(ids(), [158]);
    player.closeTutorial();
    assert.equal(player.modalState, ModalState.NONE);
    assert.deepEqual(ids(), [158, 158]);
});

for (const tutorial of [-1, 400]) {
    test(`reconnect ${tutorial === -1 ? 'omits a closed' : 'resends the active'} sticky root`, () => {
        const { player, packets } = fixture();
        if (tutorial !== -1) {
            player.openTutorial(tutorial);
        }
        const expected = tutorial === -1 ? [] : [packets[0]];
        const start = packets.length;
        const opens = () => packets.slice(start).filter(bytes => bytes[0] === ServerGameProt.TUT_OPEN.id);
        player.onReconnect();
        player.encodeOut();
        assert.deepEqual(opens(), expected, 'a replacement client receives only the active sticky root');
        assert.equal(player.modalTutorial, tutorial);
        assert.equal(player.modalState, tutorial === -1 ? ModalState.NONE : ModalState.TUT);
        player.onReconnect();
        player.encodeOut();
        assert.deepEqual(opens(), [...expected, ...expected], 'a same-client reconnect safely resends the same root');
    });
}

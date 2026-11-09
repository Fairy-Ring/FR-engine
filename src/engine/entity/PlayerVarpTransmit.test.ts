import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import test from 'node:test';

// Importing World first initializes NetworkPlayer before Player, avoiding their existing module cycle.
import '#/engine/World.js';
import VarPlayerType from '#/cache/config/VarPlayerType.js';
import Player from '#/engine/entity/Player.js';
import Environment from '#/util/Environment.js';

const testVarps = [false, true, false].map((transmit, id) => {
    const varp = new VarPlayerType(id);
    varp.transmit = transmit;
    return varp;
});

function withTestVarps(run: () => void): void {
    const originalGet = VarPlayerType.get;
    VarPlayerType.get = id => testVarps[id];
    try {
        run();
    } finally {
        VarPlayerType.get = originalGet;
    }
}

function captureVarpWrites(action: 'login' | 'reconnect' | 'setVar'): number[] {
    const written: number[] = [];
    const player = Object.assign(Object.create(Player.prototype) as Player, {
        vars: new Int32Array([10, 20, 30]),
        varsString: [],
        publicChat: 0 as Player['publicChat'],
        privateChat: 0 as Player['privateChat'],
        tradeDuel: 0 as Player['tradeDuel'],
        slot: 0,
        members: false,
        buildArea: { clear: () => {}, rebuild: () => {} },
        queueZoneTransitionTriggers: () => {},
        executeScript: () => {},
        closeModal: () => {},
        refreshInvs: () => {},
        write: () => {},
        writeVarp: (id: number) => written.push(id),
        tabs: [],
        stats: new Int32Array(0),
        levels: new Int32Array(0),
        runenergy: 0,
        masks: 0,
        entitymask: 0,
        isActive: false,
        lastStepX: 0,
        lastStepZ: 0
    }) as Player;

    if (action === 'login') {
        player.onLogin();
    } else if (action === 'reconnect') {
        player.onReconnect();
    } else {
        for (let id = 0; id < testVarps.length; id++) {
            player.setVar(id, id + 100);
        }
    }

    return written;
}

function withTransmitSetting(enabled: boolean, run: () => void): void {
    const original = Environment.NODE_TRANSMIT_ALL_VARPS;
    Environment.NODE_TRANSMIT_ALL_VARPS = enabled;
    try {
        run();
    } finally {
        Environment.NODE_TRANSMIT_ALL_VARPS = original;
    }
}

function environmentSnapshot(overrides: NodeJS.ProcessEnv): { transmitAll: boolean; tutorialSkip: boolean } {
    const env: NodeJS.ProcessEnv = { ...process.env, DOTENV_CONFIG_PATH: '/dev/null' };
    delete env.NODE_PRODUCTION;
    delete env.NODE_TRANSMIT_ALL_VARPS;
    delete env.NODE_TUTORIAL_SKIP;
    Object.assign(env, overrides);

    const moduleUrl = new URL('../../util/Environment.ts', import.meta.url).href;
    const source = `import Environment from ${JSON.stringify(moduleUrl)}; console.log(JSON.stringify({ transmitAll: Environment.NODE_TRANSMIT_ALL_VARPS, tutorialSkip: Environment.NODE_TUTORIAL_SKIP }));`;
    const result = spawnSync(process.execPath, ['--import', 'tsx', '--input-type=module', '-e', source], {
        cwd: process.cwd(),
        env,
        encoding: 'utf8'
    });
    assert.equal(result.status, 0, result.stderr);
    return JSON.parse(result.stdout.trim()) as { transmitAll: boolean; tutorialSkip: boolean };
}

test('debug varp transmission defaults off and tutorial skip follows the production default', () => {
    assert.deepEqual(environmentSnapshot({}), { transmitAll: false, tutorialSkip: true });
    assert.deepEqual(environmentSnapshot({ NODE_TRANSMIT_ALL_VARPS: 'true' }), { transmitAll: true, tutorialSkip: true });
    assert.deepEqual(environmentSnapshot({ NODE_PRODUCTION: 'true' }), { transmitAll: false, tutorialSkip: false });
    assert.deepEqual(environmentSnapshot({ NODE_PRODUCTION: 'true', NODE_TUTORIAL_SKIP: 'true' }), {
        transmitAll: false,
        tutorialSkip: true
    });
});

test('default-off varp transmission sends only transmit=yes values at login, reconnect, and setVar', () => {
    withTestVarps(() => {
        withTransmitSetting(false, () => {
            for (const action of ['login', 'reconnect', 'setVar'] as const) {
                assert.deepEqual(captureVarpWrites(action), [1], action);
            }
        });
    });
});

test('transmit-all sends every varp at login, reconnect, and setVar', () => {
    withTestVarps(() => {
        withTransmitSetting(true, () => {
            for (const action of ['login', 'reconnect', 'setVar'] as const) {
                assert.deepEqual(captureVarpWrites(action), [0, 1, 2], action);
            }
        });
    });
});

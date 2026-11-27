import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';

import Fastify from 'fastify';

// Importing World first initializes NetworkPlayer before Player, avoiding their existing module cycle.
import World from '#/engine/World.js';
import ScriptFile from '#/engine/script/ScriptFile.js';
import { ScriptOpcode, ScriptOpcodeMap } from '#/engine/script/ScriptOpcode.js';
import ScriptProvider from '#/engine/script/ScriptProvider.js';
import ScriptRunner from '#/engine/script/ScriptRunner.js';
import ScriptState from '#/engine/script/ScriptState.js';
import ServerOps from '#/engine/script/handlers/ServerOps.js';
import { parseShutdownSeconds, registerShutdownRoute, shutdownTicks } from '#/server/ManagementShutdown.js';
import Environment from '#/util/Environment.js';

type Snapshot = { publicTest: boolean; tutorialSkip: boolean; managementHost: string };

function environmentSnapshot(overrides: NodeJS.ProcessEnv): Snapshot {
    const env: NodeJS.ProcessEnv = { ...process.env, DOTENV_CONFIG_PATH: '/dev/null' };
    delete env.NODE_PRODUCTION;
    delete env.NODE_PUBLIC_TEST;
    delete env.NODE_TUTORIAL_SKIP;
    delete env.WEB_MANAGEMENT_HOST;
    Object.assign(env, overrides);

    const moduleUrl = new URL('./Environment.ts', import.meta.url).href;
    const source = `import Environment from ${JSON.stringify(moduleUrl)}; console.log(JSON.stringify({ publicTest: Environment.NODE_PUBLIC_TEST, tutorialSkip: Environment.NODE_TUTORIAL_SKIP, managementHost: Environment.WEB_MANAGEMENT_HOST }));`;
    const result = spawnSync(process.execPath, ['--import', 'tsx', '--input-type=module', '-e', source], {
        cwd: process.cwd(),
        env,
        encoding: 'utf8'
    });
    assert.equal(result.status, 0, result.stderr);
    return JSON.parse(result.stdout.trim()) as Snapshot;
}

function withPublicTest<T>(enabled: boolean, run: () => T): T {
    const original = Environment.NODE_PUBLIC_TEST;
    Environment.NODE_PUBLIC_TEST = enabled;
    try {
        return run();
    } finally {
        Environment.NODE_PUBLIC_TEST = original;
    }
}

// NODE_PUBLIC_TEST is opt-in only: NODE_PRODUCTION never turns it on or off.
assert.deepEqual(environmentSnapshot({}), { publicTest: false, tutorialSkip: true, managementHost: '127.0.0.1' });
assert.equal(environmentSnapshot({ NODE_PRODUCTION: 'true' }).publicTest, false);
assert.equal(environmentSnapshot({ NODE_PRODUCTION: 'false' }).publicTest, false);
assert.equal(environmentSnapshot({ NODE_PUBLIC_TEST: 'true' }).publicTest, true);
assert.equal(environmentSnapshot({ NODE_PUBLIC_TEST: 'true', NODE_PRODUCTION: 'true' }).publicTest, true);
assert.equal(environmentSnapshot({ NODE_PUBLIC_TEST: 'false', NODE_PRODUCTION: 'false' }).publicTest, false);
assert.equal(environmentSnapshot({ WEB_MANAGEMENT_HOST: '0.0.0.0' }).managementHost, '0.0.0.0');

// Fixed command ids: appended after tutorial_skip without shifting existing opcodes.
assert.equal(ScriptOpcode.TUTORIAL_SKIP, 1031);
assert.equal(ScriptOpcode.PUBLIC_TEST, 1032);
assert.equal(ScriptOpcode.AFK_EVENT, 2000);
assert.equal(ScriptOpcodeMap.get('PUBLIC_TEST'), 1032);

// public_test pushes the flag as a boolean int.
function runPublicTestCommand(): number {
    const pushed: number[] = [];
    const state = Object.assign(Object.create(ScriptState.prototype) as ScriptState, {
        pushInt(value: number) {
            pushed.push(value);
        }
    });
    const handler = ServerOps[ScriptOpcode.PUBLIC_TEST];
    assert.ok(handler, 'public_test has a server handler');
    handler(state);
    assert.equal(pushed.length, 1);
    return pushed[0];
}
assert.equal(
    withPublicTest(false, () => runPublicTestCommand()),
    0
);
assert.equal(
    withPublicTest(true, () => runPublicTestCommand()),
    1
);

// World startup hook: only runs [proc,world_startup_public_test] when the flag is on.
function startupHook(enabled: boolean, packed: boolean): { ran: boolean; lookups: string[]; executed: string[] } {
    const lookups: string[] = [];
    const executed: string[] = [];
    const script = new ScriptFile(0);
    script.info.scriptName = '[proc,world_startup_public_test]';
    const originalGetByName = ScriptProvider.getByName;
    const originalExecute = ScriptRunner.execute;
    ScriptProvider.getByName = (name: string) => {
        lookups.push(name);
        return packed ? script : undefined;
    };
    ScriptRunner.execute = (state: ScriptState) => {
        executed.push(state.script.name);
        return ScriptState.FINISHED;
    };
    try {
        const ran = withPublicTest(enabled, () => World.runPublicTestStartup());
        return { ran, lookups, executed };
    } finally {
        ScriptProvider.getByName = originalGetByName;
        ScriptRunner.execute = originalExecute;
    }
}
assert.deepEqual(startupHook(false, true), { ran: false, lookups: [], executed: [] });
assert.deepEqual(startupHook(true, true), {
    ran: true,
    lookups: ['[proc,world_startup_public_test]'],
    executed: ['[proc,world_startup_public_test]']
});
assert.deepEqual(startupHook(true, false), { ran: false, lookups: ['[proc,world_startup_public_test]'], executed: [] });

// Shutdown seconds: query first, then JSON body, default 60; > 3600 clamps; negative/non-numeric rejected.
assert.equal(parseShutdownSeconds({}, undefined), 60);
assert.equal(parseShutdownSeconds({ seconds: '30' }, { seconds: 5 }), 30);
assert.equal(parseShutdownSeconds({}, { seconds: 5 }), 5);
assert.equal(parseShutdownSeconds({ seconds: '0' }, undefined), 0);
assert.equal(parseShutdownSeconds({ seconds: '99999' }, undefined), 3600);
assert.equal(parseShutdownSeconds({ seconds: '-1' }, undefined), null);
assert.equal(parseShutdownSeconds({}, { seconds: -1 }), null);
assert.equal(parseShutdownSeconds({ seconds: 'soon' }, undefined), null);
assert.equal(parseShutdownSeconds({}, { seconds: null }), null);
assert.equal(shutdownTicks(60), 100);
assert.equal(shutdownTicks(1), 2);
assert.equal(shutdownTicks(0), 0);
assert.equal(shutdownTicks(3600), 6000);

const reboots: number[] = [];
let status = { pending: false, ticksRemaining: -1, online: 3 };
const app = Fastify();
registerShutdownRoute(
    app,
    ticks => {
        reboots.push(ticks);
        status = { pending: true, ticksRemaining: ticks, online: status.online };
    },
    () => status
);
await app.ready();

// GET /shutdown is read-only status and must never trigger a reboot.
const getBefore = await app.inject({ method: 'GET', url: '/shutdown', remoteAddress: '127.0.0.1' });
assert.equal(getBefore.statusCode, 200);
assert.deepEqual(getBefore.json(), { pending: false, ticksRemaining: -1, online: 3 });
assert.deepEqual(reboots, [], 'GET /shutdown must not trigger rebootTimer');

const getRemote = await app.inject({ method: 'GET', url: '/shutdown', remoteAddress: '10.0.0.5' });
assert.equal(getRemote.statusCode, 403);

const defaultPost = await app.inject({ method: 'POST', url: '/shutdown', remoteAddress: '127.0.0.1' });
assert.equal(defaultPost.statusCode, 200);
assert.deepEqual(defaultPost.json(), { ok: true, seconds: 60, ticks: 100, online: 3 });

const getAfter = await app.inject({ method: 'GET', url: '/shutdown', remoteAddress: '::1' });
assert.equal(getAfter.statusCode, 200);
assert.deepEqual(getAfter.json(), { pending: true, ticksRemaining: 100, online: 3 });

const query = await app.inject({ method: 'POST', url: '/shutdown?seconds=30', remoteAddress: '::1' });
assert.deepEqual(query.json(), { ok: true, seconds: 30, ticks: 50, online: 3 });

const body = await app.inject({ method: 'POST', url: '/shutdown', payload: { seconds: 1 }, remoteAddress: '::ffff:127.0.0.1' });
assert.deepEqual(body.json(), { ok: true, seconds: 1, ticks: 2, online: 3 });

const clamped = await app.inject({ method: 'POST', url: '/shutdown?seconds=7200', remoteAddress: '127.0.0.1' });
assert.deepEqual(clamped.json(), { ok: true, seconds: 3600, ticks: 6000, online: 3 });

const invalid = await app.inject({ method: 'POST', url: '/shutdown?seconds=-5', remoteAddress: '127.0.0.1' });
assert.equal(invalid.statusCode, 400);

const remote = await app.inject({ method: 'POST', url: '/shutdown', remoteAddress: '10.0.0.5' });
assert.equal(remote.statusCode, 403);

assert.deepEqual(reboots, [100, 50, 2, 6000], 'only accepted loopback POST requests start the reboot timer');
await app.close();

console.log('Public test flag, startup hook and shutdown API behavior ok');
process.exit(0);

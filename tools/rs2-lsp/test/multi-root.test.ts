import assert from 'node:assert/strict';
import fs from 'node:fs';
import { createRequire } from 'node:module';
import os from 'node:os';
import path from 'node:path';
import test, { type TestContext } from 'node:test';
import { fileURLToPath, pathToFileURL } from 'node:url';
import type { Diagnostic, Hover, Location } from 'vscode-languageserver/node.js';
import { resolveEngineDir } from '../project.js';
import { LspClient } from './client.js';

const engine = path.resolve(fileURLToPath(new URL('../../..', import.meta.url)));
const require = createRequire(path.join(engine, 'package.json'));
const url = (file: string) => pathToFileURL(file).href;

function content(temp: string, name: string, script = `[opnpc1,test_npc]\nmes("${name}");\np_delay(1);\n`, commands = '[command,mes](string $text)\n[command,p_delay](int $delay)\n'): string {
    const root = path.join(temp, name, 'content');
    fs.mkdirSync(path.join(root, 'scripts'), { recursive: true });
    fs.writeFileSync(path.join(root, 'scripts/engine.rs2'), commands);
    fs.writeFileSync(path.join(root, 'scripts/test.npc'), '[test_npc]\nname=Test NPC\n');
    fs.writeFileSync(path.join(root, 'scripts/test.rs2'), script);
    return root;
}

async function start(t: TestContext, temp: string, env = process.env, release?: () => void): Promise<LspClient> {
    const cwd = path.join(temp, 'orchestrator');
    fs.mkdirSync(cwd);
    const client = new LspClient(cwd, env);
    t.after(async () => {
        release?.();
        try {
            await client.close();
        } catch {
            await client.kill();
        } finally {
            fs.rmSync(temp, { recursive: true, force: true });
        }
    });
    await client.request('initialize', { processId: process.pid, rootUri: url(cwd), capabilities: { window: { workDoneProgress: true } } });
    client.notify('initialized');
    return client;
}

function open(client: LspClient, root: string): string {
    client.notify('workspace/didChangeWorkspaceFolders', { event: { added: [{ uri: url(root), name: path.basename(path.dirname(root)) }], removed: [] } });
    const file = path.join(root, 'scripts/test.rs2');
    const uri = url(file);
    client.notify('textDocument/didOpen', { textDocument: { uri, languageId: 'runescript', version: 1, text: fs.readFileSync(file, 'utf8') } });
    return uri;
}

function logs(client: LspClient): { type: number; message: string }[] {
    return client.notifications
        .filter(message => message.method === 'window/logMessage')
        .map(message => {
            const params = message.params;
            assert(params && typeof params === 'object');
            assert('type' in params && typeof params.type === 'number');
            assert('message' in params && typeof params.message === 'string');
            return { type: params.type, message: params.message };
        });
}

test('a sibling without checker code supplies its renamed opcode and protected pointer rules', { timeout: 60000 }, async t => {
    const temp = fs.mkdtempSync(path.join(os.tmpdir(), 'rs2-lsp-sibling-'));
    const root = content(temp, 'older', '[ai_queue1,test_npc]\nlsp_sibling_only;\n', '[command,lsp_sibling_only]\n');
    const sibling = path.resolve(root, '../engine');
    fs.mkdirSync(sibling);
    for (const file of ['package.json', 'tsconfig.json']) fs.copyFileSync(path.join(engine, file), path.join(sibling, file));
    fs.cpSync(path.join(engine, 'src'), path.join(sibling, 'src'), { recursive: true });
    fs.cpSync(path.join(engine, 'tools/pack'), path.join(sibling, 'tools/pack'), { recursive: true });
    fs.symlinkSync(path.join(engine, 'node_modules'), path.join(sibling, 'node_modules'), 'dir');
    const opcodeFile = path.join(sibling, 'src/engine/script/ScriptOpcode.ts');
    const pointersFile = path.join(sibling, 'src/engine/script/ScriptOpcodePointers.ts');
    const opcodes = fs.readFileSync(opcodeFile, 'utf8');
    assert(opcodes.includes('IF_ADDRESUMEBUTTON'));
    fs.writeFileSync(opcodeFile, opcodes.replaceAll('IF_ADDRESUMEBUTTON', 'LSP_SIBLING_ONLY'));
    fs.writeFileSync(pointersFile, fs.readFileSync(pointersFile, 'utf8').replaceAll('IF_ADDRESUMEBUTTON', 'LSP_SIBLING_ONLY') + '\nScriptOpcodePointers[ScriptOpcode.LSP_SIBLING_ONLY] = { require: ["p_active_player"] };\n');
    assert(!fs.existsSync(path.join(sibling, 'tools/rs2check.ts')));
    assert.equal(resolveEngineDir(root), sibling);
    const client = await start(t, temp);
    const uri = open(client, root);
    const hover = await client.request<Hover>('textDocument/hover', { textDocument: { uri }, position: { line: 1, character: 2 } });
    assert.match(JSON.stringify(hover), /Protected access required/);
    assert.match(JSON.stringify(hover), /p_active_player/);
    const definitions = await client.request<Location[]>('textDocument/definition', { textDocument: { uri }, position: { line: 1, character: 2 } });
    assert.equal(definitions[0].uri, url(path.join(root, 'scripts/engine.rs2')));
    const report = await client.request<{ items: Diagnostic[] }>('textDocument/diagnostic', { textDocument: { uri } });
    assert(report.items.some(item => item.code === 'pointer' && /p_active_player/.test(item.message)));
    assert(!report.items.some(item => item.code === 'engine-incompatible' || /cannot be resolved/.test(item.message)));
    assert(logs(client).some(log => log.message.includes(`selected engine ${sibling}`)));
    assert(logs(client).some(log => log.message.includes('diagnostics: createCheckSession')));
});

test('incompatible sibling sources publish one root warning without falling back', { timeout: 30000 }, async t => {
    const temp = fs.mkdtempSync(path.join(os.tmpdir(), 'rs2-lsp-incompatible-'));
    const root = content(temp, 'incompatible');
    const sibling = path.resolve(root, '../engine');
    fs.mkdirSync(sibling);
    assert.equal(resolveEngineDir(root), sibling);
    const client = await start(t, temp);
    const uri = open(client, root);
    for (let request = 0; request < 2; request++) {
        const report = await client.request<{ items: Diagnostic[] }>('textDocument/diagnostic', { textDocument: { uri } });
        assert.equal(report.items.length, 1);
        assert.equal(report.items[0].severity, 2);
        assert.equal(report.items[0].code, 'engine-incompatible');
        assert(report.items[0].message.includes(sibling));
        assert.match(report.items[0].message, /No fallback engine is used/);
    }
    await assert.rejects(client.request('textDocument/hover', { textDocument: { uri }, position: { line: 1, character: 1 } }), /No fallback engine is used/);
    const rootUri = url(path.join(root, 'scripts/engine.rs2'));
    const pushes = client.notifications.filter(message => {
        const params = message.params;
        return message.method === 'textDocument/publishDiagnostics' && params && typeof params === 'object' && 'uri' in params && params.uri === rootUri;
    });
    assert.equal(pushes.length, 1);
    assert.equal(logs(client).filter(log => log.type === 2 && log.message.includes(root)).length, 1);
    assert(logs(client).some(log => log.message.includes(`selected engine ${sibling}`)));
});

test('parallel cold roots answer index navigation before their real compilers initialize', { timeout: 30000 }, async t => {
    const temp = fs.mkdtempSync(path.join(os.tmpdir(), 'rs2-lsp-cold-'));
    const roots = ['first', 'second', 'third'].map(name => content(temp, name));
    const gate = path.join(temp, 'release-compiler');
    const module = path.join(temp, 'gated-compiler.mjs');
    // This module gates initialization only. Every check uses the real installed compiler.
    fs.writeFileSync(
        module,
        `import fs from 'node:fs';\nexport { createCheckSession } from ${JSON.stringify(url(require.resolve('@lostcityrs/runescript')))};\nconst { promise, resolve } = Promise.withResolvers();\nconst ready = () => { if (fs.existsSync(${JSON.stringify(gate)})) { watcher.close(); resolve(); } };\nconst watcher = fs.watch(${JSON.stringify(temp)}, ready);\nready();\nawait promise;\n`
    );
    const release = () => fs.writeFileSync(gate, 'ready');
    const client = await start(t, temp, { ...process.env, RS2_LSP_COMPILER: module }, release);
    const documents = await Promise.all(
        roots.map(async root => {
            const uri = open(client, root);
            const [definitions, references, hover] = await Promise.all([
                client.request<Location[]>('textDocument/definition', { textDocument: { uri }, position: { line: 1, character: 1 } }),
                client.request<Location[]>('textDocument/references', { textDocument: { uri }, position: { line: 1, character: 1 }, context: { includeDeclaration: true } }),
                client.request<Hover>('textDocument/hover', { textDocument: { uri }, position: { line: 2, character: 1 } })
            ]);
            assert.equal(definitions[0].uri, url(path.join(root, 'scripts/engine.rs2')));
            assert.equal(references.length, 2);
            assert(references.every(reference => reference.uri.startsWith(url(root) + '/')));
            assert.match(JSON.stringify(hover), /Protected access required/);
            return { uri };
        })
    );
    assert.equal(logs(client).filter(log => log.message.includes('diagnostics:')).length, 0);
    const progress = client.notifications.filter(message => message.method === '$/progress').map(message => message.params as { token: string; value: { kind: string; title?: string } });
    const loading = progress.filter(item => item.value.kind === 'begin');
    assert.equal(loading.length, roots.length);
    assert(loading.every(item => item.value.title?.startsWith('Loading RuneScript')));
    assert(loading.every(item => progress.some(end => end.token === item.token && end.value.kind === 'end')));
    release();
    const reports = await Promise.all(documents.map(textDocument => client.request<{ items: Diagnostic[] }>('textDocument/diagnostic', { textDocument })));
    assert(reports.every(report => report.items.length === 0));
});

import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath, pathToFileURL } from 'node:url';
import type { Diagnostic, DocumentSymbol, Hover, Location, SymbolInformation, WorkspaceEdit } from 'vscode-languageserver/node.js';
import { Checker } from '../checker.js';
import { createCompilerSession, withSourceText } from '../compiler.js';
import { lspDiagnostic } from '../diagnostics.js';
import { findContentRoot, loadDialect, resolveEngineDir } from '../project.js';
import { LspClient, missingContentReason } from './client.js';

const engine = path.resolve(fileURLToPath(new URL('../../..', import.meta.url)));
const content = path.resolve(engine, '../content');
const source = path.join(content, 'scripts/quests/quest_zanaris/scripts/quest_zanaris.rs2');
const uri = pathToFileURL(source).href;
// Tests that read the real corpus are skipped, with this stated reason, when the sibling content checkout is absent.
const skip = missingContentReason(engine);

// The real content corpus is read-only; temporary content fixtures live under TMPDIR.
test('content worktree engine resolution, fallback, override and compiler-derived dialect', { skip }, async () => {
    assert.equal(findContentRoot(path.dirname(source)), content);
    assert.equal(resolveEngineDir(content), engine);
    assert.equal(resolveEngineDir(content, engine), engine);
    const unpaired = path.join(engine, 'missing-pair/content');
    const missing = path.join(engine, 'missing-engine');
    assert.equal(resolveEngineDir(content, undefined, missing), engine);
    assert.equal(resolveEngineDir(unpaired, undefined, engine), engine);
    assert.throws(() => resolveEngineDir(unpaired, './missing-engine', engine), /RS2_ENGINE_DIR/);
    assert.throws(() => resolveEngineDir(unpaired, undefined, missing), /RS2_ENGINE_DIR/);
    assert.throws(() => resolveEngineDir(content, './missing-engine'), /RS2_ENGINE_DIR/);
    const dialect = await loadDialect(engine);
    assert(dialect.commands.get('p_delay')!.require!.includes('p_active_player'));
    assert(dialect.triggers.has('proc'));
    assert(dialect.types.has('namedobj'));
});

test('diagnostic ranges convert 1-based exclusive compiler positions without inventing an end', () => {
    const diagnostic = lspDiagnostic({ file: source, line: 3, col: 4, endLine: 5, endCol: 6, severity: 'error', message: 'example', stage: 'type' }, ['', '', 'abcdef', '', 'abcdef']);
    assert.deepEqual(diagnostic.range, { start: { line: 2, character: 3 }, end: { line: 4, character: 5 } });
    assert.equal(diagnostic.severity, 1);
    assert.equal(diagnostic.code, 'type');
});

test('Unicode code-point compiler columns convert to UTF-16 LSP ranges', () => {
    const text = 'mes("\u{1D400}"); bad();';
    const start = text.indexOf('bad');
    const col = [...text.slice(0, start)].length + 1;
    const diagnostic = lspDiagnostic({ file: source, line: 1, col, endLine: 1, endCol: col + 3, severity: 'error', message: 'bad', stage: 'type' }, [text]);
    assert.deepEqual(diagnostic.range, { start: { line: 0, character: start }, end: { line: 0, character: start + 3 } });
});

test('an explicit compiler override never falls back when the contract is missing', async () => {
    const previous = process.env.RS2_LSP_COMPILER;
    process.env.RS2_LSP_COMPILER = fileURLToPath(new URL('../diagnostics.ts', import.meta.url));
    try {
        await assert.rejects(createCompilerSession(content, engine), /does not export createCheckSession/);
    } finally {
        if (previous === undefined) delete process.env.RS2_LSP_COMPILER;
        else process.env.RS2_LSP_COMPILER = previous;
    }
});

test('source overlays restore fs.readFileSync on success and failure', { skip }, () => {
    const disk = fs.readFileSync(source, 'utf8');
    const readFile = fs.readFileSync;
    const overlays = new Map([[source, 'unsaved']]);
    assert.equal(
        withSourceText(overlays, () => fs.readFileSync(source, 'utf8')),
        'unsaved'
    );
    assert.equal(
        withSourceText(overlays, () => fs.readFileSync(pathToFileURL(source)).toString()),
        'unsaved'
    );
    assert.throws(
        () =>
            withSourceText(overlays, () => {
                throw new Error('failure');
            }),
        /failure/
    );
    assert.equal(fs.readFileSync, readFile);
    assert.equal(fs.readFileSync(source, 'utf8'), disk);
});

test('worker reports unsaved compiler errors, clears them and writes no source', { timeout: 60000, skip }, async () => {
    const checker = new Checker(content, engine);
    const original = fs.readFileSync(source, 'utf8');
    const before = fs.statSync(source).mtimeMs;
    try {
        assert.match(await checker.ready, /rs2check|createCheckSession/);
        const bad = original.replace('mes("You cut a branch', 'lsp_unknown_command("You cut a branch');
        const errors = await checker.check([{ path: source, text: bad }]);
        assert(errors.some(d => d.file === source && d.line === 63 && /lsp_unknown_command/.test(d.message)));
        assert.deepEqual(await checker.check([{ path: source }]), []);
    } finally {
        await checker.dispose();
    }
    assert.equal(fs.readFileSync(source, 'utf8'), original);
    assert.equal(fs.statSync(source).mtimeMs, before);
});

test('stdio handlers, unsaved diagnostics, newest edit and shutdown work on real content', { timeout: 120000, skip }, async t => {
    const client = new LspClient(content);
    t.after(async () => {
        try {
            await client.close();
        } catch {
            await client.kill();
        }
    });
    const initial = await client.request<{ capabilities: { renameProvider: unknown; diagnosticProvider: unknown } }>('initialize', {
        processId: process.pid,
        rootUri: pathToFileURL(content).href,
        capabilities: { window: { workDoneProgress: true }, textDocument: { diagnostic: {} } },
        workspaceFolders: [{ uri: pathToFileURL(content).href, name: 'content' }]
    });
    assert(initial.capabilities.renameProvider);
    assert(initial.capabilities.diagnosticProvider);
    client.notify('initialized');
    const original = fs.readFileSync(source, 'utf8');
    client.notify('textDocument/didOpen', { textDocument: { uri, languageId: 'runescript', version: 1, text: original } });
    const definition = await client.request<Location[]>('textDocument/definition', { textDocument: { uri }, position: { line: 52, character: 6 } });
    assert(definition.length > 0);
    assert(!definition[0].uri.endsWith('quest_zanaris.rs2'));
    const references = await client.request<Location[]>('textDocument/references', { textDocument: { uri }, position: { line: 76, character: 10 }, context: { includeDeclaration: true } });
    assert(references.length >= 3);
    const hover = await client.request<Hover>('textDocument/hover', { textDocument: { uri }, position: { line: 67, character: 2 } });
    assert.match(JSON.stringify(hover), /Protected access required/);
    const symbols = await client.request<DocumentSymbol[]>('textDocument/documentSymbol', { textDocument: { uri } });
    assert(symbols.some(symbol => symbol.name === 'cut_dramenstaff'));
    const rename = await client.request<WorkspaceEdit>('textDocument/rename', { textDocument: { uri }, position: { line: 76, character: 10 }, newName: 'lsp_preview_cut_dramenstaff' });
    assert(Object.values(rename.changes!).flat().length >= 3);
    assert.equal(fs.readFileSync(source, 'utf8'), original);
    assert.deepEqual((await client.request<{ items: Diagnostic[] }>('textDocument/diagnostic', { textDocument: { uri } })).items, []);

    const bad = original.replace('mes("You cut a branch', 'mes("\u{1D400}"); lsp_unknown_command("You cut a branch');
    client.notify('textDocument/didChange', { textDocument: { uri, version: 2 }, contentChanges: [{ text: bad }] });
    const diagnostics = await client.request<{ items: Diagnostic[] }>('textDocument/diagnostic', { textDocument: { uri } });
    assert(diagnostics.items.some(d => d.range.start.line === 62 && /lsp_unknown_command/.test(d.message)));
    assert.equal(diagnostics.items.find(d => /lsp_unknown_command/.test(d.message))!.range.start.character, 'mes("\u{1D400}"); '.length);
    const unclosed = original.replace('mes("You cut a branch from the Dramen tree.");', 'mes("You cut a branch from the Dramen tree.);');
    client.notify('textDocument/didChange', { textDocument: { uri, version: 3 }, contentChanges: [{ text: unclosed }] });
    const lexerErrors = await client.request<{ items: Diagnostic[] }>('textDocument/diagnostic', { textDocument: { uri } });
    assert(lexerErrors.items.some(d => d.code === 'parse' && /token recognition error/.test(d.message)));
    // Two edits arrive while checking. Only the newest document can be published or returned.
    client.notify('textDocument/didChange', { textDocument: { uri, version: 4 }, contentChanges: [{ text: bad.replace('lsp_unknown_command', 'lsp_obsolete_error') }] });
    const waiting = client.request<{ items: Diagnostic[] }>('textDocument/diagnostic', { textDocument: { uri } });
    client.notify('textDocument/didChange', { textDocument: { uri, version: 5 }, contentChanges: [{ text: original }] });
    assert.deepEqual((await waiting).items, []);
    client.notify('textDocument/didClose', { textDocument: { uri } });
    const clean = await client.request<{ items: Diagnostic[] }>('textDocument/diagnostic', { textDocument: { uri } });
    assert.deepEqual(clean.items, []);
    assert(client.notifications.some(message => message.method === '$/progress'));
    assert.equal(fs.readFileSync(source, 'utf8'), original);
    await client.close();
});

test('an unrelated cwd serves separate content roots using the server engine fallback', { timeout: 60000 }, async t => {
    const temp = fs.mkdtempSync(path.join(os.tmpdir(), 'rs2-lsp-multi-root-'));
    const cwd = path.join(temp, 'orchestrator');
    fs.mkdirSync(cwd);
    const roots = ['first', 'second'].map(name => {
        const root = path.join(temp, name, 'content');
        fs.mkdirSync(path.join(root, 'scripts'), { recursive: true });
        fs.writeFileSync(path.join(root, 'scripts/engine.rs2'), '[command,mes](string $text)\n[command,p_delay](int $delay)\n');
        fs.writeFileSync(path.join(root, 'scripts/test.npc'), '[test_npc]\nname=Test NPC\n');
        fs.writeFileSync(path.join(root, 'scripts/test.rs2'), `[opnpc1,test_npc]\nmes("${name}");\np_delay(1);\n`);
        return root;
    });
    const client = new LspClient(cwd);
    t.after(async () => {
        try {
            await client.close();
        } catch {
            await client.kill();
        } finally {
            fs.rmSync(temp, { recursive: true, force: true });
        }
    });
    const initial = await client.request<{ capabilities: { workspace: { workspaceFolders: { supported: boolean; changeNotifications: boolean } } } }>('initialize', {
        processId: process.pid,
        rootUri: pathToFileURL(cwd).href,
        capabilities: {}
    });
    assert.equal(initial.capabilities.workspace.workspaceFolders.supported, true);
    assert.equal(initial.capabilities.workspace.workspaceFolders.changeNotifications, true);
    client.notify('initialized');
    for (const root of roots) {
        client.notify('workspace/didChangeWorkspaceFolders', { event: { added: [{ uri: pathToFileURL(root).href, name: 'content' }], removed: [] } });
        const file = path.join(root, 'scripts/test.rs2');
        const document = { uri: pathToFileURL(file).href };
        client.notify('textDocument/didOpen', { textDocument: { ...document, languageId: 'runescript', version: 1, text: fs.readFileSync(file, 'utf8') } });
        assert.deepEqual((await client.request<{ items: Diagnostic[] }>('textDocument/diagnostic', { textDocument: document })).items, []);
        const definitions = await client.request<Location[]>('textDocument/definition', { textDocument: document, position: { line: 1, character: 1 } });
        assert.equal(definitions.length, 1);
        assert.equal(definitions[0].uri, pathToFileURL(path.join(root, 'scripts/engine.rs2')).href);
    }
    const symbols = await client.request<SymbolInformation[]>('workspace/symbol', { query: 'p_delay' });
    assert.equal(symbols.length, 2);
    assert.deepEqual(new Set(symbols.map(symbol => symbol.location.uri)), new Set(roots.map(root => pathToFileURL(path.join(root, 'scripts/engine.rs2')).href)));
    await client.close();
});

test('compiler startup failure is an explicit diagnostics failure, not a clean result', { timeout: 60000, skip }, async t => {
    const client = new LspClient(content, { ...process.env, RS2_LSP_COMPILER: fileURLToPath(new URL('../diagnostics.ts', import.meta.url)) });
    t.after(async () => {
        try {
            await client.close();
        } catch {
            await client.kill();
        }
    });
    await client.request('initialize', { processId: process.pid, rootUri: pathToFileURL(content).href, capabilities: {} });
    client.notify('initialized');
    await assert.rejects(client.request('textDocument/diagnostic', { textDocument: { uri } }), /does not export createCheckSession/);
    assert(!client.notifications.some(message => message.method === 'textDocument/publishDiagnostics'));
});

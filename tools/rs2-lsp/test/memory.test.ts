import assert from 'node:assert/strict';
import { once } from 'node:events';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath, pathToFileURL } from 'node:url';
import type { Diagnostic, Hover, Location, SymbolInformation } from 'vscode-languageserver/node.js';
import { sourceFiles } from '../project.js';
import { LspClient, missingContentReason } from './client.js';

interface MemorySample {
    kind: 'runescript-memory';
    id: number;
    error?: string;
    label: string;
    usage: { rss: number; heapUsed: number; external: number; arrayBuffers: number };
    peakRss: number;
    workers: { active: number; started: number; stopped: number; maxActive: number };
}
const mib = 1024 * 1024;
const engine = path.resolve(fileURLToPath(new URL('../../..', import.meta.url)));
const corpus = path.resolve(engine, '../content');
const relativeScript = 'scripts/quests/quest_zanaris/scripts/quest_zanaris.rs2';
const url = (file: string) => pathToFileURL(file).href;

async function memory(client: LspClient, label: string, id: number): Promise<MemorySample> {
    const reply = once(client.child, 'message', { signal: AbortSignal.timeout(15000) });
    assert(client.child.send);
    client.child.send({ kind: 'runescript-memory', id });
    const [message] = await reply;
    const sample = message as MemorySample;
    assert.equal(sample.kind, 'runescript-memory');
    assert.equal(sample.id, id);
    assert.equal(sample.error, undefined);
    return { ...sample, label };
}

test('six real-content roots stay bounded, stop evicted workers and restore unsaved buffers', { timeout: 180000, skip: missingContentReason(engine) }, async t => {
    const temp = fs.mkdtempSync(path.join(os.tmpdir(), 'rs2-lsp-memory-'));
    const cwd = path.join(temp, 'orchestrator');
    fs.mkdirSync(cwd);
    const files = sourceFiles(corpus);
    const roots = Array.from({ length: 6 }, (_, index) => path.join(temp, `root-${index}`, 'content'));
    // Copies are private test fixtures. The actual content corpus is never changed.
    for (const root of roots) {
        for (const file of files) {
            const target = path.join(root, path.relative(corpus, file));
            fs.mkdirSync(path.dirname(target), { recursive: true });
            fs.copyFileSync(file, target, fs.constants.COPYFILE_FICLONE);
        }
    }
    const client = new LspClient(cwd, process.env, { ipc: true, nodeArgs: ['--import', fileURLToPath(new URL('./memory-probe.mjs', import.meta.url))] });
    t.after(async () => {
        try {
            await client.close();
        } catch {
            await client.kill();
        }
        fs.rmSync(temp, { recursive: true, force: true });
    });
    await client.request('initialize', { processId: process.pid, rootUri: url(cwd), capabilities: {} });
    client.notify('initialized');
    const samples = [await memory(client, 'baseline', 0)];
    const original = fs.readFileSync(path.join(corpus, relativeScript), 'utf8');
    const overlay = original.replaceAll('cut_dramenstaff', 'lsp_resident_staff').replace('mes("You cut a branch', 'lsp_resident_error("You cut a branch');
    assert.notEqual(overlay, original);
    const documents = roots.map(root => ({ uri: url(path.join(root, relativeScript)) }));
    const position = { line: 67, character: 2 };
    const checkSample = (sample: MemorySample) => {
        assert(sample.usage.heapUsed - samples[0].usage.heapUsed < 512 * mib, `Retained main heap exceeded 512 MiB: ${JSON.stringify(sample)}`);
        assert(sample.peakRss < 3072 * mib, `Process/worker RSS exceeded 3 GiB: ${JSON.stringify(sample)}`);
        assert(sample.workers.active <= 1, JSON.stringify(sample));
        assert(sample.workers.maxActive <= 1, JSON.stringify(sample));
    };
    for (let index = 0; index < roots.length; index++) {
        const root = roots[index];
        const textDocument = documents[index];
        client.notify('workspace/didChangeWorkspaceFolders', { event: { added: [{ uri: url(root), name: `root-${index}` }], removed: [] } });
        client.notify('textDocument/didOpen', { textDocument: { ...textDocument, languageId: 'runescript', version: 1, text: index === 0 ? overlay : original } });
        const [hover, definitions, references] = await Promise.all([
            client.request<Hover>('textDocument/hover', { textDocument, position }),
            client.request<Location[]>('textDocument/definition', { textDocument, position }),
            client.request<Location[]>('textDocument/references', { textDocument, position, context: { includeDeclaration: true } })
        ]);
        assert.match(JSON.stringify(hover), /Protected access required/);
        assert.equal(definitions[0].uri, url(path.join(root, 'scripts/engine.rs2')));
        assert(references.length > 1000 && references.every(reference => reference.uri.startsWith(url(root) + '/')));
        const diagnostics = await client.request<{ items: Diagnostic[] }>('textDocument/diagnostic', { textDocument });
        if (index === 0) assert(diagnostics.items.some(item => /lsp_resident_error/.test(item.message)));
        else assert.deepEqual(diagnostics.items, []);
        const sample = await memory(client, `root-${index + 1}`, index + 1);
        samples.push(sample);
        checkSample(sample);
    }
    assert(samples.at(-1)!.workers.stopped >= 5);
    // No checkpoint GC occurs inside this wave. It repeats the reviewer's parallel-root pattern.
    const started = performance.now();
    await Promise.all(
        documents.map(async (textDocument, index) => {
            const [hover, definitions] = await Promise.all([client.request<Hover>('textDocument/hover', { textDocument, position }), client.request<Location[]>('textDocument/definition', { textDocument, position })]);
            assert.match(JSON.stringify(hover), /Protected access required/);
            assert.equal(definitions[0].uri, url(path.join(roots[index], 'scripts/engine.rs2')));
        })
    );
    const parallelMs = performance.now() - started;
    assert(parallelMs < 20000, `Six-root parallel navigation exceeded 20 seconds: ${parallelMs}`);
    samples.push(await memory(client, 'parallel-six', samples.length));
    checkSample(samples.at(-1)!);
    const symbols = await client.request<SymbolInformation[]>('workspace/symbol', { query: 'lsp_resident_staff' });
    assert.equal(symbols.length, 1);
    assert.equal(symbols[0].location.uri, documents[0].uri);
    const restored = await client.request<{ items: Diagnostic[] }>('textDocument/diagnostic', { textDocument: documents[0] });
    assert(
        restored.items.some(item => /lsp_resident_error/.test(item.message)),
        'Eviction lost the open unsaved compiler overlay'
    );
    client.notify('textDocument/didChange', { textDocument: { ...documents[0], version: 2 }, contentChanges: [{ text: original }] });
    assert.deepEqual((await client.request<{ items: Diagnostic[] }>('textDocument/diagnostic', { textDocument: documents[0] })).items, []);
    samples.push(await memory(client, 'rehydrated-and-cleared', samples.length));
    checkSample(samples.at(-1)!);
    const result = { roots: roots.length, filesPerRoot: files.length, bounds: { residentRoots: 1, mainHeapDeltaMiB: 512, processRssMiB: 3072 }, parallelMs, samples };
    t.diagnostic(JSON.stringify(result));
    if (process.env.RS2_LSP_MEMORY_REPORT) fs.writeFileSync(process.env.RS2_LSP_MEMORY_REPORT, JSON.stringify(result, null, 2) + '\n');
    assert.equal(client.stderr, '');
});

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import {
    createConnection,
    DidChangeWorkspaceFoldersNotification,
    DiagnosticSeverity,
    DocumentDiagnosticReportKind,
    ErrorCodes,
    ProposedFeatures,
    ResponseError,
    TextDocuments,
    TextDocumentSyncKind,
    WorkDoneProgress,
    type Diagnostic,
    type InitializeParams
} from 'vscode-languageserver/node.js';
import { TextDocument } from 'vscode-languageserver-textdocument';
import { Checker } from './checker.js';
import { EngineCompatibilityError, type ChangedFile } from './compiler.js';
import { lspDiagnostic } from './diagnostics.js';
import { Handlers } from './handlers.js';
import { SymbolIndex } from './indexer.js';
import { findContentRoot, resolveEngineDir, sourceFiles } from './project.js';

const connection = createConnection(ProposedFeatures.all);
const documents = new TextDocuments(TextDocument);
const projects = new Map<string, Promise<Project>>();
const roots = new Set<string>();
let supportsProgress = false;
let initialized = false;
let shuttingDown = false;
let tokenSequence = 0;

async function progress(title: string): Promise<() => void> {
    if (!supportsProgress) return () => {};
    const token = `rs2-${++tokenSequence}`;
    await connection.sendRequest('window/workDoneProgress/create', { token });
    connection.sendProgress(WorkDoneProgress.type, token, { kind: 'begin', title, cancellable: false });
    return () => {
        connection.sendProgress(WorkDoneProgress.type, token, { kind: 'end' });
    };
}

class Project {
    private indexState?: SymbolIndex;
    private handlerState?: Handlers;
    readonly checker: Checker;
    diagnostics = new Map<string, Diagnostic[]>();
    failure?: Error;
    compatibilityWarning?: Diagnostic;
    private readonly changed = new Map<string, ChangedFile>();
    private revision = 0;
    private needsCheck = true;
    private running?: Promise<void>;
    private timer?: NodeJS.Timeout;
    private disposed = false;

    private constructor(
        readonly root: string,
        readonly engine: string
    ) {
        connection.console.info(`RuneScript ${root}: selected engine ${engine}`);
        this.checker = new Checker(root, engine);
        // Navigation needs engine metadata, not the compiler's heavier initialization.
        this.checker.ready.then(
            backend => {
                if (!this.disposed) connection.console.info(`RuneScript ${root}: engine ${engine}; diagnostics: ${backend}`);
            },
            error => {
                if (this.disposed) return;
                if (error instanceof EngineCompatibilityError) this.warnIncompatible(error);
                else this.failure = error;
            }
        );
    }
    static async create(root: string): Promise<Project> {
        const done = await progress(`Loading RuneScript: ${path.basename(path.dirname(root))}`);
        let current: Project | undefined;
        try {
            current = new Project(root, resolveEngineDir(root));
            const index = new SymbolIndex(await current.checker.dialect);
            for (const file of sourceFiles(root)) index.update(pathToFileURL(file).href, fs.readFileSync(file, 'utf8'));
            current.indexState = index;
            connection.console.info(`RuneScript ${root}: ${index.fileUris().length} indexed files; engine ${current.engine}`);
            current.schedule(0);
            return current;
        } catch (error) {
            if (current && error instanceof EngineCompatibilityError) {
                current.warnIncompatible(error);
                return current;
            }
            await current?.dispose();
            throw error;
        } finally {
            done();
        }
    }
    get index(): SymbolIndex {
        if (!this.indexState) throw new ResponseError(-32803, this.failure?.message ?? `RuneScript index unavailable for ${this.root}`);
        return this.indexState;
    }
    get handlers(): Handlers {
        if (this.compatibilityWarning) throw new ResponseError(-32803, this.compatibilityWarning.message);
        return (this.handlerState ??= new Handlers(this.index));
    }
    private warnIncompatible(error: EngineCompatibilityError): void {
        if (this.compatibilityWarning || this.disposed) return;
        this.failure = error;
        this.needsCheck = false;
        this.changed.clear();
        clearTimeout(this.timer);
        const uri = pathToFileURL(path.join(this.root, 'scripts/engine.rs2')).href;
        const range = { start: { line: 0, character: 0 }, end: { line: 0, character: 0 } };
        this.compatibilityWarning = {
            range,
            severity: DiagnosticSeverity.Warning,
            source: 'runescript',
            code: 'engine-incompatible',
            message: `RuneScript support is disabled for ${this.root}. ${error.message} No fallback engine is used.`,
            relatedInformation: [{ location: { uri, range }, message: `Selected engine: ${this.engine}` }]
        };
        this.diagnostics = new Map([[uri, [this.compatibilityWarning]]]);
        connection.sendDiagnostics({ uri, diagnostics: [this.compatibilityWarning] });
        connection.console.warn(this.compatibilityWarning.message);
    }
    update(uri: string, text?: string): void {
        if (this.compatibilityWarning) return;
        const file = fileURLToPath(uri);
        if (text !== undefined) this.index.update(uri, text);
        else if (fs.existsSync(file) && fs.statSync(file).isFile()) this.index.update(uri, fs.readFileSync(file, 'utf8'));
        else this.index.remove(uri);
        this.changed.set(file, text === undefined ? { path: file } : { path: file, text });
        this.revision++;
        this.needsCheck = true;
        this.schedule(250);
    }
    schedule(delay: number): void {
        if (this.disposed) return;
        clearTimeout(this.timer);
        this.timer = setTimeout(() => {
            this.timer = undefined;
            void this.flush().catch(error => connection.console.error(String(error)));
        }, delay);
    }
    async flush(): Promise<void> {
        if (this.disposed) throw new Error('RuneScript project is disposed');
        if (this.timer) {
            clearTimeout(this.timer);
            this.timer = undefined;
        }
        if (this.running) {
            await this.running;
            if (this.needsCheck) await this.flush();
            return;
        }
        if (!this.needsCheck) return;
        this.running = this.runChecks();
        try {
            await this.running;
        } finally {
            this.running = undefined;
        }
    }
    private async runChecks(): Promise<void> {
        // Only indexing announces project-loading progress. Compiler work must not hold the client's navigation gate.
        while (this.needsCheck && !this.disposed) {
            this.needsCheck = false;
            const revision = this.revision;
            const changed = [...this.changed.values()];
            this.changed.clear();
            try {
                const result = await this.checker.check(changed.length ? changed : undefined);
                if (revision !== this.revision || this.disposed) continue;
                this.failure = undefined;
                const next = new Map<string, Diagnostic[]>();
                for (const diagnostic of result) {
                    const uri = pathToFileURL(diagnostic.file).href;
                    const items = next.get(uri) ?? [];
                    const lines = this.index.lines(uri) ?? fs.readFileSync(diagnostic.file, 'utf8').split(/\r?\n/);
                    items.push(lspDiagnostic(diagnostic, lines));
                    next.set(uri, items);
                }
                const publish = new Set([
                    ...this.diagnostics.keys(),
                    ...next.keys(),
                    ...documents
                        .all()
                        .map(document => document.uri)
                        .filter(uri => findContentRoot(fileURLToPath(uri)) === this.root)
                ]);
                this.diagnostics = next;
                for (const uri of publish) connection.sendDiagnostics({ uri, version: documents.get(uri)?.version, diagnostics: next.get(uri) ?? [] });
            } catch (error) {
                if (error instanceof EngineCompatibilityError) {
                    this.warnIncompatible(error);
                    continue;
                }
                if (revision !== this.revision || this.disposed) continue;
                this.failure = error instanceof Error ? error : new Error(String(error));
                // Never replace a failed check with a clean diagnostics publication.
                connection.window.showErrorMessage(`RuneScript check failed: ${this.failure.message}`);
                connection.console.error(this.failure.stack ?? this.failure.message);
            }
        }
    }
    async dispose(): Promise<void> {
        this.disposed = true;
        clearTimeout(this.timer);
        await this.checker.dispose();
        await this.running;
    }
}

function project(root: string): Promise<Project> {
    let loading = projects.get(root);
    if (!loading) {
        loading = Project.create(root);
        projects.set(root, loading);
        loading.catch(() => {
            projects.delete(root);
        });
    }
    return loading;
}
async function forUri(uri: string): Promise<Project> {
    const root = findContentRoot(fileURLToPath(uri));
    if (!root) throw new ResponseError(ErrorCodes.InvalidParams, `No content root with scripts/engine.rs2 for ${uri}`);
    return project(root);
}
function rememberRoot(uri: string): void {
    const root = findContentRoot(fileURLToPath(uri));
    if (root) roots.add(root);
}

connection.onInitialize((params: InitializeParams) => {
    supportsProgress = params.capabilities.window?.workDoneProgress === true;
    for (const folder of params.workspaceFolders ?? []) rememberRoot(folder.uri);
    if (params.rootUri) rememberRoot(params.rootUri);
    if (!roots.size) {
        const root = findContentRoot(process.cwd());
        if (root) roots.add(root);
    }
    return {
        serverInfo: { name: 'Fairy Ring RuneScript', version: '1.0.0' },
        capabilities: {
            positionEncoding: 'utf-16',
            textDocumentSync: { openClose: true, change: TextDocumentSyncKind.Incremental, save: { includeText: true } },
            definitionProvider: true,
            referencesProvider: true,
            hoverProvider: true,
            documentSymbolProvider: true,
            workspaceSymbolProvider: true,
            renameProvider: { prepareProvider: true },
            diagnosticProvider: { interFileDependencies: true, workspaceDiagnostics: false },
            workspace: { workspaceFolders: { supported: true, changeNotifications: true } }
        }
    };
});
connection.onInitialized(() => {
    initialized = true;
    for (const root of roots) void project(root).catch(error => connection.window.showErrorMessage(String(error)));
});
connection.onNotification(DidChangeWorkspaceFoldersNotification.type, async ({ event }) => {
    for (const folder of event.added) {
        rememberRoot(folder.uri);
        const root = findContentRoot(fileURLToPath(folder.uri));
        if (root) await project(root);
    }
    for (const folder of event.removed) {
        const root = findContentRoot(fileURLToPath(folder.uri));
        if (!root) continue;
        roots.delete(root);
        const pending = projects.get(root);
        if (pending) {
            projects.delete(root);
            await (await pending).dispose();
        }
    }
});

documents.onDidChangeContent(async event => {
    if (!initialized || shuttingDown) return;
    try {
        (await forUri(event.document.uri)).update(event.document.uri, event.document.getText());
    } catch (error) {
        connection.window.showErrorMessage(String(error));
    }
});
documents.onDidSave(async event => {
    if (shuttingDown) return;
    // A save keeps the open buffer authoritative until didClose.
    try {
        (await forUri(event.document.uri)).update(event.document.uri, event.document.getText());
    } catch (error) {
        connection.window.showErrorMessage(String(error));
    }
});
documents.onDidClose(async event => {
    if (shuttingDown) return;
    try {
        (await forUri(event.document.uri)).update(event.document.uri);
    } catch (error) {
        connection.console.error(String(error));
    }
});
connection.onDidChangeWatchedFiles(async event => {
    for (const change of event.changes) {
        if (documents.get(change.uri)) continue;
        const root = findContentRoot(fileURLToPath(change.uri));
        if (root) (await project(root)).update(change.uri);
    }
});

function reconcileDocument(current: Project, uri: string): void {
    // didChange's async root lookup must not let requests observe the previous editor buffer.
    const open = documents.get(uri);
    if (open && !current.compatibilityWarning && current.index.text(uri) !== open.getText()) current.update(uri, open.getText());
}
async function handlers(uri: string): Promise<Handlers> {
    const current = await forUri(uri);
    reconcileDocument(current, uri);
    return current.handlers;
}
connection.onDefinition(async params => (await handlers(params.textDocument.uri)).definition(params.textDocument.uri, params.position));
connection.onReferences(async params => (await handlers(params.textDocument.uri)).references(params.textDocument.uri, params.position, params.context.includeDeclaration));
connection.onHover(async params => (await handlers(params.textDocument.uri)).hover(params.textDocument.uri, params.position));
connection.onDocumentSymbol(async params => (await handlers(params.textDocument.uri)).documentSymbols(params.textDocument.uri));
connection.onWorkspaceSymbol(async params => {
    const loaded = await Promise.all([...new Set([...roots, ...projects.keys()])].map(project));
    return loaded.flatMap(current => (current.compatibilityWarning ? [] : current.handlers.workspaceSymbols(params.query)));
});
connection.onPrepareRename(async params => (await handlers(params.textDocument.uri)).prepareRename(params.textDocument.uri, params.position));
connection.onRenameRequest(async params => (await handlers(params.textDocument.uri)).rename(params.textDocument.uri, params.position, params.newName));
connection.languages.diagnostics.on(async params => {
    const current = await forUri(params.textDocument.uri);
    reconcileDocument(current, params.textDocument.uri);
    await current.flush();
    if (current.compatibilityWarning) return { kind: DocumentDiagnosticReportKind.Full, items: [current.compatibilityWarning] };
    if (current.failure) throw new ResponseError(-32803, current.failure.message);
    return { kind: DocumentDiagnosticReportKind.Full, items: current.diagnostics.get(params.textDocument.uri) ?? [] };
});
connection.onShutdown(async () => {
    shuttingDown = true;
    await Promise.all(
        [...projects.values()].map(async pending => {
            await (await pending).dispose();
        })
    );
    projects.clear();
});

documents.listen(connection);
connection.listen();

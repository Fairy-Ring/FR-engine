import fs from 'node:fs';
import { syncBuiltinESMExports, createRequire } from 'node:module';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const CHECKER_ENGINE_DIR = path.resolve(import.meta.dirname, '../..');

export class EngineCompatibilityError extends Error {
    constructor(message: string) {
        super(message);
        this.name = 'EngineCompatibilityError';
    }
}
/** Compiler fork contract. Positions are 1-based, with an exclusive end. */
export interface Rs2Diagnostic {
    file: string;
    line: number;
    col: number;
    endLine: number;
    endCol: number;
    severity: 'error' | 'warning' | 'info' | 'hint';
    message: string;
    stage: 'parse' | 'type' | 'codegen' | 'pointer';
}
export interface ChangedFile {
    path: string;
    text?: string;
}
export interface CheckSession {
    check(changed?: ChangedFile[]): Rs2Diagnostic[];
    dispose(): void;
}
interface LegacyResult {
    diagnostics: { file: string; line: number; column: number; severity: Rs2Diagnostic['severity']; kind: string; message: string }[];
    internalError: Error | null;
    unparsed: string[];
}
interface SymbolBuild {
    symbols: Record<string, unknown>;
    problems: { file: string; line: number; column: number; message: string }[];
}
type ForkFactory = (opts: { sourcePaths: string[]; symbols: Record<string, unknown> }) => CheckSession;

/** Overlay only inside the compiler worker. Never write the content tree to check editor buffers. */
export function withSourceText<T>(overlays: ReadonlyMap<string, string>, run: () => T): T {
    const original = fs.readFileSync;
    fs.readFileSync = ((file: fs.PathOrFileDescriptor, options?: unknown) => {
        const name = typeof file === 'string' ? path.resolve(file) : file instanceof URL ? fileURLToPath(file) : Buffer.isBuffer(file) ? path.resolve(file.toString()) : undefined;
        const text = name === undefined ? undefined : overlays.get(name);
        if (text === undefined) return Reflect.apply(original, fs, [file, options]);
        const encoding = typeof options === 'string' ? options : (options as { encoding?: string } | undefined)?.encoding;
        return encoding ? text : Buffer.from(text);
    }) as typeof fs.readFileSync;
    syncBuiltinESMExports();
    try {
        return run();
    } finally {
        fs.readFileSync = original;
        syncBuiltinESMExports();
    }
}

/** This is the only module that knows about rs2check or the fork's module layout. */
export async function createCompilerSession(contentRoot: string, engineDir: string): Promise<{ session: CheckSession; backend: string }> {
    // Code and compiler come from the launcher. The worker's tsconfig binds engine-source aliases to engineDir.
    const require = createRequire(path.join(CHECKER_ENGINE_DIR, 'package.json'));
    const override = process.env.RS2_LSP_COMPILER;
    const compilerPath = override ? (override.startsWith('file:') ? override : pathToFileURL(path.resolve(contentRoot, override)).href) : pathToFileURL(require.resolve('@lostcityrs/runescript')).href;
    const compiler = (await import(compilerPath)) as { createCheckSession?: ForkFactory };
    if (override && typeof compiler.createCheckSession !== 'function') throw new Error(`RS2_LSP_COMPILER does not export createCheckSession: ${override}`);
    let buildSymbols: (root: string) => SymbolBuild;
    try {
        ({ buildSymbols } = (await import(pathToFileURL(path.join(CHECKER_ENGINE_DIR, 'tools/rs2check-symbols.ts')).href)) as { buildSymbols(root: string): SymbolBuild });
    } catch (error) {
        throw new EngineCompatibilityError(`Cannot load engine sources at ${engineDir}: ${error instanceof Error ? error.message : String(error)}`);
    }
    const overlays = new Map<string, string>();
    let disposed = false;
    let forkSession: CheckSession | undefined;
    const sessionSymbols: Record<string, unknown> = {};
    const factory = compiler.createCheckSession;
    if (!factory && fs.realpathSync(engineDir) !== fs.realpathSync(CHECKER_ENGINE_DIR)) {
        throw new EngineCompatibilityError(`Checking engine sources at ${engineDir} requires createCheckSession in the launcher engine's compiler.`);
    }
    const legacy = factory ? undefined : ((await import(pathToFileURL(path.join(CHECKER_ENGINE_DIR, 'tools/rs2check.ts')).href)) as { checkContent(root: string): LegacyResult });
    return {
        backend: factory ? 'createCheckSession' : 'rs2check (whole-program; end = start)',
        session: {
            check(changed) {
                if (disposed) throw new Error('Compiler session is disposed');
                for (const file of changed ?? []) {
                    const name = path.resolve(file.path);
                    if (file.text === undefined) overlays.delete(name);
                    else overlays.set(name, file.text);
                }
                return withSourceText(overlays, () => {
                    if (!factory) {
                        const result = legacy!.checkContent(contentRoot);
                        if (result.internalError) throw result.internalError;
                        if (result.unparsed.length) throw new Error(`Unrecognized compiler output: ${result.unparsed.join('\n')}`);
                        return result.diagnostics.map(d => ({
                            file: d.file,
                            line: d.line,
                            col: d.column,
                            endLine: d.line,
                            endCol: d.column,
                            severity: d.severity,
                            message: d.message,
                            stage: d.kind === 'SYNTAX_ERROR' || d.kind === 'CONFIG' ? 'parse' : /pointer|\] required here\./.test(d.message) ? 'pointer' : 'type'
                        }));
                    }
                    let build: SymbolBuild;
                    try {
                        build = buildSymbols(contentRoot);
                    } catch (error) {
                        throw new EngineCompatibilityError(`Cannot use engine sources at ${engineDir}: ${error instanceof Error ? error.message : String(error)}`);
                    }
                    // The fork retains this record and rebuilds semantics against its current tables.
                    for (const key of Object.keys(sessionSymbols)) delete sessionSymbols[key];
                    Object.assign(sessionSymbols, build.symbols);
                    forkSession ??= factory({ sourcePaths: [path.join(contentRoot, 'scripts')], symbols: sessionSymbols });
                    const diagnostics = forkSession.check(changed?.filter(file => file.path.endsWith('.rs2')));
                    for (const problem of build.problems) diagnostics.push({ file: problem.file, line: problem.line, col: problem.column, endLine: problem.line, endCol: problem.column, severity: 'error', message: problem.message, stage: 'parse' });
                    return diagnostics;
                });
            },
            dispose() {
                disposed = true;
                overlays.clear();
                forkSession?.dispose();
            }
        }
    };
}

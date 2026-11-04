/**
 * rs2check: run only the RuneScript compiler (@lostcityrs/runescript) over a content tree and print what it finds as
 * `path:line:col: severity: message`. It writes no pack, no script.dat and nothing under data/.
 *
 *   npx tsx tools/rs2check.ts --content ../content
 *   npx tsx tools/rs2check.ts --content ../content --only 'scripts/quests/quest_zanaris/**'
 *
 * Exit status: 0 no errors, 1 at least one error (including an internal compiler failure), 2 bad usage.
 *
 * How it differs from `npm run build`: the build packs every config, then calls the compiler with symbol tables read
 * from that pack. Here the tables come from the config sources (tools/rs2check-symbols.ts) and the compiler's script
 * writer points at /dev/null, so the run is read-only and takes seconds. The compiler itself is the same one, with
 * the same default options as tools/pack/Compiler.ts.
 *
 * Compiler behaviour you inherit: it parses every .rs2 file under <content>/scripts on every run (cross-file procs
 * need that), so --only only filters what is reported, and it stops after the first stage that finds errors
 * (syntax, then types, then code generation, then pointers), so fixing one batch can reveal the next.
 */
import fs from 'fs';
import os from 'os';
import path from 'path';
import util, { parseArgs } from 'util';

import { CompileServerScript } from '@lostcityrs/runescript';

import Environment from '#/util/Environment.js';
import { buildSymbols, type SymbolTables } from '#tools/rs2check-symbols.js';

export type Severity = 'error' | 'warning' | 'info' | 'hint';

export type DiagnosticNote = { file: string; line: number; column: number; message: string; context: string[] };

export type Diagnostic = {
    /** Absolute path. */
    file: string;
    /** 1-based. */
    line: number;
    /** 1-based. */
    column: number;
    severity: Severity;
    /** The compiler's own type (ERROR, SYNTAX_ERROR, WARNING, INFO, HINT), CONFIG for a config source the symbol tables could not use. */
    kind: string;
    message: string;
    /** The compiler's echo of the source line and its caret line, when it printed them. */
    context: string[];
    notes: DiagnosticNote[];
};

export type CheckResult = {
    diagnostics: Diagnostic[];
    /** Output the compiler printed that is not a diagnostic. */
    unparsed: string[];
    /** Set when the compiler threw instead of reporting (for example a command declared without an opcode). */
    internalError: Error | null;
    scriptCount: number;
    timings: { symbolsMs: number; compileMs: number; totalMs: number };
};

const SEVERITY: Record<string, Severity> = { ERROR: 'error', SYNTAX_ERROR: 'error', WARNING: 'warning', INFO: 'info', HINT: 'hint' };

// The default diagnostics handler of @lostcityrs/runescript prints `${name}:${line}:${column}: ${type}: ${message}`,
// then the source line and a caret line, each prefixed with `    > `, and calls process.exit(1) if any diagnostic was an error.
const HEADER = /^(.+?):(\d+):(\d+): (ERROR|SYNTAX_ERROR|WARNING|INFO|HINT|NOTE): (.*)$/s;
const CONTEXT_PREFIX = '    > ';

export function parseCompilerOutput(lines: string[]): { diagnostics: Diagnostic[]; unparsed: string[] } {
    const diagnostics: Diagnostic[] = [];
    const unparsed: string[] = [];
    let current: Diagnostic | null = null;
    let target: { context: string[] } | null = null;

    for (const line of lines) {
        const header = HEADER.exec(line);
        if (header) {
            const [, file, lineNumber, column, type, message] = header;
            if (type === 'NOTE') {
                if (current) {
                    const note: DiagnosticNote = { file, line: parseInt(lineNumber), column: parseInt(column), message, context: [] };
                    current.notes.push(note);
                    target = note;
                } else {
                    unparsed.push(line);
                }
                continue;
            }

            current = { file, line: parseInt(lineNumber), column: parseInt(column), severity: SEVERITY[type], kind: type, message, context: [], notes: [] };
            diagnostics.push(current);
            target = current;
        } else if (line.startsWith(CONTEXT_PREFIX) && target) {
            target.context.push(line.substring(CONTEXT_PREFIX.length));
        } else if (current && target === current && current.context.length === 0) {
            // a message that contains a line break
            current.message += `\n${line}`;
        } else {
            unparsed.push(line);
        }
    }

    return { diagnostics, unparsed };
}

class CompilerExit extends Error {
    constructor(readonly code: number) {
        super(`process.exit(${code})`);
    }
}

type CompilerRun = { lines: string[]; internalError: Error | null };

// CompileServerScript reports through console.log and ends a failed run with process.exit(1); the package exports no
// hook for either, so both are replaced for the length of the call.
function runCompiler(contentDir: string, symbols: SymbolTables): CompilerRun {
    const lines: string[] = [];
    const log = console.log;
    const exit = process.exit;
    let internalError: Error | null = null;

    console.log = (...args: unknown[]) => {
        lines.push(util.format(...args));
    };
    process.exit = ((code?: number) => {
        throw new CompilerExit(code ?? 0);
    }) as typeof process.exit;

    try {
        CompileServerScript({
            sourcePaths: [path.join(contentDir, 'scripts')],
            symbols,
            // The writer is always one of the two built-in ones. The js5 writer keeps its output in memory and writes a single
            // file when the run ends; /dev/null makes that a no-op. (The jag writer would write script.dat and script.idx.)
            writer: { js5: { output: os.devNull } }
        });
    } catch (err) {
        if (!(err instanceof CompilerExit)) {
            internalError = err instanceof Error ? err : new Error(String(err));
        }
    } finally {
        console.log = log;
        process.exit = exit;
    }

    return { lines, internalError };
}

export function checkContent(contentDir: string): CheckResult {
    const started = performance.now();

    const build = buildSymbols(contentDir);
    const symbolsDone = performance.now();

    const run = runCompiler(contentDir, build.symbols);
    const compileDone = performance.now();

    const parsed = parseCompilerOutput(run.lines);
    const all = parsed.diagnostics;
    for (const problem of build.problems) {
        all.push({ file: problem.file, line: problem.line, column: problem.column, severity: 'error', kind: 'CONFIG', message: problem.message, context: [], notes: [] });
    }

    all.sort((a, b) => (a.file < b.file ? -1 : a.file > b.file ? 1 : a.line - b.line || a.column - b.column));

    // a shared label or proc with a pointer problem is reported once per caller, each time with the same hint at the callee
    const key = (d: Diagnostic) => `${d.file}:${d.line}:${d.column}:${d.severity}:${d.message}`;
    const diagnostics = all.filter((d, i) => i === 0 || key(d) !== key(all[i - 1]));

    return {
        diagnostics,
        unparsed: parsed.unparsed,
        internalError: run.internalError,
        scriptCount: build.scriptCount,
        timings: { symbolsMs: symbolsDone - started, compileMs: compileDone - symbolsDone, totalMs: compileDone - started }
    };
}

/** Does `file` match one of the glob patterns? A pattern is tried against the path relative to the content dir, to the working dir, and the absolute path. */
export function matchesOnly(file: string, contentDir: string, patterns: string[]): boolean {
    const candidates = [path.relative(contentDir, file), path.relative(process.cwd(), file), file].map(candidate => candidate.split(path.sep).join('/'));
    return patterns.some(pattern => candidates.some(candidate => path.matchesGlob(candidate, pattern)));
}

export function formatDiagnostic(diagnostic: Diagnostic, relativeTo: string | null, withContext: boolean): string {
    const display = (file: string) => (relativeTo === null ? file : path.relative(relativeTo, file));
    const indent = (text: string) => text.replace(/\n/g, '\n    ');

    let text = `${display(diagnostic.file)}:${diagnostic.line}:${diagnostic.column}: ${diagnostic.severity}: ${indent(diagnostic.message)}`;
    if (withContext && diagnostic.context.length) {
        text += diagnostic.context.map(line => `\n    > ${line}`).join('');
    }

    for (const note of diagnostic.notes) {
        text += `\n${display(note.file)}:${note.line}:${note.column}: note: ${indent(note.message)}`;
        if (withContext && note.context.length) {
            text += note.context.map(line => `\n    > ${line}`).join('');
        }
    }

    return text;
}

const USAGE = `usage: npx tsx tools/rs2check.ts [--content <dir>] [--only <glob>]... [--json] [--context] [--relative] [--quiet] [--timing] [--repeat <n>]

  --content <dir>   content tree to check (default: BUILD_SRC_DIR from .env, else ../content)
  --only <glob>     report only diagnostics in matching files; repeatable. The whole tree is still compiled, so errors in other files
                    (a proc you renamed, say) are counted on stderr but do not change the exit status.
                    A glob is matched against the path relative to the content dir, relative to the working dir, and absolute.
  --json            print one JSON document instead of text lines
  --context         print the compiler's source line and caret under each diagnostic
  --relative        print paths relative to the content dir instead of absolute
  --quiet           no summary line on stderr
  --timing          print per-phase timings on stderr
  --repeat <n>      run the whole check n times in this process and time each run (warm-process cost); output is from the last run

exit status: 0 no errors, 1 errors, 2 usage`;

function main(argv: string[]): number {
    let args;
    try {
        args = parseArgs({
            args: argv,
            options: {
                content: { type: 'string' },
                only: { type: 'string', multiple: true },
                json: { type: 'boolean', default: false },
                context: { type: 'boolean', default: false },
                relative: { type: 'boolean', default: false },
                quiet: { type: 'boolean', default: false },
                timing: { type: 'boolean', default: false },
                repeat: { type: 'string', default: '1' },
                help: { type: 'boolean', short: 'h', default: false }
            },
            allowPositionals: false
        }).values;
    } catch (err) {
        console.error(`rs2check: ${err instanceof Error ? err.message : err}\n${USAGE}`);
        return 2;
    }

    if (args.help) {
        console.log(USAGE);
        return 0;
    }

    const repeat = Number(args.repeat);
    if (!Number.isInteger(repeat) || repeat < 1) {
        console.error(`rs2check: --repeat needs a positive integer\n${USAGE}`);
        return 2;
    }

    const contentDir = path.resolve(args.content ?? Environment.BUILD_SRC_DIR);
    if (!fs.existsSync(path.join(contentDir, 'scripts'))) {
        console.error(`rs2check: ${contentDir}/scripts does not exist; pass the content tree with --content`);
        return 2;
    }

    let result!: CheckResult;
    for (let run = 1; run <= repeat; run++) {
        result = checkContent(contentDir);
        if (args.timing || repeat > 1) {
            const { symbolsMs, compileMs, totalMs } = result.timings;
            console.error(`rs2check: run ${run}/${repeat}: symbols ${symbolsMs.toFixed(0)} ms, compile ${compileMs.toFixed(0)} ms, total ${totalMs.toFixed(0)} ms`);
        }
    }

    const only = args.only ?? [];
    const shown = only.length ? result.diagnostics.filter(diagnostic => matchesOnly(diagnostic.file, contentDir, only)) : result.diagnostics;
    const count = (severity: Severity) => shown.filter(diagnostic => diagnostic.severity === severity).length;
    const errors = count('error');
    const failed = errors > 0 || result.internalError !== null;
    // --only filters the report, not the compile: a change here can break a file that is not shown
    const hiddenErrors = result.diagnostics.filter(diagnostic => diagnostic.severity === 'error').length - errors;

    if (args.json) {
        const summary = {
            errors,
            warnings: count('warning'),
            infos: count('info'),
            hints: count('hint'),
            scripts: result.scriptCount,
            hiddenByOnly: { errors: hiddenErrors, total: result.diagnostics.length - shown.length },
            timingsMs: result.timings
        };
        console.log(JSON.stringify({ content: contentDir, diagnostics: shown, summary, internalError: result.internalError?.message ?? null, unparsedOutput: result.unparsed }, null, 2));
    } else {
        for (const diagnostic of shown) {
            console.log(formatDiagnostic(diagnostic, args.relative ? contentDir : null, args.context));
        }
    }

    for (const line of result.unparsed) {
        console.error(`rs2check: compiler output: ${line}`);
    }

    if (result.internalError) {
        console.error(`rs2check: internal compiler error: ${result.internalError.stack ?? result.internalError.message}`);
    }

    if (hiddenErrors > 0) {
        console.error(`rs2check: ${hiddenErrors} more error${hiddenErrors === 1 ? '' : 's'} outside --only, not counted in the exit status`);
    }

    if (!args.quiet) {
        const warnings = count('warning');
        console.error(`rs2check: ${errors} error${errors === 1 ? '' : 's'}, ${warnings} warning${warnings === 1 ? '' : 's'} (${result.scriptCount} scripts, ${(result.timings.totalMs / 1000).toFixed(1)} s)`);
    }

    return failed ? 1 : 0;
}

// run only when started as `tsx tools/rs2check.ts`, not when imported by a test or another tool
if (process.argv[1] && fs.realpathSync(process.argv[1]) === fs.realpathSync(import.meta.filename)) {
    process.exitCode = main(process.argv.slice(2));
}

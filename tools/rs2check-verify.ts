/**
 * Diff the symbol tables rs2check derives from config sources against the tables the real build hands to the compiler.
 *
 * It runs tools/pack/Compiler.ts (runServerCompiler) unmodified, with @lostcityrs/runescript swapped for a stub that
 * keeps the arguments instead of compiling, so nothing is written. Compiler.ts reads data/pack and
 * ${BUILD_SRC_DIR}/pack from the working directory, so run this from an engine directory whose pack was built from the
 * same sources:
 *
 *   cd <engine dir with data/pack> && BUILD_SRC_DIR=<content that was packed> \
 *       npx tsx <path to>/tools/rs2check-verify.ts --content <content to derive the tables from>
 *
 * --content may be the packed tree itself or a pristine checkout of the same sources; the second form also exercises
 * the in-memory .pack registration, because a fresh checkout lacks the .pack files the build generates.
 * Run it after any change to tools/pack/Compiler.ts, tools/pack/PackFile.ts, tools/pack/config/*.ts or the
 * *Type.ts classes, and whenever @lostcityrs/runescript is upgraded.
 *
 * Exit status: 0 identical, 1 differences, 2 bad usage.
 */
import path from 'path';
import { registerHooks } from 'node:module';
import { parseArgs } from 'util';

import type { CompilerTypeInfo } from '@lostcityrs/runescript';

import { buildSymbols } from '#tools/rs2check-symbols.js';

declare global {
    // set by the stub that replaces @lostcityrs/runescript (see the hooks in main)
    var __rs2checkCaptured: { symbols: Record<string, CompilerTypeInfo> } | undefined;
}

const FIELDS = ['map', 'vartype', 'protect', 'require', 'require2', 'conditional', 'set', 'set2', 'corrupt', 'corrupt2'] as const;
const SHOWN = 8;

const STUB_URL = 'rs2check-capture:runescript';
const STUB_SOURCE = 'export function CompileServerScript(config) { globalThis.__rs2checkCaptured = config; }';

function diffTables(build: Record<string, CompilerTypeInfo>, mine: Record<string, CompilerTypeInfo>): string[] {
    const out: string[] = [];

    for (const table of [...new Set([...Object.keys(build), ...Object.keys(mine)])].sort()) {
        const a = build[table];
        const b = mine[table];
        if (!a || !b) {
            out.push(`${table}: only the ${a ? 'build' : 'rs2check'} has this table`);
            continue;
        }

        if (a.max !== b.max) {
            out.push(`${table}.max: build ${a.max}, rs2check ${b.max}`);
        }

        for (const field of FIELDS) {
            const left = a[field] as Record<string, unknown>;
            const right = b[field] as Record<string, unknown>;
            const keys = [...new Set([...Object.keys(left), ...Object.keys(right)])];
            const differing = keys.filter(key => JSON.stringify(left[key]) !== JSON.stringify(right[key]));
            if (differing.length === 0) {
                continue;
            }

            out.push(`${table}.${field}: ${differing.length} of ${keys.length} entries differ`);
            for (const key of differing.slice(0, SHOWN)) {
                out.push(`    [${key}] build ${JSON.stringify(left[key])}, rs2check ${JSON.stringify(right[key])}`);
            }
        }
    }

    return out;
}

async function main(): Promise<number> {
    let content: string | undefined;
    try {
        content = parseArgs({ options: { content: { type: 'string' } } }).values.content;
    } catch (err) {
        console.error(`rs2check-verify: ${err instanceof Error ? err.message : err}`);
    }

    if (!content) {
        console.error('usage: BUILD_SRC_DIR=<packed content> npx tsx tools/rs2check-verify.ts --content <content dir>   (run from the engine dir that holds data/pack)');
        return 2;
    }

    registerHooks({
        resolve: (specifier, context, nextResolve) => (specifier === '@lostcityrs/runescript' ? { url: STUB_URL, shortCircuit: true } : nextResolve(specifier, context)),
        load: (url, context, nextLoad) => (url === STUB_URL ? { format: 'module', source: STUB_SOURCE, shortCircuit: true } : nextLoad(url, context))
    });
    // not a static import: the hooks above must be registered before Compiler.ts resolves @lostcityrs/runescript
    const { runServerCompiler } = await import('#tools/pack/Compiler.js');
    runServerCompiler();

    const captured = globalThis.__rs2checkCaptured;
    if (!captured) {
        console.error('rs2check-verify: Compiler.ts did not call CompileServerScript');
        return 2;
    }

    const build = buildSymbols(path.resolve(content));
    const differences = diffTables(captured.symbols, build.symbols);
    const tables = Object.keys(captured.symbols).length;
    if (differences.length === 0) {
        console.log(`rs2check-verify: identical (${tables} tables; ${build.scriptCount} scripts)`);
        return 0;
    }

    console.log(differences.join('\n'));
    console.log(`rs2check-verify: ${differences.filter(line => !line.startsWith('    ')).length} differences in ${tables} tables`);
    return 1;
}

process.exitCode = await main();

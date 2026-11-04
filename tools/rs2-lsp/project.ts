import fs from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

export const FILE_TYPES = ['rs2', 'constant', 'obj', 'npc', 'loc', 'inv', 'varp', 'varbit', 'varn', 'vars', 'param', 'enum', 'struct', 'seq', 'spotanim', 'idk', 'hunt', 'mesanim', 'dbtable', 'dbrow', 'if', 'pack'];
const SERVER_ENGINE_DIR = path.resolve(import.meta.dirname, '../..');

export function findContentRoot(start: string): string | undefined {
    let dir = path.resolve(start);
    if (fs.existsSync(dir) && !fs.statSync(dir).isDirectory()) dir = path.dirname(dir);
    for (;;) {
        if (fs.existsSync(path.join(dir, 'scripts', 'engine.rs2'))) return dir;
        if (fs.existsSync(path.join(dir, 'content', 'scripts', 'engine.rs2'))) return path.join(dir, 'content');
        const parent = path.dirname(dir);
        if (parent === dir) return undefined;
        dir = parent;
    }
}

/** Prefer the file's worktree pair; otherwise use the engine that owns this server. */
export function resolveEngineDir(contentRoot: string, override = process.env.RS2_ENGINE_DIR, fallback = SERVER_ENGINE_DIR): string {
    const sibling = path.resolve(contentRoot, '..', 'engine');
    const engine = override ? path.resolve(contentRoot, override) : fs.existsSync(path.join(sibling, 'tools', 'rs2check.ts')) ? sibling : fallback;
    if (!fs.existsSync(path.join(engine, 'tools', 'rs2check.ts'))) {
        throw new Error(`RuneScript engine not found at ${engine}. Pair content/ with engine/, install the server's engine, or set RS2_ENGINE_DIR.`);
    }
    return engine;
}

export function sourceFiles(root: string): string[] {
    const result: string[] = [];
    const walk = (dir: string) => {
        if (!fs.existsSync(dir)) return;
        for (const entry of fs.readdirSync(dir, { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name))) {
            const file = path.join(dir, entry.name);
            if (entry.isDirectory()) walk(file);
            else if (entry.isFile() && FILE_TYPES.includes(path.extname(file).slice(1))) result.push(file);
        }
    };
    walk(path.join(root, 'scripts'));
    walk(path.join(root, 'pack'));
    return result;
}

export interface CommandAccess {
    require?: string[];
    require2?: string[];
    set?: string[];
    set2?: string[];
    corrupt?: string[];
    corrupt2?: string[];
    conditional?: boolean;
}
export interface Dialect {
    commands: Map<string, CommandAccess>;
    triggers: Set<string>;
    types: Set<string>;
}

/** Load the same tables the compiler consumes. There is no second command or type list. */
export async function loadDialect(engine: string): Promise<Dialect> {
    // A content worktree can select another engine. Static imports would bind the launcher engine.
    const load = (file: string) => import(pathToFileURL(path.join(engine, file)).href);
    const [opcodes, pointers, triggers, types] = await Promise.all([
        load('src/engine/script/ScriptOpcode.ts') as Promise<{ ScriptOpcodeMap: Map<string, number> }>,
        load('src/engine/script/ScriptOpcodePointers.ts') as Promise<{ default: Record<number, CommandAccess> }>,
        load('src/engine/script/ServerTriggerType.ts') as Promise<{ default: Record<string, string | number> }>,
        load('src/cache/config/ScriptVarType.ts') as Promise<{ default: { getTypeChar(name: string): number | null; getType(id: number): string } }>
    ]);
    const commandAccess = new Map<string, CommandAccess>();
    for (const [name, opcode] of opcodes.ScriptOpcodeMap) commandAccess.set(name.toLowerCase(), pointers.default[opcode] ?? {});
    const typeNames = new Set<string>();
    for (let code = 0; code < 256; code++) {
        const name = types.default.getType(code);
        if (name && types.default.getTypeChar(name) !== null) typeNames.add(name);
    }
    return {
        commands: commandAccess,
        triggers: new Set(
            Object.keys(triggers.default)
                .filter(name => !/^\d+$/.test(name))
                .map(name => name.toLowerCase())
        ),
        types: typeNames
    };
}

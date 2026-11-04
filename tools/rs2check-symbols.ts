/**
 * Compiler symbol tables for rs2check, derived from the content tree alone.
 *
 * `tools/pack/Compiler.ts` (runServerCompiler) builds the same tables for the real build, but it reads two things
 * that only exist after a pack: `data/pack/server/*.dat` (var types, protect flags, dbtable columns, interface
 * overlays) and `content/pack/*.pack` files that the build generates or extends (`revalidatePack`). This module
 * derives both from the config sources under `content/scripts` without writing anything, and keeps the
 * name-to-id registration in memory (the build appends new names to the .pack files; the compiler only needs them unique).
 *
 * Everything below mirrors Compiler.ts and PackFile.ts on purpose. `tools/rs2check-verify.ts` captures the tables the
 * real build hands to the compiler and diffs them against these; run it whenever Compiler.ts, PackFile.ts or a
 * *Config.ts changes.
 */
import fs from 'fs';
import path from 'path';

import type { CompilerTypeInfo } from '@lostcityrs/runescript';

import DbTableType from '#/cache/config/DbTableType.js';
import InvType from '#/cache/config/InvType.js';
import ParamType from '#/cache/config/ParamType.js';
import ScriptVarType from '#/cache/config/ScriptVarType.js';
import VarNpcType from '#/cache/config/VarNpcType.js';
import VarPlayerType from '#/cache/config/VarPlayerType.js';
import VarSharedType from '#/cache/config/VarSharedType.js';
import { NpcModeMap } from '#/engine/entity/NpcMode.js';
import { NpcStatMap } from '#/engine/entity/NpcStat.js';
import { PlayerStatMap } from '#/engine/entity/PlayerStat.js';
import { ScriptOpcodeMap } from '#/engine/script/ScriptOpcode.js';
import ScriptOpcodePointers from '#/engine/script/ScriptOpcodePointers.js';
import { clearFsCache, readTextFile } from '#tools/pack/FsCache.js';
import { listFilesExt, loadFileFull } from '#tools/pack/Parse.js';

/** Same shape and semantics as the CompilerTypeInfo class in tools/pack/Compiler.ts. */
export class SymbolTable implements CompilerTypeInfo {
    max: number = -1;
    map: Record<string, string> = {};

    vartype: Record<string, string> = {};
    protect: Record<string, boolean> = {};

    require: Record<string, string> = {};
    require2: Record<string, string> = {};
    conditional: Record<string, boolean> = {};
    set: Record<string, string> = {};
    set2: Record<string, string> = {};
    corrupt: Record<string, string> = {};
    corrupt2: Record<string, string> = {};

    static loadArray(input: string[]) {
        const table = new SymbolTable();

        for (let i = 0; i < input.length; i++) {
            table.add(i, input[i].toLowerCase());
        }

        return table;
    }

    static loadRecords(input: Record<string, string>) {
        const table = new SymbolTable();

        for (const [key, value] of Object.entries(input)) {
            table.map[key] = value;
        }

        return table;
    }

    static loadMap(input: Map<string, number>, valueAsKey: boolean = false) {
        const table = new SymbolTable();

        for (const [key, value] of input) {
            if (valueAsKey) {
                table.map[value.toString()] = key.toLowerCase();
            } else {
                table.map[key.toLowerCase()] = value.toString();
            }
        }

        return table;
    }

    add(id: number, name: string, updateMax: boolean = true) {
        this.map[id] = name;

        if (updateMax && this.max < id) {
            this.max = id + 1;
        }
    }
}

export type SymbolTables = Record<string, SymbolTable>;

/** A defect in a config or script source that the build would reject while packing (file and line are 1-based). */
export type SymbolProblem = { file: string; line: number; column: number; message: string };

export type SymbolBuild = {
    symbols: SymbolTables;
    problems: SymbolProblem[];
    /** Number of [trigger,name] scripts found under content/scripts (engine.rs2 command declarations excluded). */
    scriptCount: number;
};

/** One content/pack/<type>.pack file held in memory: id to name, with the build's registration of unseen names. */
class IdMap {
    readonly entries = new Map<number, string>();
    private readonly names = new Set<string>();
    private readonly ids = new Map<string, number>();
    private max = 0;

    // PackFile.load
    static load(file: string): IdMap {
        const map = new IdMap();
        if (!fs.existsSync(file)) {
            return map;
        }

        for (const line of readTextFile(file).split(/\r?\n/)) {
            if (line.length === 0 || !/^\d+=/.test(line)) {
                continue;
            }

            const parts = line.split('=');
            map.set(parseInt(parts[0]), parts[1]);
        }

        return map;
    }

    private set(id: number, name: string) {
        this.entries.set(id, name);
        this.names.add(name);
        this.ids.set(name, id);
        if (id >= this.max) {
            this.max = id + 1;
        }
    }

    // validateConfigPack / regenScriptPack: a name without an id takes the next free one (the build then saves the file)
    registerMissing(names: Iterable<string>) {
        for (const name of names) {
            if (!this.names.has(name)) {
                this.set(this.max, name);
            }
        }
    }

    // validateCategoryPack: the ids are the crawl order
    registerAll(names: Iterable<string>) {
        let id = 0;
        for (const name of names) {
            this.set(id++, name);
        }
    }

    idOf(name: string): number {
        return this.ids.get(name) ?? -1;
    }

    // CompilerTypeInfo.load on the saved (id-sorted) .pack file
    toTable(): SymbolTable {
        const table = new SymbolTable();
        for (const [id, name] of [...this.entries].sort((a, b) => a[0] - b[0])) {
            table.add(id, name);
        }

        return table;
    }
}

type ConfigEntry = { key: string; value: string; line: number };
type ConfigBlock = { file: string; line: number; entries: ConfigEntry[] };

// readConfigs in tools/pack/config/PackShared.ts, minus value parsing: raw lines, [name] headers, key=value pairs
function readConfigBlocks(scriptsDir: string, ext: string): Map<string, ConfigBlock> {
    const blocks = new Map<string, ConfigBlock>();

    for (const file of listFilesExt(scriptsDir, ext)) {
        let block: ConfigBlock | null = null;
        const lines = readTextFile(file).split(/\r?\n/);
        for (let i = 0; i < lines.length; i++) {
            const line = lines[i];
            if (line.length === 0 || line.startsWith('//')) {
                continue;
            }

            if (line.startsWith('[')) {
                block = { file, line: i + 1, entries: [] };
                blocks.set(line.substring(1, line.length - 1), block);
                continue;
            }

            const separator = line.indexOf('=');
            if (block !== null && separator !== -1) {
                block.entries.push({ key: line.substring(0, separator), value: line.substring(separator + 1), line: i + 1 });
            }
        }
    }

    return blocks;
}

// isConfigBoolean / getConfigBoolean in tools/pack/config/PackShared.ts
function parseConfigBoolean(value: string): boolean | null {
    if (value === 'yes' || value === 'true' || value === '1') {
        return true;
    } else if (value === 'no' || value === 'false' || value === '0') {
        return false;
    }

    return null;
}

// parseCsv in tools/pack/config/DbTableConfig.ts
function parseCsv(str: string): string[] {
    const result = [];
    let current = '';
    let inQuotes = false;

    for (let i = 0; i < str.length; i++) {
        const char = str.charAt(i);

        if (char === ',' && !inQuotes) {
            result.push(current);
            current = '';
        } else if (char === '"') {
            inQuotes = !inQuotes;
        } else {
            current += char;
        }
    }

    result.push(current);
    return result;
}

// the `type=` of a var or param config; the build rejects type names that ScriptVarType does not know
function readType(block: ConfigBlock, name: string, problems: SymbolProblem[]): number | null {
    let type: number | null = null;
    for (const entry of block.entries) {
        if (entry.key !== 'type') {
            continue;
        }

        const code = ScriptVarType.getTypeChar(entry.value);
        if (code === null) {
            problems.push({ file: block.file, line: entry.line, column: 1, message: `[${name}] has an invalid type: ${entry.value}` });
        } else {
            type = code;
        }
    }

    return type;
}

export function buildSymbols(contentDir: string): SymbolBuild {
    clearFsCache();

    const scriptsDir = path.join(contentDir, 'scripts');
    const packDir = path.join(contentDir, 'pack');
    const problems: SymbolProblem[] = [];

    // loadDirExtFull in tools/pack/Parse.js, except that one unreadable file does not hide the rest
    const eachFull = (ext: string, callback: (lines: string[], file: string) => void) => {
        for (const file of listFilesExt(scriptsDir, ext)) {
            let lines: string[];
            try {
                lines = loadFileFull(file);
            } catch (err) {
                const message = err instanceof Error ? err.message : String(err);
                const comment = /unclosed multi-line comment! Line: (\d+)/.exec(message);
                problems.push({ file, line: comment ? parseInt(comment[1]) : 1, column: 1, message: comment ? 'unclosed multi-line comment' : message });
                continue;
            }

            callback(lines, file);
        }
    };

    // crawlConfigNames in tools/pack/PackFile.ts
    const crawlConfigNames = (ext: string, includeBrackets = false) => {
        const names = new Set<string>();

        eachFull(ext, (lines, file) => {
            if (file === `${scriptsDir}/engine.rs2`) {
                // these command signatures are specifically for the compiler to have type information
                return;
            }

            for (const line of lines) {
                if (line.startsWith('[')) {
                    let name = line.substring(0, line.indexOf(']') + 1);
                    if (!includeBrackets) {
                        name = name.substring(1, name.length - 1);
                    }

                    names.add(name);
                }
            }
        });

        return Array.from(names);
    };

    // crawlConfigCategories in tools/pack/PackFile.ts
    const crawlConfigCategories = () => {
        const names = new Set<string>();

        for (const ext of ['.loc', '.npc', '.obj']) {
            eachFull(ext, lines => {
                for (const line of lines) {
                    if (line.startsWith('category=')) {
                        names.add(line.substring('category='.length));
                    }
                }
            });
        }

        return Array.from(names);
    };

    // content/pack/<type>.pack as the build would leave it
    const packFile = (type: string) => IdMap.load(path.join(packDir, `${type}.pack`));
    const configPack = (type: string, ext: string) => {
        const pack = packFile(type);
        pack.registerMissing(crawlConfigNames(ext));
        return pack;
    };

    const scriptPack = packFile('script');
    scriptPack.registerMissing(crawlConfigNames('.rs2', true));
    const categoryPack = new IdMap();
    categoryPack.registerAll(crawlConfigCategories());

    const npcPack = configPack('npc', '.npc');
    const objPack = configPack('obj', '.obj');
    const invPack = configPack('inv', '.inv');
    const seqPack = configPack('seq', '.seq');
    const idkPack = configPack('idk', '.idk');
    const spotanimPack = configPack('spotanim', '.spotanim');
    const locPack = configPack('loc', '.loc');
    const varpPack = configPack('varp', '.varp');
    const varbitPack = configPack('varbit', '.varbit');
    const varnPack = configPack('varn', '.varn');
    const varsPack = configPack('vars', '.vars');
    const paramPack = configPack('param', '.param');
    const structPack = configPack('struct', '.struct');
    const enumPack = configPack('enum', '.enum');
    const huntPack = configPack('hunt', '.hunt');
    const mesanimPack = configPack('mesanim', '.mesanim');
    const dbtablePack = configPack('dbtable', '.dbtable');
    const dbrowPack = configPack('dbrow', '.dbrow');
    // validated by the build, never extended: ids come from interface.order, .synth files and .mid files
    const interfacePack = packFile('interface');
    const synthPack = packFile('synth');
    const midiPack = packFile('midi');

    // ---- the Compiler.ts tables that need no pack data ----

    const allCommands = Array.from(ScriptOpcodeMap.entries()).sort((a, b) => a[1] - b[1]);
    const commandInfo = new SymbolTable();
    for (let i = 0; i < allCommands.length; i++) {
        const [name, opcode] = allCommands[i];
        const pointers = ScriptOpcodePointers[opcode];

        commandInfo.add(opcode, name.toLowerCase());

        if (!pointers) {
            continue;
        }

        if (pointers.require) {
            commandInfo.require[opcode] = pointers.require.join(',');

            if (pointers.require2) {
                commandInfo.require2[opcode] = pointers.require2.join(',');
            }
        }

        if (pointers.set) {
            if (pointers.conditional) {
                commandInfo.conditional[opcode] = true;
            }

            commandInfo.set[opcode] = pointers.set.join(',');

            if (pointers.set2) {
                commandInfo.set2[opcode] = pointers.set2.join(',');
            }
        }

        if (pointers.corrupt) {
            commandInfo.corrupt[opcode] = pointers.corrupt.join(',');

            if (pointers.corrupt2) {
                commandInfo.corrupt2[opcode] = pointers.corrupt2.join(',');
            }
        }
    }

    const allConstants: Record<string, string> = {};
    eachFull('.constant', (src, file) => {
        for (let i = 0; i < src.length; i++) {
            if (!src[i] || src[i].startsWith('//')) {
                continue;
            }

            const parts = src[i].split('=');
            if (parts.length < 2) {
                const line = readTextFile(file)
                    .split(/\r?\n/)
                    .findIndex(raw => raw.includes(src[i]));
                problems.push({ file, line: line + 1, column: 1, message: `bad constant declaration: ${src[i]}` });
                continue;
            }

            let name = parts[0].trim();
            if (name.startsWith('^')) {
                name = name.substring(1);
            }

            let value = parts[1].trim();
            if (value.startsWith('"') && value.endsWith('"')) {
                value = value.substring(1, value.length - 1);
            }

            allConstants[name] = value;
        }
    });
    const constantInfo = SymbolTable.loadRecords(allConstants);

    const npcInfo = npcPack.toTable();
    const objInfo = objPack.toTable();
    const invInfo = invPack.toTable();
    const seqInfo = seqPack.toTable();
    const idkInfo = idkPack.toTable();
    const spotanimInfo = spotanimPack.toTable();
    const locInfo = locPack.toTable();
    const componentInfo = interfacePack.toTable();
    const interfaceInfo = new SymbolTable();
    const overlayInfo = new SymbolTable();
    const varpInfo = varpPack.toTable();
    const varbitInfo = varbitPack.toTable();
    const varnInfo = varnPack.toTable();
    const varsInfo = varsPack.toTable();
    const paramInfo = paramPack.toTable();
    const structInfo = structPack.toTable();
    const enumInfo = enumPack.toTable();
    const huntInfo = huntPack.toTable();
    const mesanimInfo = mesanimPack.toTable();
    const synthInfo = synthPack.toTable();
    const categoryInfo = categoryPack.toTable();
    const runescriptInfo = scriptPack.toTable();
    const dbtableInfo = dbtablePack.toTable();
    const dbcolumnInfo = new SymbolTable();
    const dbrowInfo = dbrowPack.toTable();
    const midiInfo = midiPack.toTable();

    // ---- the "extra context for compiler" that Compiler.ts reads from data/pack, read from the config sources instead ----

    const writeinvInfo = invPack.toTable();
    const invBlocks = readConfigBlocks(scriptsDir, '.inv');
    for (let id = 0; id <= writeinvInfo.max; id++) {
        if (typeof writeinvInfo.map[id] === 'undefined') {
            continue;
        }

        const inv = new InvType(id);
        for (const entry of invBlocks.get(writeinvInfo.map[id])?.entries ?? []) {
            // InvConfig: only protect=no is written
            if (entry.key === 'protect' && parseConfigBoolean(entry.value) === false) {
                inv.protect = false;
            }
        }

        writeinvInfo.protect[id] = inv.protect;
    }

    // packInterface: a component is an overlay when its (or, at the top of the file, its interface's) type is `overlay`
    const overlays = new Set<string>();
    for (const file of listFilesExt(scriptsDir, '.if')) {
        const ifName = path.basename(file, '.if');
        let component: string | null = null;
        for (const line of readTextFile(file, 'ascii').split(/\r?\n/)) {
            if (!line) {
                continue;
            }

            if (line.startsWith('[')) {
                component = `${ifName}:${line.substring(1, line.length - 1)}`;
                continue;
            }

            if (line.substring(0, line.indexOf('=')) === 'type') {
                const target = component ?? ifName;
                if (line.substring(line.indexOf('=') + 1) === 'overlay') {
                    overlays.add(target);
                } else {
                    overlays.delete(target);
                }
            }
        }
    }

    for (let id = 0; id <= componentInfo.max; id++) {
        if (typeof componentInfo.map[id] === 'undefined') {
            continue;
        }

        const name = componentInfo.map[id];

        interfaceInfo.add(id, name);

        if (overlays.has(name)) {
            overlayInfo.add(id, name);
        }
    }

    const varpBlocks = readConfigBlocks(scriptsDir, '.varp');
    const varps = new Map<number, VarPlayerType>();
    for (let id = 0; id <= varpInfo.max; id++) {
        if (typeof varpInfo.map[id] === 'undefined') {
            continue;
        }

        const varp = new VarPlayerType(id);
        const block = varpBlocks.get(varpInfo.map[id]);
        if (block) {
            const type = readType(block, varpInfo.map[id], problems);
            if (type !== null) {
                varp.type = type;
            }

            for (const entry of block.entries) {
                // VarpConfig: only protect=no is written
                if (entry.key === 'protect' && parseConfigBoolean(entry.value) === false) {
                    varp.protect = false;
                }
            }
        }

        varps.set(id, varp);
        varpInfo.vartype[id] = ScriptVarType.getType(varp.type);
        varpInfo.protect[id] = varp.protect;
    }

    const varbitBlocks = readConfigBlocks(scriptsDir, '.varbit');
    for (let id = 0; id <= varbitInfo.max; id++) {
        if (typeof varbitInfo.map[id] === 'undefined') {
            continue;
        }

        // the build stores the base varp's id; the type and protect flag come from that varp
        let basevar: VarPlayerType | undefined;
        const block = varbitBlocks.get(varbitInfo.map[id]);
        if (block) {
            for (const entry of block.entries) {
                if (entry.key !== 'basevar') {
                    continue;
                }

                basevar = varps.get(varpPack.idOf(entry.value));
                if (!basevar) {
                    problems.push({ file: block.file, line: entry.line, column: 1, message: `[${varbitInfo.map[id]}] has an unknown basevar: ${entry.value}` });
                }
            }

            // VarbitConfig writes the client record only when all three are present; Compiler.ts then reads a missing base varp
            if (!['basevar', 'startbit', 'endbit'].every(key => block.entries.some(entry => entry.key === key))) {
                problems.push({ file: block.file, line: block.line, column: 1, message: `[${varbitInfo.map[id]}] needs basevar, startbit and endbit` });
            }
        }

        basevar ??= new VarPlayerType(-1);

        varbitInfo.vartype[id] = ScriptVarType.getType(basevar.type);
        varbitInfo.protect[id] = basevar.protect;
    }

    const varnBlocks = readConfigBlocks(scriptsDir, '.varn');
    for (let id = 0; id <= varnInfo.max; id++) {
        if (typeof varnInfo.map[id] === 'undefined') {
            continue;
        }

        const varn = new VarNpcType(id);
        const block = varnBlocks.get(varnInfo.map[id]);
        const type = block ? readType(block, varnInfo.map[id], problems) : null;
        if (type !== null) {
            varn.type = type;
        }

        varnInfo.vartype[id] = ScriptVarType.getType(varn.type);
    }

    const varsBlocks = readConfigBlocks(scriptsDir, '.vars');
    for (let id = 0; id <= varsInfo.max; id++) {
        if (typeof varsInfo.map[id] === 'undefined') {
            continue;
        }

        const vars = new VarSharedType(id);
        const block = varsBlocks.get(varsInfo.map[id]);
        const type = block ? readType(block, varsInfo.map[id], problems) : null;
        if (type !== null) {
            vars.type = type;
        }

        varsInfo.vartype[id] = ScriptVarType.getType(vars.type);
    }

    const paramBlocks = readConfigBlocks(scriptsDir, '.param');
    for (let id = 0; id <= paramInfo.max; id++) {
        if (typeof paramInfo.map[id] === 'undefined') {
            continue;
        }

        const param = new ParamType(id);
        const block = paramBlocks.get(paramInfo.map[id]);
        const type = block ? readType(block, paramInfo.map[id], problems) : null;
        if (type !== null) {
            param.type = type;
        }

        paramInfo.vartype[id] = param.getType();
    }

    const dbtableBlocks = readConfigBlocks(scriptsDir, '.dbtable');
    for (let id = 0; id <= dbtableInfo.max; id++) {
        if (typeof dbtableInfo.map[id] === 'undefined') {
            continue;
        }

        // packDbTableConfigs: column=name,type[,type...][,PROPERTY...]; upper-case parts are properties, the rest are types
        const table = new DbTableType(id);
        table.debugname = dbtableInfo.map[id];
        const block = dbtableBlocks.get(table.debugname);
        for (const entry of block?.entries ?? []) {
            if (entry.key !== 'column') {
                continue;
            }

            const parts = parseCsv(entry.value);
            const columnName = parts.shift() as string;
            const types: number[] = [];
            for (const part of parts) {
                if (part.toUpperCase() === part) {
                    continue;
                }

                const code = ScriptVarType.getTypeChar(part);
                if (code === null) {
                    problems.push({ file: block!.file, line: entry.line, column: 1, message: `[${table.debugname}] has an invalid column type: ${part}` });
                } else {
                    types.push(code);
                }
            }

            table.columnNames.push(columnName);
            table.types.push(types);
        }

        for (let column = 0; column < table.columnNames.length; column++) {
            const types = table.types[column].map((t: number) => ScriptVarType.getType(t));

            const columnIndex = ((table.id & 0xffff) << 12) | ((column & 0x7f) << 4);
            dbcolumnInfo.add(columnIndex, `${table.debugname}:${table.columnNames[column]}`, false);
            dbcolumnInfo.vartype[columnIndex] = types.join(',');

            if (types.length > 1) {
                for (let tuple = 0; tuple < types.length; tuple++) {
                    const tupleIndex = ((table.id & 0xffff) << 12) | ((column & 0x7f) << 4) | ((tuple + 1) & 0xf);
                    dbcolumnInfo.add(tupleIndex, `${table.debugname}:${table.columnNames[column]}:${tuple}`, false);
                    dbcolumnInfo.vartype[tupleIndex] = types[tuple];
                }
            }
        }
    }

    // ---- meta mapping tables ----

    const statInfo = SymbolTable.loadMap(PlayerStatMap, true);
    const npcStatInfo = SymbolTable.loadMap(NpcStatMap, true);
    const npcModeInfo = SymbolTable.loadMap(NpcModeMap, true);
    const fontmetricsInfo = SymbolTable.loadArray(['p11_full', 'p12_full', 'b12_full', 'q8_full']);
    const locshapeInfo = SymbolTable.loadArray([
        'wall_straight',
        'wall_diagonalcorner',
        'wall_l',
        'wall_squarecorner',
        'walldecor_straight_nooffset',
        'walldecor_straight_offset',
        'walldecor_diagonal_offset',
        'walldecor_diagonal_nooffset',
        'walldecor_diagonal_both',
        'wall_diagonal',
        'centrepiece_straight',
        'centrepiece_diagonal',
        'roof_straight',
        'roof_diagonal_with_roofedge',
        'roof_diagonal',
        'roof_l_concave',
        'roof_l_convex',
        'roof_flat',
        'roofedge_straight',
        'roofedge_diagonalcorner',
        'roofedge_l',
        'roofedge_squarecorner',
        'grounddecor'
    ]);

    return {
        symbols: {
            command: commandInfo,

            constant: constantInfo,
            npc: npcInfo,
            obj: objInfo,
            inv: invInfo,
            writeinv: writeinvInfo,
            seq: seqInfo,
            idk: idkInfo,
            spotanim: spotanimInfo,
            loc: locInfo,
            component: componentInfo,
            interface: interfaceInfo,
            overlayinterface: overlayInfo,
            varp: varpInfo,
            varbit: varbitInfo,
            varn: varnInfo,
            vars: varsInfo,
            param: paramInfo,
            struct: structInfo,
            enum: enumInfo,
            hunt: huntInfo,
            mesanim: mesanimInfo,
            synth: synthInfo,
            category: categoryInfo,
            runescript: runescriptInfo,
            dbtable: dbtableInfo,
            dbcolumn: dbcolumnInfo,
            dbrow: dbrowInfo,
            midi: midiInfo,

            stat: statInfo,
            npc_stat: npcStatInfo,
            npc_mode: npcModeInfo,
            fontmetrics: fontmetricsInfo,
            locshape: locshapeInfo
        },
        problems,
        scriptCount: Object.keys(runescriptInfo.map).length
    };
}

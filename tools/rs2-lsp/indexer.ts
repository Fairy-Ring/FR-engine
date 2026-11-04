/**
 * Matching and two-pass indexing adapted from LostCityRS/RuneScriptLanguage@d965f1e:
 * matchingEngine.ts, prevCharMatcher.ts, parametersMatcher.ts, triggerMatcher.ts,
 * identifierFactory.ts, identifierCache.ts, configKeys.ts, configMatcher.ts and
 * postProcessors.ts. Copyright (c) 2023-2026 Lost City.
 * MIT: LICENSE.RuneScriptLanguage. No VS Code API is used.
 */
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { Range, type Position, type Location } from 'vscode-languageserver/node.js';
import { tokenize, type ParsedWord } from './tokenizer.js';
import type { CommandAccess, Dialect } from './project.js';

export interface Declaration {
    key: string;
    name: string;
    kind: string;
    uri: string;
    range: Range;
    bodyRange: Range;
    text: string;
    info?: string;
    params: string[];
    returns: string[];
    properties: Map<string, string>;
    packed?: boolean;
}
export interface Occurrence extends Location {
    keys: string[];
    declaration: boolean;
}
interface IndexedFile {
    uri: string;
    text: string;
    extension: string;
    lines: string[];
    words: Map<number, ParsedWord[]>;
    declarations: Declaration[];
    occurrences: Occurrence[];
}

const aliases: Record<string, string> = { namedobj: 'obj', writeinv: 'inv', overlayinterface: 'interface', idkit: 'idk', ob2: 'model', frame: 'anim', var: 'varp', softtimer: 'softtimer', weakqueue: 'weakqueue', strongqueue: 'strongqueue' };
const prefixKinds: Record<string, string[]> = { '~': ['proc'], '@': ['label'], '^': ['constant'], '%': ['varp', 'varbit', 'varn', 'vars'] };
const primitiveTypes = new Set(['int', 'string', 'boolean', 'coord', 'char', 'player_uid', 'npc_uid', 'intarray', 'stringarray']);
// Positional parameter types from upstream resource/configKeys.ts, plus engine keys.
const configTypes: Record<string, string[]> = {
    walkanim: ['seq', 'seq', 'seq', 'seq'],
    multivar: ['var'],
    multiloc: ['int', 'loc'],
    multinpc: ['int', 'npc'],
    basevar: ['var'],
    certlink: ['obj'],
    certtemplate: ['obj'],
    wearpos: [],
    category: ['category'],
    loc: ['loc'],
    npc: ['npc'],
    obj: ['obj'],
    inv: ['inv'],
    seq: ['seq'],
    anim: ['seq'],
    readyanim: ['seq'],
    model: ['ob2'],
    head: ['ob2'],
    table: ['dbtable'],
    param: ['param'],
    data: ['dbcolumn'],
    huntmode: ['hunt'],
    check_category: ['category'],
    check_inv: ['inv', 'namedobj'],
    check_npc: ['npc'],
    check_obj: ['obj'],
    check_loc: ['loc'],
    check_invparam: ['inv', 'param'],
    extracheck_var: ['var'],
    multi: ['var'],
    varp: ['varp'],
    varbit: ['varbit'],
    hunt: ['hunt'],
    mesanim: ['mesanim']
};
const regexConfigTypes: { regex: RegExp; files: string[]; params: string[]; ignore?: string[] }[] = [
    { regex: /stock\d+/, files: ['inv'], params: ['obj', 'int', 'int'] },
    { regex: /count\d+/, files: ['obj'], params: ['obj', 'int'] },
    { regex: /frame\d+/, files: ['seq'], params: ['frame'] },
    { regex: /^len\d+$/, files: ['mesanim'], params: ['seq'] },
    { regex: /^(layer|overlayer)$/, files: ['if'], params: ['component'] },
    { regex: /(model|head|womanwear|manwear|womanhead|manhead|activemodel)\d*/, files: ['npc', 'loc', 'obj', 'spotanim', 'if', 'idk'], params: ['ob2'] },
    { regex: /\w*anim\w*/, files: ['loc', 'npc', 'if', 'spotanim'], params: ['seq'] },
    { regex: /replaceheldleft|replaceheldright/, files: ['seq'], params: ['obj'], ignore: ['hide'] }
];
const configKinds = new Set([
    'obj',
    'npc',
    'loc',
    'inv',
    'seq',
    'spotanim',
    'idk',
    'varp',
    'varbit',
    'varn',
    'vars',
    'param',
    'enum',
    'struct',
    'hunt',
    'mesanim',
    'dbtable',
    'dbcolumn',
    'dbrow',
    'component',
    'interface',
    'category',
    'synth',
    'midi',
    'model',
    'anim'
]);
const keyFor = (kind: string, name: string) => `${aliases[kind] ?? kind}:${name}`;
const locationKey = (location: Location) => `${location.uri}:${location.range.start.line}:${location.range.start.character}:${location.range.end.character}`;
const tokenRange = (line: number, word: ParsedWord) => Range.create(line, word.start, line, word.end + 1);

function signature(text: string): { params: string[]; returns: string[] } {
    const parts = [...text.matchAll(/\(([^)]*)\)/g)].map(match => match[1]);
    return {
        params: (parts[0] ?? '')
            .split(',')
            .map(param => param.trim().split(/\s+/)[0])
            .filter(Boolean),
        returns: (parts[1] ?? '')
            .split(',')
            .map(type => type.trim())
            .filter(Boolean)
    };
}

function parseFile(uri: string, text: string): IndexedFile {
    const filename = fileURLToPath(uri);
    const extension = path.extname(filename).slice(1);
    const { lines, words } = tokenize(text, extension !== 'rs2');
    const file: IndexedFile = { uri, text, extension, lines, words, declarations: [], occurrences: [] };
    let block: Declaration | undefined;
    const add = (name: string, kind: string, line: number, start: number, end: number, packed = false) => {
        if (block && kind !== 'dbcolumn') block.bodyRange.end = { line, character: 0 };
        const declaration: Declaration = {
            key: keyFor(kind, name),
            name,
            kind,
            uri,
            range: Range.create(line, start, line, end),
            bodyRange: Range.create(line, 0, lines.length - 1, lines.at(-1)!.length),
            text: lines[line],
            info: /^\s*\/\/\s*(?:info|desc):\s*(.*)/.exec(lines[line - 1] ?? '')?.[1],
            ...signature(lines[line]),
            properties: new Map(),
            packed
        };
        file.declarations.push(declaration);
        if (kind !== 'dbcolumn') block = declaration;
        return declaration;
    };
    for (let line = 0; line < lines.length; line++) {
        const source = lines[line];
        const tokens = words.get(line) ?? [];
        // A comment or string containing a header must not manufacture a declaration.
        const first = tokens.find(word => !word.inString);
        if (!first) continue;
        if (extension === 'rs2') {
            const header = /^\s*\[\s*(\w+)\s*,\s*([^\]]+)\]/.exec(source);
            if (header && first.value === header[1] && first.start === source.indexOf(header[1])) {
                const name = header[2].trim();
                const start = source.indexOf(name, source.indexOf(',') + 1);
                const kind = ['proc', 'label', 'command'].includes(header[1]) ? header[1] : `trigger:${header[1]}`;
                add(name, kind, line, start, start + name.length);
            }
        } else if (extension === 'constant') {
            const constant = /^\s*\^?([A-Za-z_][\w]*)\s*=/.exec(source);
            if (constant && first.value === constant[1]) {
                const start = source.indexOf(constant[1]);
                add(constant[1], 'constant', line, start, start + constant[1].length);
            }
        } else if (extension === 'pack') {
            const entry = /^\s*\d+=(.+?)\s*$/.exec(source);
            if (entry) {
                const name = entry[1];
                const kind = path.basename(filename, '.pack');
                // script.pack has no trigger namespace. Source headers own script identity.
                if (kind !== 'script') add(name, kind, line, source.indexOf('=') + 1, source.indexOf('=') + 1 + name.length, true);
            }
        } else {
            const header = /^\s*\[([^\]]+)\]/.exec(source);
            if (header && first.start > source.indexOf('[') && first.start < source.indexOf(']')) {
                const name = header[1].trim();
                const kind = extension === 'if' ? 'component' : extension;
                const qualified = extension === 'if' ? `${path.basename(filename, '.if')}:${name}` : name;
                const start = source.indexOf(name);
                add(qualified, kind, line, start, start + name.length);
            } else if (block) {
                const property = /^\s*(\w+)\s*=\s*(.*?)\s*$/.exec(source);
                if (property && first.value === property[1]) {
                    const value = property[2].replace(/\s*\/\/.*$/, '');
                    block.properties.set(property[1], value);
                    if (extension === 'dbtable' && property[1] === 'column') {
                        const column = tokens.find(word => word.configKey === 'column' && word.paramIndex === 0);
                        const [name, ...types] = value.split(',').map(part => part.trim());
                        if (column?.value === name) {
                            const declaration = add(`${block.name}:${name}`, 'dbcolumn', line, column.start, column.end + 1);
                            declaration.bodyRange.end = { line, character: source.length };
                            declaration.params = types.filter(type => !['LIST', 'INDEXED', 'REQUIRED'].includes(type));
                        }
                    }
                }
            }
        }
    }
    for (const declaration of file.declarations) {
        if (extension === 'param') declaration.params = [declaration.properties.get('type') ?? 'int'];
        if (extension === 'enum') declaration.params = [declaration.properties.get('inputtype') ?? '', declaration.properties.get('outputtype') ?? ''];
    }
    return file;
}

export class SymbolIndex {
    private readonly files = new Map<string, IndexedFile>();
    private readonly declarations = new Map<string, Declaration[]>();
    private readonly names = new Map<string, Set<string>>();
    private readonly references = new Map<string, Occurrence[]>();
    private dirty = true;
    readonly dialect: Dialect;

    constructor(dialect: Dialect = { commands: new Map(), triggers: new Set(), types: new Set() }) {
        this.dialect = dialect;
    }

    update(uri: string, text: string): void {
        this.files.set(uri, parseFile(uri, text));
        this.dirty = true;
    }
    remove(uri: string): void {
        this.files.delete(uri);
        this.dirty = true;
    }
    has(uri: string): boolean {
        return this.files.has(uri);
    }
    text(uri: string): string | undefined {
        return this.files.get(uri)?.text;
    }
    lines(uri: string): readonly string[] | undefined {
        return this.files.get(uri)?.lines;
    }
    fileUris(): string[] {
        return [...this.files.keys()];
    }

    private candidates(name: string, kinds?: string[]): string[] {
        const keys = kinds ? kinds.map(kind => keyFor(kind, name)) : [...(this.names.get(name) ?? [])];
        return keys.filter(key => this.declarations.has(key));
    }

    private callDeclaration(file: IndexedFile, line: number, word: ParsedWord): Declaration | undefined {
        if (!word.callName) return undefined;
        const call = file.words.get(line)?.[word.callNameIndex ?? -1];
        const prefix = call?.value === word.callName ? file.lines[line][call.start - 1] : '';
        const kinds = prefixKinds[prefix] ?? ['command', 'proc', 'label'];
        const keys = this.candidates(word.callName, kinds);
        if (keys.length !== 1) return undefined;
        return this.declarations.get(keys[0])?.[0];
    }

    private typedKeys(name: string, type: string, file: IndexedFile, block?: Declaration): string[] {
        type = aliases[type] ?? type;
        if (primitiveTypes.has(type)) return [];
        if (type === 'component' && !name.includes(':')) name = `${path.basename(fileURLToPath(file.uri), '.if')}:${name}`;
        if (type === 'dbcolumn' && !name.includes(':')) {
            const table = block?.properties.get('table');
            if (!table) return [];
            name = `${table}:${name}`;
        }
        if (type === 'varp') return this.candidates(name, ['varp', 'varbit', 'varn', 'vars']);
        if (type === 'queue' || type === 'weakqueue' || type === 'strongqueue' || type === 'timer' || type === 'softtimer') return this.candidates(name, [`trigger:${type}`]);
        return this.candidates(name, [type]);
    }

    private configType(file: IndexedFile, line: number, word: ParsedWord, block?: Declaration): string | undefined {
        const key = word.configKey!;
        const index = word.paramIndex;
        if (index === undefined) return undefined;
        if (file.extension === 'enum') {
            if (key === 'val') return block?.params[index + (block.params[0] === 'autoint' ? 1 : 0)];
            if (key === 'default' && index === 0) return block?.params[1];
        }
        if (file.extension === 'param' && key === 'default' && index === 0) return block?.params[0];
        if (file.extension === 'if' && /^script\d+op\d+$/.test(key)) {
            const opcode = file.words
                .get(line)
                ?.find(token => token.configKey === key && token.paramIndex === 0)
                ?.value.toLowerCase();
            if (opcode === 'inv_count' || opcode === 'inv_contains') return ['int', 'component', 'obj'][index];
            if (['pushvar', 'testbit', 'push_varbit'].includes(opcode ?? '') && index === 1) return 'var';
            return undefined;
        }
        if ((key === 'param' || key === 'data') && index > 0) {
            const first = file.words.get(line)?.find(token => token.configKey === key && token.paramIndex === 0);
            if (!first) return undefined;
            const keys = this.typedKeys(first.value, key === 'param' ? 'param' : 'dbcolumn', file, block);
            const declarations = keys.flatMap(key => this.declarations.get(key) ?? []);
            return declarations.length === 1 ? declarations[0].params[index - 1] : undefined;
        }
        const direct = configTypes[key];
        if (direct) return direct[index];
        const matched = regexConfigTypes.find(entry => entry.files.includes(file.extension) && entry.regex.test(key));
        return matched?.ignore?.includes(word.value) ? undefined : matched?.params[index];
    }

    private resolveWord(file: IndexedFile, line: number, word: ParsedWord, block?: Declaration): string[] {
        if (word.inString) return [];
        const source = file.lines[line];
        const prefix = source[word.start - 1];
        if (prefix === '$') return [];
        if (prefixKinds[prefix]) return this.candidates(word.value, prefixKinds[prefix]);
        if (file.extension === 'pack') return [];
        if (file.extension !== 'rs2') {
            if (!word.configKey || word.index === 0) return [];
            if (['name', 'desc', 'text', 'activetext', 'op1', 'op2', 'op3', 'op4', 'op5', 'type', 'inputtype', 'outputtype'].includes(word.configKey)) return [];
            const type = this.configType(file, line, word, block);
            return type ? this.typedKeys(word.value, type, file, block) : [];
        }
        if (word.value === 'true' || word.value === 'false' || word.value === 'null' || /^\d/.test(word.value)) return [];
        const command = this.candidates(word.value, ['command']);
        // Upstream commandMatcher accepts zero-argument commands without parentheses.
        if (
            command.length &&
            (source
                .slice(word.end + 1)
                .trimStart()
                .startsWith('(') ||
                this.declarations.get(command[0])![0].params.length === 0)
        )
            return command;
        if (this.dialect.types.has(word.value.replace(/^def_/, ''))) return [];
        if (word.paramIndex !== undefined && word.callName) {
            if (word.callName === 'return' && block?.returns[word.paramIndex]) return this.typedKeys(word.value, block.returns[word.paramIndex], file, block);
            const callable = this.callDeclaration(file, line, word);
            const type = callable?.params[word.paramIndex];
            if (type) return this.typedKeys(word.value, type, file, block);
        }
        // Upstream resolves a bare label argument only when the identifier namespace is unique.
        const keys = this.candidates(word.value).filter(key => configKinds.has(this.declarations.get(key)![0].kind) || key.startsWith('label:') || key.startsWith('trigger:'));
        return keys.length === 1 ? keys : [];
    }

    /** Declarations first, then references. A changed signature can affect every caller. */
    private link(): void {
        if (!this.dirty) return;
        this.declarations.clear();
        this.names.clear();
        this.references.clear();
        for (const file of this.files.values()) {
            for (const declaration of file.declarations) {
                const found = this.declarations.get(declaration.key) ?? [];
                found.push(declaration);
                this.declarations.set(declaration.key, found);
                const names = this.names.get(declaration.name) ?? new Set<string>();
                names.add(declaration.key);
                this.names.set(declaration.name, names);
            }
        }
        // Config source wins over pack ids. Keep pack-only names navigable as a fallback.
        for (const [key, declarations] of this.declarations) {
            const source = declarations.filter(d => !d.packed);
            if (source.length) this.declarations.set(key, source);
        }
        for (const file of this.files.values()) {
            file.occurrences = [];
            let block: Declaration | undefined;
            let declarationIndex = 0;
            const add = (range: Range, keys: string[], declaration: boolean) => {
                if (!keys.length) return;
                const occurrence = { uri: file.uri, range, keys, declaration };
                file.occurrences.push(occurrence);
                for (const key of keys) {
                    const refs = this.references.get(key) ?? [];
                    refs.push(occurrence);
                    this.references.set(key, refs);
                }
            };
            for (let line = 0; line < file.lines.length; line++) {
                // parseFile emits declarations in source order; scan them once, not once per line.
                while (declarationIndex < file.declarations.length && file.declarations[declarationIndex].range.start.line < line) declarationIndex++;
                const nextDeclaration = file.declarations[declarationIndex];
                const declaration = nextDeclaration?.range.start.line === line ? nextDeclaration : undefined;
                if (declaration) {
                    if (declaration.kind !== 'dbcolumn') block = declaration;
                    if (this.declarations.get(declaration.key)?.includes(declaration)) add(declaration.range, [declaration.key], true);
                    // Trigger headers bind a config target as well as declaring the exact [type,name] script.
                    const trigger = declaration.kind.slice('trigger:'.length);
                    const targetType = /loc/.test(trigger) ? 'loc' : /npc/.test(trigger) ? 'npc' : /obj|held/.test(trigger) ? 'obj' : /button/.test(trigger) ? 'component' : undefined;
                    if (declaration.kind.startsWith('trigger:') && targetType) add(declaration.range, this.candidates(declaration.name, [targetType]), false);
                }
                for (const word of file.words.get(line) ?? []) {
                    if (declaration && word.start >= declaration.range.start.character && word.end < declaration.range.end.character) continue;
                    // Headers contain type/local declaration words, not references outside the target.
                    if (declaration && file.extension === 'rs2') continue;
                    add(tokenRange(line, word), this.resolveWord(file, line, word, block), false);
                }
            }
        }
        this.dirty = false;
    }

    at(uri: string, position: Position): Occurrence | undefined {
        this.link();
        const occurrences = this.files.get(uri)?.occurrences.filter(o => o.range.start.line === position.line) ?? [];
        return (
            occurrences.find(o => position.character >= o.range.start.character && position.character < o.range.end.character) ??
            occurrences.find(o => position.character === o.range.end.character) ??
            occurrences.find(o => position.character + 1 === o.range.start.character && /[~@^%]/.test(this.files.get(uri)!.lines[position.line][position.character] ?? ''))
        );
    }
    definitions(occurrence: Occurrence): Declaration[] {
        this.link();
        return occurrence.keys.flatMap(key => this.declarations.get(key) ?? []);
    }
    referencesTo(occurrence: Occurrence, includeDeclaration = true): Occurrence[] {
        this.link();
        const locations = occurrence.keys.flatMap(key => this.references.get(key) ?? []).filter(o => includeDeclaration || !o.declaration);
        return [...new Map(locations.map(o => [locationKey(o), o])).values()].sort((a, b) => a.uri.localeCompare(b.uri) || a.range.start.line - b.range.start.line || a.range.start.character - b.range.start.character);
    }
    symbols(uri?: string, query = ''): Declaration[] {
        this.link();
        const normalized = query.toLowerCase();
        return [...this.declarations.values()].flat().filter(d => (!uri || d.uri === uri) && d.name.toLowerCase().includes(normalized));
    }
    access(declaration: Declaration): CommandAccess | undefined {
        if (declaration.kind !== 'command') return undefined;
        const secondary = declaration.name.startsWith('.');
        const access = this.dialect.commands.get(declaration.name.replace(/^\./, ''));
        if (!access || !secondary) return access;
        return { ...access, require: access.require2 ?? access.require, set: access.set2 ?? access.set, corrupt: access.corrupt2 ?? access.corrupt };
    }
}

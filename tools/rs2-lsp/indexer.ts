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
import { forEachTokenizedLine, type ParsedWord } from './tokenizer.js';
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
    lineStarts: Uint32Array;
    declarations: Declaration[];
    references?: CompactReferences;
    referenceFileId: number;
}
interface CompactReferences {
    /** Per occurrence: line, start, exclusive end. */
    positions: Uint32Array;
    declarationFlags: Uint8Array;
    /** Occurrence i's symbol IDs are keyIds[keyOffsets[i]..keyOffsets[i + 1]]. */
    keyOffsets: Uint32Array;
    keyIds: Uint32Array;
}

class ReferencePostings {
    values = new Uint32Array(2);
    length = 0;

    add(fileId: number, occurrenceIndex: number): void {
        if (this.length + 2 > this.values.length) {
            const values = new Uint32Array(this.values.length * 2);
            values.set(this.values);
            this.values = values;
        }
        this.values[this.length++] = fileId;
        this.values[this.length++] = occurrenceIndex;
    }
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
function makeLineStarts(text: string): Uint32Array {
    let count = 1;
    for (let index = 0; index < text.length; index++) if (text.charCodeAt(index) === 10) count++;
    const starts = new Uint32Array(count);
    let line = 1;
    for (let index = 0; index < text.length; index++) {
        if (text.charCodeAt(index) === 10) starts[line++] = index + 1;
    }
    return starts;
}

function lineText(text: string, starts: Uint32Array, line: number): string {
    const start = starts[line];
    const hasNewline = line + 1 < starts.length;
    let end = hasNewline ? starts[line + 1] - 1 : text.length;
    if (hasNewline && end > start && text.charCodeAt(end - 1) === 13) end--;
    return text.slice(start, end);
}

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
    const starts = makeLineStarts(text);
    const file: IndexedFile = { uri, text, extension, lineStarts: starts, declarations: [], referenceFileId: -1 };
    const lastLine = lineText(text, starts, starts.length - 1);
    let block: Declaration | undefined;
    const add = (name: string, kind: string, line: number, start: number, end: number, packed = false) => {
        if (block && kind !== 'dbcolumn') block.bodyRange.end = { line, character: 0 };
        const source = lineText(text, starts, line);
        const declaration: Declaration = {
            key: keyFor(kind, name),
            name,
            kind,
            uri,
            range: Range.create(line, start, line, end),
            bodyRange: Range.create(line, 0, starts.length - 1, lastLine.length),
            text: source,
            info: /^\s*\/\/\s*(?:info|desc):\s*(.*)/.exec(line > 0 ? lineText(text, starts, line - 1) : '')?.[1],
            ...signature(source),
            properties: new Map(),
            packed
        };
        file.declarations.push(declaration);
        if (kind !== 'dbcolumn') block = declaration;
        return declaration;
    };
    const visitLine = (line: number, source: string, tokens: ParsedWord[]) => {
        if (extension === 'pack') {
            const entry = /^\s*\d+=(.+?)\s*$/.exec(source);
            if (entry) {
                const name = entry[1];
                const kind = path.basename(filename, '.pack');
                // script.pack has no trigger namespace. Source headers own script identity.
                if (kind !== 'script') add(name, kind, line, source.indexOf('=') + 1, source.indexOf('=') + 1 + name.length, true);
            }
            return;
        }
        // A comment or string containing a header must not manufacture a declaration.
        const first = tokens.find(word => !word.inString);
        if (!first) return;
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
    };
    if (extension === 'pack') {
        for (let line = 0; line < starts.length; line++) visitLine(line, lineText(text, starts, line), []);
    } else {
        forEachTokenizedLine(text, extension !== 'rs2', visitLine);
    }
    for (const declaration of file.declarations) {
        if (extension === 'param') declaration.params = [declaration.properties.get('type') ?? 'int'];
        if (extension === 'enum') declaration.params = [declaration.properties.get('inputtype') ?? '', declaration.properties.get('outputtype') ?? ''];
    }
    return file;
}

export class SymbolIndex {
    private readonly files = new Map<string, IndexedFile>();
    private readonly declarations = new Map<number, Declaration[]>();
    private readonly names = new Map<string, Set<number>>();
    private readonly keyIds = new Map<string, number>();
    private readonly keyStrings: string[] = [];
    private readonly references = new Map<number, ReferencePostings>();
    private readonly referenceFiles: IndexedFile[] = [];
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
        const text = this.files.get(uri)?.text;
        return text === undefined ? undefined : text.split(/\r?\n/);
    }
    fileUris(): string[] {
        return [...this.files.keys()];
    }

    private internKey(key: string): number {
        const found = this.keyIds.get(key);
        if (found !== undefined) return found;
        const id = this.keyStrings.length;
        this.keyIds.set(key, id);
        this.keyStrings.push(key);
        return id;
    }

    private candidates(name: string, kinds?: string[]): number[] {
        if (!kinds) return [...(this.names.get(name) ?? [])];
        const keys: number[] = [];
        for (const kind of kinds) {
            const id = this.keyIds.get(keyFor(kind, name));
            if (id !== undefined && this.declarations.has(id)) keys.push(id);
        }
        return keys;
    }

    private callDeclaration(word: ParsedWord, words: ParsedWord[], source: string): Declaration | undefined {
        if (!word.callName) return undefined;
        const call = words[word.callNameIndex ?? -1];
        const prefix = call?.value === word.callName ? source[call.start - 1] : '';
        const kinds = prefixKinds[prefix] ?? ['command', 'proc', 'label'];
        const keys = this.candidates(word.callName, kinds);
        if (keys.length !== 1) return undefined;
        return this.declarations.get(keys[0])?.[0];
    }

    private typedKeys(name: string, type: string, file: IndexedFile, block?: Declaration): number[] {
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

    private configType(file: IndexedFile, word: ParsedWord, words: ParsedWord[], block?: Declaration): string | undefined {
        const key = word.configKey!;
        const index = word.paramIndex;
        if (index === undefined) return undefined;
        if (file.extension === 'enum') {
            if (key === 'val') return block?.params[index + (block.params[0] === 'autoint' ? 1 : 0)];
            if (key === 'default' && index === 0) return block?.params[1];
        }
        if (file.extension === 'param' && key === 'default' && index === 0) return block?.params[0];
        if (file.extension === 'if' && /^script\d+op\d+$/.test(key)) {
            const opcode = words.find(token => token.configKey === key && token.paramIndex === 0)?.value.toLowerCase();
            if (opcode === 'inv_count' || opcode === 'inv_contains') return ['int', 'component', 'obj'][index];
            if (['pushvar', 'testbit', 'push_varbit'].includes(opcode ?? '') && index === 1) return 'var';
            return undefined;
        }
        if ((key === 'param' || key === 'data') && index > 0) {
            const first = words.find(token => token.configKey === key && token.paramIndex === 0);
            if (!first) return undefined;
            const keys = this.typedKeys(first.value, key === 'param' ? 'param' : 'dbcolumn', file, block);
            const declarations = keys.flatMap(keyId => this.declarations.get(keyId) ?? []);
            return declarations.length === 1 ? declarations[0].params[index - 1] : undefined;
        }
        const direct = configTypes[key];
        if (direct) return direct[index];
        const matched = regexConfigTypes.find(entry => entry.files.includes(file.extension) && entry.regex.test(key));
        return matched?.ignore?.includes(word.value) ? undefined : matched?.params[index];
    }

    private resolveWord(file: IndexedFile, word: ParsedWord, words: ParsedWord[], source: string, block?: Declaration): number[] {
        if (word.inString) return [];
        const prefix = source[word.start - 1];
        if (prefix === '$') return [];
        if (prefixKinds[prefix]) return this.candidates(word.value, prefixKinds[prefix]);
        if (file.extension === 'pack') return [];
        if (file.extension !== 'rs2') {
            if (!word.configKey || word.index === 0) return [];
            if (['name', 'desc', 'text', 'activetext', 'op1', 'op2', 'op3', 'op4', 'op5', 'type', 'inputtype', 'outputtype'].includes(word.configKey)) return [];
            const type = this.configType(file, word, words, block);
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
            const callable = this.callDeclaration(word, words, source);
            const type = callable?.params[word.paramIndex];
            if (type) return this.typedKeys(word.value, type, file, block);
        }
        // Upstream resolves a bare label argument only when the identifier namespace is unique.
        const keys = this.candidates(word.value).filter(id => {
            const key = this.keyStrings[id]!;
            const kind = this.declarations.get(id)![0].kind;
            return configKinds.has(kind) || key.startsWith('label:') || key.startsWith('trigger:');
        });
        return keys.length === 1 ? keys : [];
    }

    /** Declarations are linked first; a changed signature invalidates every lazy reference scan. */
    private link(): void {
        if (!this.dirty) return;
        this.declarations.clear();
        this.names.clear();
        this.keyIds.clear();
        this.keyStrings.length = 0;
        this.references.clear();
        this.referenceFiles.length = 0;
        for (const file of this.files.values()) {
            file.references = undefined;
            file.referenceFileId = this.referenceFiles.length;
            this.referenceFiles.push(file);
            for (const declaration of file.declarations) {
                const keyId = this.internKey(declaration.key);
                declaration.key = this.keyStrings[keyId]!;
                const found = this.declarations.get(keyId) ?? [];
                found.push(declaration);
                this.declarations.set(keyId, found);
                const names = this.names.get(declaration.name) ?? new Set<number>();
                names.add(keyId);
                this.names.set(declaration.name, names);
            }
        }
        // Config source wins over pack ids. Keep pack-only names navigable as a fallback.
        for (const declarations of this.declarations.values()) {
            let hasSource = false;
            for (const declaration of declarations) if (!declaration.packed) hasSource = true;
            if (hasSource) {
                let count = 0;
                for (const declaration of declarations) if (!declaration.packed) declarations[count++] = declaration;
                declarations.length = count;
            }
        }
        this.dirty = false;
    }

    private addReference(keyId: number, fileId: number, occurrenceIndex: number): void {
        let postings = this.references.get(keyId);
        if (!postings) {
            postings = new ReferencePostings();
            this.references.set(keyId, postings);
        }
        postings.add(fileId, occurrenceIndex);
    }

    private ensureFileReferences(file: IndexedFile): CompactReferences {
        if (file.references) return file.references;
        const positions: number[] = [];
        const declarationFlags: number[] = [];
        const keyOffsets: number[] = [0];
        const keyIds: number[] = [];
        const add = (line: number, start: number, end: number, keys: number[], declaration: boolean) => {
            if (!keys.length) return;
            const occurrenceIndex = declarationFlags.length;
            positions.push(line, start, end);
            declarationFlags.push(declaration ? 1 : 0);
            for (const keyId of keys) {
                keyIds.push(keyId);
                this.addReference(keyId, file.referenceFileId, occurrenceIndex);
            }
            keyOffsets.push(keyIds.length);
        };
        let block: Declaration | undefined;
        let declarationIndex = 0;
        const visitLine = (line: number, source: string, words: ParsedWord[]) => {
            // parseFile emits declarations in source order; scan them once, not once per line.
            while (declarationIndex < file.declarations.length && file.declarations[declarationIndex].range.start.line < line) declarationIndex++;
            const nextDeclaration = file.declarations[declarationIndex];
            const declaration = nextDeclaration?.range.start.line === line ? nextDeclaration : undefined;
            if (declaration) {
                if (declaration.kind !== 'dbcolumn') block = declaration;
                const declarationKeyId = this.keyIds.get(declaration.key)!;
                if (this.declarations.get(declarationKeyId)?.includes(declaration)) add(line, declaration.range.start.character, declaration.range.end.character, [declarationKeyId], true);
                // Trigger headers bind a config target as well as declaring the exact [type,name] script.
                const trigger = declaration.kind.slice('trigger:'.length);
                const targetType = /loc/.test(trigger) ? 'loc' : /npc/.test(trigger) ? 'npc' : /obj|held/.test(trigger) ? 'obj' : /button/.test(trigger) ? 'component' : undefined;
                if (declaration.kind.startsWith('trigger:') && targetType) {
                    add(line, declaration.range.start.character, declaration.range.end.character, this.candidates(declaration.name, [targetType]), false);
                }
            }
            for (const word of words) {
                if (declaration && word.start >= declaration.range.start.character && word.end < declaration.range.end.character) continue;
                // Headers contain type/local declaration words, not references outside the target.
                if (declaration && file.extension === 'rs2') continue;
                add(line, word.start, word.end + 1, this.resolveWord(file, word, words, source, block), false);
            }
        };
        if (file.extension === 'pack') {
            for (let line = 0; line < file.lineStarts.length; line++) visitLine(line, lineText(file.text, file.lineStarts, line), []);
        } else {
            forEachTokenizedLine(file.text, file.extension !== 'rs2', visitLine);
        }
        const references: CompactReferences = {
            positions: Uint32Array.from(positions),
            declarationFlags: Uint8Array.from(declarationFlags),
            keyOffsets: Uint32Array.from(keyOffsets),
            keyIds: Uint32Array.from(keyIds)
        };
        file.references = references;
        return references;
    }

    private occurrence(file: IndexedFile, references: CompactReferences, occurrenceIndex: number): Occurrence {
        const positionOffset = occurrenceIndex * 3;
        const keyStart = references.keyOffsets[occurrenceIndex]!;
        const keyEnd = references.keyOffsets[occurrenceIndex + 1]!;
        const keys = new Array<string>(keyEnd - keyStart);
        for (let index = keyStart; index < keyEnd; index++) keys[index - keyStart] = this.keyStrings[references.keyIds[index]!]!;
        const line = references.positions[positionOffset]!;
        const start = references.positions[positionOffset + 1]!;
        const end = references.positions[positionOffset + 2]!;
        return {
            uri: file.uri,
            range: Range.create(line, start, line, end),
            keys,
            declaration: references.declarationFlags[occurrenceIndex] !== 0
        };
    }

    private declarationAt(file: IndexedFile, position: Position): Occurrence | undefined {
        const source = lineText(file.text, file.lineStarts, position.line);
        let low = 0;
        let high = file.declarations.length;
        while (low < high) {
            const middle = (low + high) >>> 1;
            if (file.declarations[middle].range.start.line < position.line) low = middle + 1;
            else high = middle;
        }
        for (let index = low; index < file.declarations.length && file.declarations[index].range.start.line === position.line; index++) {
            const declaration = file.declarations[index];
            const keyId = this.keyIds.get(declaration.key);
            if (keyId === undefined || !this.declarations.get(keyId)?.includes(declaration)) continue;
            const start = declaration.range.start.character;
            const end = declaration.range.end.character;
            if ((position.character >= start && position.character < end) || (position.character + 1 === start && /[~@^%]/.test(source[position.character] ?? ''))) {
                return { uri: file.uri, range: declaration.range, keys: [declaration.key], declaration: true };
            }
        }
        return undefined;
    }

    at(uri: string, position: Position): Occurrence | undefined {
        this.link();
        const file = this.files.get(uri);
        if (!file || position.line < 0 || position.line >= file.lineStarts.length) return undefined;
        const declaration = this.declarationAt(file, position);
        if (declaration) return declaration;
        const references = this.ensureFileReferences(file);
        const count = references.declarationFlags.length;
        let low = 0;
        let high = count;
        while (low < high) {
            const middle = (low + high) >>> 1;
            if (references.positions[middle * 3]! < position.line) low = middle + 1;
            else high = middle;
        }
        let endMatch = -1;
        let prefixMatch = -1;
        const source = lineText(file.text, file.lineStarts, position.line);
        for (let index = low; index < count && references.positions[index * 3] === position.line; index++) {
            const start = references.positions[index * 3 + 1]!;
            const end = references.positions[index * 3 + 2]!;
            if (position.character >= start && position.character < end) return this.occurrence(file, references, index);
            if (endMatch < 0 && position.character === end) endMatch = index;
            if (prefixMatch < 0 && position.character + 1 === start && /[~@^%]/.test(source[position.character] ?? '')) {
                prefixMatch = index;
            }
        }
        const match = endMatch >= 0 ? endMatch : prefixMatch;
        return match < 0 ? undefined : this.occurrence(file, references, match);
    }
    definitions(occurrence: Occurrence): Declaration[] {
        this.link();
        return occurrence.keys.flatMap(key => {
            const keyId = this.keyIds.get(key);
            return keyId === undefined ? [] : (this.declarations.get(keyId) ?? []);
        });
    }
    referencesTo(occurrence: Occurrence, includeDeclaration = true): Occurrence[] {
        this.link();
        for (const file of this.files.values()) this.ensureFileReferences(file);
        const locations = new Map<string, Occurrence>();
        for (const key of occurrence.keys) {
            const keyId = this.keyIds.get(key);
            const postings = keyId === undefined ? undefined : this.references.get(keyId);
            if (!postings) continue;
            for (let offset = 0; offset < postings.length; offset += 2) {
                const file = this.referenceFiles[postings.values[offset]!]!;
                const references = file.references!;
                const occurrenceIndex = postings.values[offset + 1]!;
                if (!includeDeclaration && references.declarationFlags[occurrenceIndex]) continue;
                const item = this.occurrence(file, references, occurrenceIndex);
                locations.set(locationKey(item), item);
            }
        }
        return [...locations.values()].sort((a, b) => a.uri.localeCompare(b.uri) || a.range.start.line - b.range.start.line || a.range.start.character - b.range.start.character);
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

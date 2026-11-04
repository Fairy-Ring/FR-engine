import { DocumentSymbol, ErrorCodes, MarkupKind, ResponseError, SymbolInformation, SymbolKind, type Hover, type Location, type Position, type Range, type WorkspaceEdit } from 'vscode-languageserver/node.js';
import { SymbolIndex, type Declaration, type Occurrence } from './indexer.js';

const renameKinds = new Set(['proc', 'label', 'constant']);
function symbolKind(declaration: Declaration): SymbolKind {
    if (declaration.kind === 'constant') return SymbolKind.Constant;
    if (declaration.kind.startsWith('var')) return SymbolKind.Variable;
    if (declaration.kind === 'proc' || declaration.kind === 'label' || declaration.kind === 'command') return SymbolKind.Function;
    if (declaration.kind.startsWith('trigger:')) return SymbolKind.Event;
    return SymbolKind.Object;
}

export class Handlers {
    constructor(readonly index: SymbolIndex) {}

    definition(uri: string, position: Position): Location[] {
        const occurrence = this.index.at(uri, position);
        if (!occurrence) return [];
        return this.index.definitions(occurrence).map(d => ({ uri: d.uri, range: d.range }));
    }
    references(uri: string, position: Position, includeDeclaration: boolean): Location[] {
        const occurrence = this.index.at(uri, position);
        return occurrence ? this.index.referencesTo(occurrence, includeDeclaration).map(o => ({ uri: o.uri, range: o.range })) : [];
    }
    hover(uri: string, position: Position): Hover | null {
        const occurrence = this.index.at(uri, position);
        if (!occurrence) return null;
        const declarations = this.index.definitions(occurrence);
        if (!declarations.length) return null;
        const sections = declarations.map(declaration => {
            const access = this.index.access(declaration);
            const lines = [`**${declaration.kind} ${declaration.name}**`, '', '```runescript', declaration.text.trim(), '```'];
            if (declaration.info) lines.push('', declaration.info);
            if (access) {
                const required = access.require ?? [];
                lines.push('', `Required pointers: ${required.length ? required.map(name => `\`${name}\``).join(', ') : 'none'}.`);
                const protectedAccess = required.filter(name => name.startsWith('p_active_player'));
                if (protectedAccess.length) lines.push(`Protected access required: ${protectedAccess.map(name => (name.endsWith('2') ? 'secondary player' : 'active player')).join(', ')}.`);
                if (access.set?.length) lines.push(`Sets pointers${access.conditional ? ' on success' : ''}: ${access.set.map(name => `\`${name}\``).join(', ')}.`);
                if (access.corrupt?.length) lines.push(`Invalidates pointers: ${access.corrupt.map(name => `\`${name}\``).join(', ')}.`);
            }
            if (declaration.properties.size) {
                lines.push('', '```ini', ...[...declaration.properties].map(([key, value]) => `${key}=${value}`), '```');
            }
            lines.push('', `${declaration.uri}:${declaration.range.start.line + 1}`);
            return lines.join('\n');
        });
        return { range: occurrence.range, contents: { kind: MarkupKind.Markdown, value: sections.join('\n\n---\n\n') } };
    }
    documentSymbols(uri: string): DocumentSymbol[] {
        return this.index.symbols(uri).map(d => DocumentSymbol.create(d.name, d.kind, symbolKind(d), d.bodyRange, d.range));
    }
    workspaceSymbols(query: string): SymbolInformation[] {
        return this.index.symbols(undefined, query).map(d => SymbolInformation.create(d.name, symbolKind(d), d.range, d.uri, d.kind));
    }

    private renameTarget(uri: string, position: Position): { occurrence: Occurrence; declaration: Declaration } {
        const occurrence = this.index.at(uri, position);
        if (!occurrence || occurrence.keys.length !== 1) throw new ResponseError(ErrorCodes.InvalidParams, 'Rename requires one unambiguous proc, label, or constant.');
        const declarations = this.index.definitions(occurrence);
        if (declarations.length !== 1 || !renameKinds.has(declarations[0].kind)) throw new ResponseError(ErrorCodes.InvalidParams, 'Only procs, labels, and constants can be renamed. Duplicate declarations must be fixed first.');
        return { occurrence, declaration: declarations[0] };
    }
    prepareRename(uri: string, position: Position): { range: Range; placeholder: string } {
        const { occurrence, declaration } = this.renameTarget(uri, position);
        return { range: occurrence.range, placeholder: declaration.name };
    }
    rename(uri: string, position: Position, newName: string): WorkspaceEdit {
        const { occurrence, declaration } = this.renameTarget(uri, position);
        if (!/^[A-Za-z_][A-Za-z0-9_]*$/.test(newName)) throw new ResponseError(ErrorCodes.InvalidParams, 'Use an identifier without a ~, @, or ^ prefix.');
        if (newName !== declaration.name && this.index.symbols().some(d => d.kind === declaration.kind && d.name === newName)) throw new ResponseError(ErrorCodes.InvalidParams, `A ${declaration.kind} named ${newName} already exists.`);
        const changes: NonNullable<WorkspaceEdit['changes']> = {};
        for (const reference of this.index.referencesTo(occurrence)) {
            (changes[reference.uri] ??= []).push({ range: reference.range, newText: newName });
        }
        return { changes };
    }
}

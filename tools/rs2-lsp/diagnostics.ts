import { DiagnosticSeverity, type Diagnostic, type Position } from 'vscode-languageserver/node.js';
import type { Rs2Diagnostic } from './compiler.js';

function position(line: number, column: number, lines: readonly string[]): Position {
    const row = Math.max(0, line - 1);
    let remaining = Math.max(0, column - 1);
    let character = 0;
    // ANTLR reports Unicode code points; LSP and the index use UTF-16 code units.
    for (const point of lines[row] ?? '') {
        if (remaining-- === 0) break;
        character += point.length;
    }
    return { line: row, character };
}

export function lspDiagnostic(diagnostic: Rs2Diagnostic, lines: readonly string[]): Diagnostic {
    const severity = { error: DiagnosticSeverity.Error, warning: DiagnosticSeverity.Warning, info: DiagnosticSeverity.Information, hint: DiagnosticSeverity.Hint };
    return {
        range: {
            start: position(diagnostic.line, diagnostic.col, lines),
            end: position(diagnostic.endLine, diagnostic.endCol, lines)
        },
        severity: severity[diagnostic.severity],
        message: diagnostic.message,
        source: 'RuneScript',
        code: diagnostic.stage
    };
}

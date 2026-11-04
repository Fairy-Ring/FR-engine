import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';

import { checkContent, formatDiagnostic, matchesOnly, parseCompilerOutput, type Diagnostic } from '#tools/rs2check.js';

// ---- the compiler's text output becomes diagnostics ----
{
    const { diagnostics, unparsed } = parseCompilerOutput([
        "/c/scripts/a.rs2:2:1: ERROR: 'mess' cannot be resolved to a command.",
        '    > mess("hello");',
        '    > ^',
        "/c/scripts/a.rs2:5:3: SYNTAX_ERROR: missing ';' at 'mes' []",
        '    >   mes("x")',
        '    >   ^',
        "/c/scripts/b.rs2:9:1: HINT: [ 'active_npc' ] required here.",
        '    > npc_say("x");',
        '    > ^',
        '/c/scripts/c.rs2:4:2: WARNING: first line',
        'second line of the same message',
        '/c/scripts/d.rs2:1:5: ERROR: from a macro',
        '    > @call',
        '    > ^',
        "/c/scripts/d.macro:7:2: NOTE: expanded from macro 'call'",
        '    > #define call',
        '    > ^',
        'something the handler did not print'
    ]);

    assert.deepEqual(
        diagnostics.map(d => [d.file, d.line, d.column, d.severity, d.kind]),
        [
            ['/c/scripts/a.rs2', 2, 1, 'error', 'ERROR'],
            ['/c/scripts/a.rs2', 5, 3, 'error', 'SYNTAX_ERROR'],
            ['/c/scripts/b.rs2', 9, 1, 'hint', 'HINT'],
            ['/c/scripts/c.rs2', 4, 2, 'warning', 'WARNING'],
            ['/c/scripts/d.rs2', 1, 5, 'error', 'ERROR']
        ]
    );
    assert.equal(diagnostics[0].message, "'mess' cannot be resolved to a command.");
    assert.deepEqual(diagnostics[0].context, ['mess("hello");', '^']);
    assert.equal(diagnostics[3].message, 'first line\nsecond line of the same message');
    assert.deepEqual(diagnostics[4].notes, [{ file: '/c/scripts/d.macro', line: 7, column: 2, message: "expanded from macro 'call'", context: ['#define call', '^'] }]);
    assert.deepEqual(unparsed, ['something the handler did not print']);

    const text = (d: Diagnostic, relativeTo: string | null, context: boolean) => formatDiagnostic(d, relativeTo, context);
    assert.equal(text(diagnostics[0], null, false), "/c/scripts/a.rs2:2:1: error: 'mess' cannot be resolved to a command.");
    assert.equal(text(diagnostics[0], '/c', false), "scripts/a.rs2:2:1: error: 'mess' cannot be resolved to a command.");
    assert.equal(text(diagnostics[0], '/c', true), 'scripts/a.rs2:2:1: error: \'mess\' cannot be resolved to a command.\n    > mess("hello");\n    > ^');
    assert.equal(text(diagnostics[3], '/c', false), 'scripts/c.rs2:4:2: warning: first line\n    second line of the same message');
    assert.equal(text(diagnostics[4], '/c', false), "scripts/d.rs2:1:5: error: from a macro\nscripts/d.macro:7:2: note: expanded from macro 'call'");
}

// A lexer diagnostic is one console.log call even when its message contains a newline.
{
    const message = "token recognition error at: '\"unfinished\n'";
    const { diagnostics, unparsed } = parseCompilerOutput([`/c/scripts/string.rs2:2:5: SYNTAX_ERROR: ${message}`, '    > mes("unfinished', '    >     ^', "/c/scripts/string.rs2:2:1: NOTE: expanded from macro 'line\nbreak'"]);
    assert.deepEqual(unparsed, []);
    assert.equal(diagnostics.length, 1);
    assert.equal(diagnostics[0].message, message);
    assert.deepEqual(diagnostics[0].context, ['mes("unfinished', '    ^']);
    assert.equal(diagnostics[0].notes[0].message, "expanded from macro 'line\nbreak'");
}

// ---- --only globs ----
{
    assert.ok(matchesOnly('/c/scripts/quests/z/a.rs2', '/c', ['scripts/quests/**']));
    assert.ok(matchesOnly('/c/scripts/quests/z/a.rs2', '/c', ['**/z/*.rs2']));
    assert.ok(matchesOnly('/c/scripts/quests/z/a.rs2', '/c', ['/c/scripts/quests/z/a.rs2']));
    assert.ok(matchesOnly('/c/scripts/quests/z/a.rs2', '/c', ['scripts/areas/**', '**/a.rs2']));
    assert.ok(!matchesOnly('/c/scripts/quests/z/a.rs2', '/c', ['scripts/areas/**']));
    assert.ok(!matchesOnly('/c/scripts/quests/z/a.rs2', '/c', []));
}

// ---- a tree in the compiler's real layout, checked without any pack ----
const outDir = path.join(path.resolve(import.meta.dirname, '..'), 'out');
const createdOutDir = !fs.existsSync(outDir);
fs.mkdirSync(outDir, { recursive: true });
const scratch = fs.mkdtempSync(path.join(outDir, 'rs2check-'));

const ENGINE_RS2 = '[command,mes](string $text)\n[command,p_delay](int $delay)\n';
const NPC = '[test_npc]\n';
const OK = '[opnpc1,test_npc]\nmes("hello");\np_delay(1);\n';

let trees = 0;
function tree(files: Record<string, string>): string {
    const dir = path.join(scratch, `t${trees++}`);
    for (const [file, text] of Object.entries({ 'scripts/engine.rs2': ENGINE_RS2, 'scripts/test.npc': NPC, ...files })) {
        fs.mkdirSync(path.dirname(path.join(dir, file)), { recursive: true });
        fs.writeFileSync(path.join(dir, file), text);
    }

    return dir;
}

function listing(dir: string): string[] {
    return fs.readdirSync(dir, { recursive: true, withFileTypes: true }).map(entry => path.join(entry.parentPath, entry.name) + (entry.isFile() ? `:${fs.statSync(path.join(entry.parentPath, entry.name)).mtimeMs}` : ''));
}

// [line, column] and the start of the message of each reported error
function errors(dir: string) {
    const result = checkContent(dir);
    assert.equal(result.internalError, null);
    return result.diagnostics.filter(d => d.severity === 'error').map(d => [path.relative(dir, d.file), d.line, d.column, d.kind, d.message] as const);
}

try {
    // clean tree: nothing reported, nothing written
    {
        const dir = tree({ 'scripts/test.rs2': OK });
        const before = listing(dir);
        const result = checkContent(dir);
        assert.deepEqual(result.diagnostics, []);
        assert.deepEqual(result.unparsed, []);
        assert.equal(result.internalError, null);
        assert.equal(result.scriptCount, 1);
        assert.deepEqual(listing(dir), before);
    }

    // the five common mistakes, each reported at the line (and column) where the compiler found it
    assert.deepEqual(errors(tree({ 'scripts/test.rs2': '[opnpc1,test_npc]\nmess("hello");\n' })), [['scripts/test.rs2', 2, 1, 'ERROR', "'mess' cannot be resolved to a command."]]);
    assert.deepEqual(errors(tree({ 'scripts/test.rs2': '[opnpc1,test_npc]\nmes("hello");\np_delay("one");\n' })), [['scripts/test.rs2', 3, 1, 'ERROR', "Type mismatch: 'string' was given but 'int' was expected."]]);
    assert.deepEqual(errors(tree({ 'scripts/test.rs2': '[opnpc1,test_npc]\n~nothing(1);\n' })), [['scripts/test.rs2', 2, 1, 'ERROR', "'~nothing' cannot be resolved to a proc."]]);
    assert.deepEqual(errors(tree({ 'scripts/test.rs2': '[opnpc1,test_npc]\nmes($text);\n' })), [['scripts/test.rs2', 2, 5, 'ERROR', "'$text' cannot be resolved to a local variable."]]);
    assert.deepEqual(errors(tree({ 'scripts/test.rs2': '[bogus1,test_npc]\nmes("hello");\n' })), [['scripts/test.rs2', 1, 2, 'ERROR', "'bogus1' is not a valid trigger type."]]);

    // a syntax error is reported at the token after the missing `;`, and hides later stages
    assert.deepEqual(errors(tree({ 'scripts/test.rs2': '[opnpc1,test_npc]\nmes("a")\nmes("b");\nmess("c");\n' })), [['scripts/test.rs2', 3, 1, 'SYNTAX_ERROR', "missing ';' at 'mes' []"]]);

    // The compiler emits the lexer error as one log string containing an embedded newline.
    {
        const result = checkContent(tree({ 'scripts/test.rs2': '[opnpc1,test_npc]\nmes("unfinished);\n' }));
        assert.equal(result.internalError, null);
        assert.deepEqual(result.unparsed, []);
        assert(result.diagnostics.some(d => d.kind === 'SYNTAX_ERROR' && /token recognition error/.test(d.message)));
    }

    // a command declared in engine.rs2 that the engine has no opcode for: the compiler throws at the end instead of reporting
    const noOpcode = { 'scripts/engine.rs2': `${ENGINE_RS2}[command,not_an_opcode]()\n`, 'scripts/test.rs2': '[opnpc1,test_npc]\nnot_an_opcode();\n' };
    {
        const result = checkContent(tree(noOpcode));
        assert.deepEqual(result.diagnostics, []);
        assert.equal(result.internalError?.message, 'Missing opcode id for command not_an_opcode');
    }

    // several errors in several files in one run, sorted by file then position
    assert.deepEqual(
        errors(tree({ 'scripts/b.rs2': '[opnpc2,test_npc]\nmess("b");\n', 'scripts/a.rs2': '[opnpc1,test_npc]\nmes("a");\nmess("a");\nmess("a");\n' })).map(e => `${e[0]}:${e[1]}`),
        ['scripts/a.rs2:3', 'scripts/a.rs2:4', 'scripts/b.rs2:2']
    );

    // symbols come from the config sources: a new varp is known as soon as its .varp file has it, with no .pack file anywhere
    assert.deepEqual(errors(tree({ 'scripts/test.rs2': '[opnpc1,test_npc]\n%test_var = 1;\n', 'scripts/test.varp': '[test_var]\nscope=perm\n' })), []);
    assert.deepEqual(errors(tree({ 'scripts/test.rs2': '[opnpc1,test_npc]\n%test_var = 1;\n' })), [['scripts/test.rs2', 2, 1, 'ERROR', "'%test_var' cannot be resolved to a game variable."]]);

    // the var type is read from the config: a string varp cannot be passed where an int is expected, an int varp (the default) can
    const useVar = '[opnpc1,test_npc]\np_delay(%test_var);\n';
    assert.deepEqual(errors(tree({ 'scripts/test.rs2': useVar, 'scripts/test.varp': '[test_var]\ntype=string\n' })), [['scripts/test.rs2', 2, 1, 'ERROR', "Type mismatch: 'string' was given but 'int' was expected."]]);
    assert.deepEqual(errors(tree({ 'scripts/test.rs2': useVar, 'scripts/test.varp': '[test_var]\ntype=int\n' })), []);
    assert.deepEqual(errors(tree({ 'scripts/test.rs2': useVar, 'scripts/test.varp': '[test_var]\nscope=perm\n' })), []);

    // a config the build would refuse is reported at its line, and the compiler still runs
    assert.deepEqual(errors(tree({ 'scripts/test.rs2': OK, 'scripts/test.varp': '[test_var]\nscope=perm\ntype=bogus\n' })), [['scripts/test.varp', 3, 1, 'CONFIG', '[test_var] has an invalid type: bogus']]);
    assert.deepEqual(
        errors(tree({ 'scripts/test.rs2': '[opnpc1,test_npc]\nmes("a");\n/* never closed\n' })).map(e => [e[1], e[3]]),
        [
            [3, 'SYNTAX_ERROR'],
            [3, 'CONFIG']
        ]
    );

    // the CLI: output format, exit status, --only, --json
    {
        const run = (...args: string[]) => spawnSync(process.execPath, ['--import', 'tsx', 'tools/rs2check.ts', ...args], { cwd: path.resolve(import.meta.dirname, '..'), encoding: 'utf8' });
        const bad = tree({ 'scripts/a.rs2': '[opnpc1,test_npc]\nmess("a");\n', 'scripts/b.rs2': '[opnpc2,test_npc]\nmes("b");\n' });
        const good = tree({ 'scripts/test.rs2': OK });

        const clean = run('--content', good);
        assert.equal(clean.status, 0);
        assert.equal(clean.stdout, '');
        assert.match(clean.stderr, /0 errors, 0 warnings \(1 scripts/);

        const failed = run('--content', bad, '--relative');
        assert.equal(failed.status, 1);
        assert.equal(failed.stdout, "scripts/a.rs2:2:1: error: 'mess' cannot be resolved to a command.\n");
        assert.match(failed.stderr, /1 error, 0 warnings/);

        assert.equal(run('--content', bad, '--relative', '--only', 'scripts/a.rs2').status, 1);
        const hidden = run('--content', bad, '--relative', '--only', 'scripts/b.rs2');
        assert.equal(hidden.status, 0);
        assert.equal(hidden.stdout, '');
        assert.match(hidden.stderr, /1 more error outside --only/);

        const json = JSON.parse(run('--content', bad, '--json').stdout);
        assert.equal(json.summary.errors, 1);
        assert.equal(json.diagnostics[0].file, path.join(bad, 'scripts/a.rs2'));
        assert.equal(json.diagnostics[0].line, 2);
        assert.equal(json.diagnostics[0].column, 1);

        const crashed = run('--content', tree(noOpcode));
        assert.equal(crashed.status, 1);
        assert.match(crashed.stderr, /internal compiler error: Error: Missing opcode id for command not_an_opcode/);

        assert.equal(run('--content', path.join(scratch, 'missing')).status, 2);
        assert.equal(run('--nonsense').status, 2);
    }
} finally {
    fs.rmSync(scratch, { recursive: true, force: true });
    if (createdOutDir && fs.readdirSync(outDir).length === 0) {
        fs.rmdirSync(outDir);
    }
}

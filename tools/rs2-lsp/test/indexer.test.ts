import assert from 'node:assert/strict';
import test from 'node:test';
import { pathToFileURL } from 'node:url';
import { SymbolIndex } from '../indexer.js';
import { Handlers } from '../handlers.js';
import { tokenize } from '../tokenizer.js';

const uri = (name: string) => pathToFileURL(`/runescript-test/${name}`).href;
const dialect = {
    commands: new Map([['p_delay', { require: ['p_active_player'], require2: ['p_active_player2'] }]]),
    triggers: new Set(['proc', 'label', 'oploc1']),
    types: new Set(['int', 'string', 'obj', 'npc', 'inv', 'label'])
};
function fixture() {
    const index = new SymbolIndex(dialect);
    index.update(uri('engine.rs2'), '[command,inv_add](inv $inv, namedobj $item, int $count)\n[command,npc_add](npc $type)\n[command,p_delay](int $delay)\n[command,.p_delay](int $delay)');
    index.update(uri('items.obj'), '[shared]\nname=Shared object\n[staff]\nname=Staff');
    index.update(uri('npcs.npc'), '[shared]\nname=Shared NPC');
    index.update(uri('player.inv'), '[inv]\nprotect=yes\nsize=28');
    index.update(uri('quest.varp'), '[quest_stage]\ntype=int');
    index.update(uri('quest.varbit'), '[quest_flag]\nbasevar=quest_stage\nstartbit=0\nendbit=1');
    index.update(uri('quest.constant'), '^quest_done=3');
    index.update(uri('defs.rs2'), '[proc,award](obj $item)\ninv_add(inv, $item, 1);\n[label,finished]\n%quest_stage = ^quest_done;');
    index.update(uri('calls.rs2'), '[proc,begin]\n~award(staff);\n@finished;\ninv_add(inv, shared, 1);\nnpc_add(shared);\n%quest_flag = 1;\np_delay(1);\n.p_delay(2);\n// ~award(staff); ^quest_done\nmes("~award(staff) ^quest_done <%quest_stage>");');
    return { index, handlers: new Handlers(index) };
}

test('tokenizer ports comment, string interpolation, nested-call and config context', () => {
    const parsed = tokenize('/* ^fake\n~also_fake */\nfoo(1, bar(obj)); // ~ignored\nmes("ignore ^fake <%real>");');
    assert.deepEqual(parsed.words.get(0), []);
    assert.deepEqual(parsed.words.get(1), []);
    const nested = parsed.words.get(2)!.find(word => word.value === 'obj')!;
    assert.equal(nested.callName, 'bar');
    assert.equal(nested.paramIndex, 0);
    assert(parsed.words.get(3)!.some(word => word.value === 'real' && word.inInterpolation));
    assert(!parsed.words.get(3)!.some(word => word.value === 'fake' && !word.inString));
    const config = tokenize('[bits]\nbasevar=quest_stage\nname=Text with words', true);
    assert.equal(config.words.get(1)![1].configKey, 'basevar');
});

test('definition and typed matching distinguish colliding config namespaces', () => {
    const { handlers } = fixture();
    assert.equal(handlers.definition(uri('calls.rs2'), { line: 1, character: 2 })[0].uri, uri('defs.rs2'));
    assert.equal(handlers.definition(uri('calls.rs2'), { line: 3, character: 13 })[0].uri, uri('items.obj'));
    assert.equal(handlers.definition(uri('calls.rs2'), { line: 4, character: 10 })[0].uri, uri('npcs.npc'));
    assert.equal(handlers.definition(uri('calls.rs2'), { line: 5, character: 2 })[0].uri, uri('quest.varbit'));
    assert.equal(handlers.definition(uri('quest.varbit'), { line: 1, character: 10 })[0].uri, uri('quest.varp'));
    assert.deepEqual(handlers.definition(uri('calls.rs2'), { line: 8, character: 5 }), []);
});

test('zero-argument engine commands resolve without parentheses, including type-name collisions', () => {
    const { index, handlers } = fixture();
    index.update(uri('values.rs2'), '[command,coord]()(coord)\n[command,npc_coord]()(coord)\n[command,needs_argument](int $value)\n[proc,use_values]\ndef_coord $here = coord;\ndef_coord $npc = npc_coord;\nneeds_argument;');
    index.dialect.types.add('coord');
    assert.equal(handlers.definition(uri('values.rs2'), { line: 4, character: 20 })[0].range.start.line, 0);
    assert.equal(handlers.definition(uri('values.rs2'), { line: 5, character: 20 })[0].range.start.line, 1);
    assert.deepEqual(handlers.definition(uri('values.rs2'), { line: 6, character: 3 }), []);
});

test('references include declarations on request and ignore comment/string text', () => {
    const { handlers } = fixture();
    assert.equal(handlers.references(uri('defs.rs2'), { line: 0, character: 8 }, true).length, 2);
    assert.equal(handlers.references(uri('defs.rs2'), { line: 0, character: 8 }, false).length, 1);
    const references = handlers.references(uri('quest.varp'), { line: 0, character: 2 }, true);
    assert.equal(references.length, 4); // definition, basevar, assignment, interpolated read
});

test('trigger declarations keep their exact trigger namespace and config target references', () => {
    const { index, handlers } = fixture();
    index.update(uri('trees.loc'), '[tree]\nname=Tree');
    index.update(uri('trees.rs2'), '[oploc1,tree]\nmes("Chop");\n[oploc2,tree]\nmes("Inspect");');
    const symbols = handlers.workspaceSymbols('tree');
    assert.equal(symbols.length, 3);
    assert.equal(handlers.definition(uri('trees.rs2'), { line: 0, character: 9 })[0].range.start.line, 0);
    assert.equal(handlers.references(uri('trees.loc'), { line: 0, character: 2 }, false).length, 2);
});

test('hover gives declaration signature and engine-protected pointer requirements', () => {
    const { handlers } = fixture();
    const primary = handlers.hover(uri('calls.rs2'), { line: 6, character: 2 });
    const secondary = handlers.hover(uri('calls.rs2'), { line: 7, character: 3 });
    assert.match(JSON.stringify(primary), /\[command,p_delay\]\(int \$delay\)/);
    assert.match(JSON.stringify(primary), /Protected access required: active player/);
    assert.match(JSON.stringify(secondary), /p_active_player2/);
});

test('rename edits only exact proc/label/constant names and preserves sigils', () => {
    const { index, handlers } = fixture();
    const rename = handlers.rename(uri('calls.rs2'), { line: 1, character: 1 }, 'award_staff');
    assert.equal(Object.values(rename.changes!).flat().length, 2);
    for (const [file, edits] of Object.entries(rename.changes!)) {
        const lines = index.text(file)!.split('\n');
        for (const edit of edits) {
            const old = lines[edit.range.start.line].slice(edit.range.start.character, edit.range.end.character);
            assert.equal(old, 'award');
        }
    }
    assert.equal(Object.values(handlers.rename(uri('calls.rs2'), { line: 2, character: 2 }, 'done').changes!).flat().length, 2);
    assert.equal(Object.values(handlers.rename(uri('defs.rs2'), { line: 3, character: 17 }, 'quest_complete').changes!).flat().length, 2);
    assert.throws(() => handlers.rename(uri('calls.rs2'), { line: 1, character: 2 }, '~bad'), /without a/);
    assert.throws(() => handlers.rename(uri('calls.rs2'), { line: 3, character: 2 }, 'other'), /Only procs/);
    index.update(uri('collision.rs2'), '[proc,already_exists]');
    assert.throws(() => handlers.rename(uri('calls.rs2'), { line: 1, character: 2 }, 'already_exists'), /already exists/);
});

test('per-file updates and deletions relink callers against current declarations', () => {
    const { index, handlers } = fixture();
    index.update(uri('defs.rs2'), '[proc,replaced](npc $type)');
    assert.equal(handlers.definition(uri('calls.rs2'), { line: 1, character: 2 }).length, 0);
    index.update(uri('calls.rs2'), '[proc,begin]\n~replaced(shared);');
    assert.equal(handlers.definition(uri('calls.rs2'), { line: 1, character: 12 })[0].uri, uri('npcs.npc'));
    index.remove(uri('npcs.npc'));
    assert.deepEqual(handlers.definition(uri('calls.rs2'), { line: 1, character: 12 }), []);
});

test('pack entries are definition fallbacks, not duplicate source declarations', () => {
    const { index, handlers } = fixture();
    index.update(uri('obj.pack'), '1=staff\n2=pack_only');
    index.update(uri('pack_calls.rs2'), '[proc,pack_calls]\ninv_add(inv, staff, 1);\ninv_add(inv, pack_only, 1);');
    assert.deepEqual(
        handlers.definition(uri('pack_calls.rs2'), { line: 1, character: 14 }).map(d => d.uri),
        [uri('items.obj')]
    );
    assert.deepEqual(
        handlers.definition(uri('pack_calls.rs2'), { line: 2, character: 14 }).map(d => d.uri),
        [uri('obj.pack')]
    );
});

test('document/workspace symbols use selection ranges and reject duplicate rename targets', () => {
    const { index, handlers } = fixture();
    const outline = handlers.documentSymbols(uri('defs.rs2'));
    assert.deepEqual(
        outline.map(symbol => symbol.name),
        ['award', 'finished']
    );
    assert.deepEqual(outline[0].selectionRange.start, { line: 0, character: 6 });
    assert(handlers.workspaceSymbols('AWAR').some(symbol => symbol.name === 'award'));
    index.update(uri('duplicate.rs2'), '[proc,award]');
    assert.throws(() => handlers.prepareRename(uri('calls.rs2'), { line: 1, character: 2 }), /Duplicate declarations/);
});

test('UTF-16 positions and CRLF are preserved in interpolation references', () => {
    const { index, handlers } = fixture();
    const text = '[proc,unicode]\r\nmes("\ud83e\uddda <%quest_stage>");';
    index.update(uri('unicode.rs2'), text);
    const start = text.split('\r\n')[1].indexOf('quest_stage');
    assert.equal(handlers.definition(uri('unicode.rs2'), { line: 1, character: start })[0].uri, uri('quest.varp'));
    assert.equal(index.at(uri('unicode.rs2'), { line: 1, character: start })!.range.start.character, start);
    assert.equal(index.text(uri('unicode.rs2')), text);
});

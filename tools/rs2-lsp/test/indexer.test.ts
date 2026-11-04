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

test('sparse packed declarations link in source order and relink after updates', () => {
    const { index, handlers } = fixture();
    const pack = uri('obj.pack');
    const calls = uri('packed.rs2');
    index.update(pack, Array.from({ length: 2048 }, (_, id) => `${id}=packed_${id}\n\n// next entry`).join('\n'));
    index.update(calls, '[proc,packed_calls]\ninv_add(inv, packed_0, 1);\ninv_add(inv, packed_2047, 1);');
    assert.deepEqual(handlers.definition(calls, { line: 1, character: 14 })[0].range.start, { line: 0, character: 2 });
    assert.deepEqual(handlers.definition(calls, { line: 2, character: 14 })[0].range.start, { line: 6141, character: 5 });
    assert.equal(handlers.references(pack, { line: 6141, character: 6 }, true).length, 2);
    index.update(pack, '4=packed_2047\n\n9=packed_0');
    assert.deepEqual(handlers.definition(calls, { line: 2, character: 14 })[0].range.start, { line: 0, character: 2 });
    assert.deepEqual(handlers.definition(calls, { line: 1, character: 14 })[0].range.start, { line: 2, character: 2 });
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

test('all upstream static and regex config keys resolve only their positional types', () => {
    const index = new SymbolIndex();
    for (const kind of ['obj', 'npc', 'loc', 'inv', 'seq', 'hunt', 'param', 'dbtable', 'varp']) index.update(uri(`shared.${kind}`), '[shared]');
    for (const kind of ['model', 'anim', 'category']) index.update(uri(`${kind}.pack`), '0=shared');
    const cases: [string, string, (string | undefined)[]][] = [
        ['npc', 'walkanim', ['seq', 'seq', 'seq', 'seq']],
        ['loc', 'multivar', ['varp']],
        ['loc', 'multiloc', [undefined, 'loc']],
        ['npc', 'multinpc', [undefined, 'npc']],
        ['varbit', 'basevar', ['varp']],
        ['obj', 'certlink', ['obj']],
        ['obj', 'certtemplate', ['obj']],
        ['obj', 'category', ['category']],
        ['npc', 'huntmode', ['hunt']],
        ['dbrow', 'table', ['dbtable']],
        ['hunt', 'check_category', ['category']],
        ['hunt', 'check_inv', ['inv', 'obj']],
        ['hunt', 'check_npc', ['npc']],
        ['hunt', 'check_obj', ['obj']],
        ['hunt', 'check_loc', ['loc']],
        ['hunt', 'check_invparam', ['inv', 'param']],
        ['hunt', 'extracheck_var', ['varp']],
        ['inv', 'stock12', ['obj', undefined, undefined]],
        ['obj', 'count2', ['obj', undefined]],
        ['seq', 'frame31', ['anim']],
        ['mesanim', 'len4', ['seq']],
        ['if', 'layer', ['component']],
        ['if', 'overlayer', ['component']],
        ['npc', 'model3', ['model']],
        ['loc', 'head', ['model']],
        ['obj', 'womanwear2', ['model']],
        ['spotanim', 'manwear1', ['model']],
        ['if', 'womanhead1', ['model']],
        ['idk', 'manhead2', ['model']],
        ['if', 'activemodel', ['model']],
        ['loc', 'runanim', ['seq']],
        ['npc', 'attackanim', ['seq']],
        ['if', 'activeanim', ['seq']],
        ['spotanim', 'anim', ['seq']],
        ['seq', 'replaceheldleft', ['obj']],
        ['seq', 'replaceheldright', ['obj']],
        ['loc', 'stock1', [undefined]],
        ['inv', 'stock', [undefined]],
        ['seq', 'len1', [undefined]],
        ['mesanim', 'len1extra', [undefined]]
    ];
    for (const [extension, key, kinds] of cases) {
        const file = uri(`keys.${extension}`);
        const values = kinds.map(() => 'shared');
        index.update(file, `${extension === 'if' ? '[shared]' : '[unused]'}\n[use]\n${key}=${values.join(',')}`);
        for (let param = 0; param < kinds.length; param++) {
            const occurrence = index.at(file, { line: 2, character: key.length + 1 + param * 7 });
            const definitions = occurrence ? index.definitions(occurrence) : [];
            assert.deepEqual(
                definitions.map(d => d.kind),
                kinds[param] ? [kinds[param]] : [],
                `${extension} ${key} parameter ${param}`
            );
        }
    }
    index.update(uri('hidden.obj'), '[hide]');
    index.update(uri('hidden.seq'), '[hidden]\nreplaceheldleft=hide\nreplaceheldright=hide');
    assert.equal(index.at(uri('hidden.seq'), { line: 1, character: 16 }), undefined);
    assert.equal(index.at(uri('hidden.seq'), { line: 2, character: 17 }), undefined);
});

test('raw_trout references include shop stock, count variants and typed database tuples', () => {
    const index = new SymbolIndex();
    const handlers = new Handlers(index);
    index.update(uri('fish.obj'), '[raw_trout]\nname=Raw trout\n[trout]\ncount1=raw_trout,2');
    index.update(uri('fish.npc'), '[raw_trout]');
    index.update(uri('shops.inv'), '[fish_shop]\nstock1=raw_trout,10,1\nstock2=raw_trout,20,1\n// stock3=raw_trout,1,1');
    index.update(uri('cooking.dbtable'), '[cooking]\ncolumn=uncooked,obj,INDEXED,REQUIRED\ncolumn=tuple,obj,npc,LIST\n[other]\ncolumn=uncooked,npc');
    index.update(uri('cooking.dbrow'), '[cook_trout]\ntable=cooking\ndata=uncooked,raw_trout\ndata=tuple,raw_trout,raw_trout\n[other_trout]\ntable=other\ndata=uncooked,raw_trout');
    index.update(uri('cook.rs2'), '[command,db_find](dbcolumn $column, obj $item)\n[proc,cook]\ndb_find(cooking:uncooked,raw_trout);');
    const references = handlers.references(uri('fish.obj'), { line: 0, character: 2 }, false);
    assert.deepEqual(
        references.map(reference => [reference.uri, reference.range.start.line]),
        [
            [uri('cook.rs2'), 2],
            [uri('cooking.dbrow'), 2],
            [uri('cooking.dbrow'), 3],
            [uri('fish.obj'), 3],
            [uri('shops.inv'), 1],
            [uri('shops.inv'), 2]
        ]
    );
    assert.equal(handlers.references(uri('fish.npc'), { line: 0, character: 2 }, false).length, 2);
    assert.deepEqual(handlers.definition(uri('cooking.dbrow'), { line: 2, character: 5 })[0].range.start, { line: 1, character: 7 });
    assert.deepEqual(handlers.definition(uri('cooking.dbrow'), { line: 6, character: 5 })[0].range.start, { line: 4, character: 7 });
    index.update(uri('cooking.dbtable'), '[cooking]\ncolumn=uncooked,npc\ncolumn=tuple,npc,npc\n[other]\ncolumn=uncooked,npc');
    assert.equal(handlers.references(uri('fish.obj'), { line: 0, character: 2 }, false).length, 4);
});

test('param and enum values follow declared types, defaults and autoint inputs', () => {
    const index = new SymbolIndex();
    const handlers = new Handlers(index);
    index.update(uri('fish.obj'), '[raw_trout]');
    index.update(uri('fish.npc'), '[raw_trout]');
    index.update(uri('food.param'), '[food]\ntype=obj\ndefault=raw_trout\n[text]\ntype=string\ndefault=raw_trout');
    index.update(uri('cook.struct'), '[cook]\nparam=food,raw_trout\nparam=text,raw_trout');
    index.update(uri('fish.enum'), '[normal]\ninputtype=npc\noutputtype=obj\nval=raw_trout,raw_trout\ndefault=raw_trout\n[auto]\ninputtype=autoint\noutputtype=obj\nval=raw_trout\ndefault=raw_trout');
    assert.equal(handlers.references(uri('fish.obj'), { line: 0, character: 2 }, false).length, 6);
    assert.equal(handlers.references(uri('fish.npc'), { line: 0, character: 2 }, false).length, 1);
    assert.equal(handlers.definition(uri('cook.struct'), { line: 1, character: 7 })[0].uri, uri('food.param'));
    assert.deepEqual(handlers.definition(uri('cook.struct'), { line: 2, character: 12 }), []);
    index.update(uri('food.param'), '[food]\ntype=npc\ndefault=raw_trout\n[text]\ntype=string\ndefault=raw_trout');
    assert.equal(handlers.references(uri('fish.obj'), { line: 0, character: 2 }, false).length, 4);
    assert.equal(handlers.references(uri('fish.npc'), { line: 0, character: 2 }, false).length, 3);
});

test('interface script operations match upstream component, object and variable arguments', () => {
    const index = new SymbolIndex();
    const handlers = new Handlers(index);
    index.update(uri('fish.obj'), '[shared]');
    index.update(uri('fish.varp'), '[shared]');
    index.update(uri('panel.if'), '[shared]\n[use]\nscript1op1=inv_count,shared,shared\nscript1op2=inv_contains,shared,shared\nscript2op1=pushvar,shared\nscript2op2=testbit,shared,0\nscript2op3=push_varbit,shared');
    for (const line of [2, 3]) {
        const text = index.lines(uri('panel.if'))![line];
        assert.equal(handlers.definition(uri('panel.if'), { line, character: text.indexOf('shared') })[0].uri, uri('panel.if'));
        assert.equal(handlers.definition(uri('panel.if'), { line, character: text.lastIndexOf('shared') })[0].uri, uri('fish.obj'));
    }
    assert.equal(handlers.references(uri('fish.varp'), { line: 0, character: 2 }, false).length, 3);
});

test('lazy compact references preserve request order and invalidate on signature, config, file update, and removal', () => {
    const index = new SymbolIndex();
    const object = uri('fish.obj');
    const npc = uri('fish.npc');
    const command = uri('commands.rs2');
    const caller = uri('caller.rs2');
    const parameter = uri('food.param');
    const struct = uri('cook.struct');
    index.update(command, '[command,lookup](obj $item)');
    index.update(object, '[fish]');
    index.update(npc, '[fish]');
    index.update(parameter, '[food]\ntype=obj');
    index.update(struct, '[cook]\nparam=food,fish');
    index.update(caller, '[proc,use]\nlookup(fish);');

    type InternalFile = { references?: { positions: Uint32Array; keyIds: Uint32Array }; words?: unknown; lines?: unknown };
    const internals = index as unknown as { files: Map<string, InternalFile>; references: Map<number, { values: Uint32Array }> };
    assert(index.symbols().length > 0);
    assert.equal(internals.references.size, 0, 'symbol requests should not build reference postings');
    assert.equal(internals.files.get(caller)!.references, undefined);
    assert.equal('words' in internals.files.get(caller)!, false);
    assert.equal('lines' in internals.files.get(caller)!, false);

    const objectUse = index.at(caller, { line: 1, character: 8 })!;
    assert.deepEqual(
        index.definitions(objectUse).map(declaration => declaration.uri),
        [object]
    );
    const callerReferences = internals.files.get(caller)!.references!;
    assert(callerReferences.positions instanceof Uint32Array);
    assert(callerReferences.keyIds instanceof Uint32Array);
    assert.equal(index.referencesTo(objectUse, false).length, 2);
    assert([...internals.references.values()].every(postings => postings.values instanceof Uint32Array));

    index.update(command, '[command,lookup](npc $item)');
    index.update(parameter, '[food]\ntype=npc');
    index.symbols();
    assert.equal(internals.references.size, 0, 'signature and config updates should discard stale postings');
    assert([...internals.files.values()].every(file => file.references === undefined));
    const npcUse = index.at(caller, { line: 1, character: 8 })!;
    assert.deepEqual(
        index.definitions(npcUse).map(declaration => declaration.uri),
        [npc]
    );
    assert.deepEqual(
        index.definitions(index.at(struct, { line: 1, character: 12 })!).map(declaration => declaration.uri),
        [npc]
    );
    assert.equal(index.referencesTo(npcUse, false).length, 2);

    index.update(caller, '[proc,use]\nlookup(other);');
    index.symbols();
    assert.equal(index.referencesTo(npcUse, false).length, 1, 'an edited file must not leave its old body reference');
    index.remove(npc);
    index.symbols();
    assert.deepEqual(index.definitions(npcUse), []);
    assert.equal(index.at(struct, { line: 1, character: 12 }), undefined);
    assert.deepEqual(index.referencesTo(npcUse, false), []);
});

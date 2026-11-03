import assert from 'node:assert/strict';

import { packCategoryConfigs } from '#tools/pack/config/CategoryConfig.js';

// Haunted Mine adds categories beyond the old fixed 5,000-byte packet.
{
    const categories = new Map<number, string>();
    for (let id = 349; id >= 0; id--) {
        categories.set(id, `category_${id}_${'x'.repeat(30)}`);
    }
    const dat = packCategoryConfigs(categories);
    assert.ok(dat.length > 5000);
    assert.equal(dat.pos, dat.length);
    dat.pos = 0;
    assert.equal(dat.g2(), categories.size);
    for (let id = 0; id < categories.size; id++) {
        assert.equal(dat.g1(), 1);
        assert.equal(dat.gjstr(), categories.get(id));
        assert.equal(dat.g1(), 0);
    }
    assert.equal(dat.available, 0);
    dat.release();
}

{
    const dat = packCategoryConfigs(new Map());
    assert.equal(dat.length, 2);
    assert.equal(dat.pos, 2);
    dat.pos = 0;
    assert.equal(dat.g2(), 0);
    assert.equal(dat.available, 0);
    dat.release();
}

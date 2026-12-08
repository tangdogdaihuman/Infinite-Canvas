const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');
const vm = require('node:vm');

const window = {};
vm.runInNewContext(fs.readFileSync(path.join(__dirname, '../static/js/canvas-agent-catalog.js'), 'utf8'), {window});
const catalog = window.CanvasAgentCatalog;

test('model search filters both provider and modality before paging', () => {
    const models = Array.from({length:55}, (_, index) => 'example-' + index);
    const providers = [{id:'first', name:'First', image_models:models, chat_models:['example-chat']},
        {id:'other', name:'Other', image_models:['example-other']},
        {id:'disabled', enabled:false, image_models:['example-disabled']}];
    const first = catalog.models(providers, {provider_id:'first', query:'EXAMPLE', kind:'image', limit:100});
    assert.equal(first.total, 55);
    assert.equal(first.items.length, 40);
    assert.equal(first.next_offset, 40);
    const next = catalog.models(providers, {provider_id:'first', kind:'image', offset:first.next_offset});
    assert.equal(next.items[0].model, 'example-40');
    assert.equal(next.items[0].provider_id, 'first');
    assert.equal(next.next_offset, null);
});

test('similarly named asset categories retain their actual library and destination IDs', () => {
    const image = {id:'pic', name:'Forest', kind:'image', url:'/assets/forest.png'};
    const workflow = {id:'graph', name:'Forest', kind:'workflow', url:'/assets/workflow.json'};
    const library = {libraries:[
        {id:'one', name:'First', categories:[{id:'ref', name:'Reference', type:'image', items:[image]}]},
        {id:'two', name:'Second', categories:[{id:'ref', name:'Reference', type:'workflow', items:[workflow]}]}
    ]};
    const media = catalog.assets(library, {query:'forest', kind:'image'});
    assert.equal(media.total, 1);
    assert.equal(media.items[0].library_id, 'one');
    assert.equal(media.items[0].category_id, 'ref');
    const firstCategory = catalog.assets(library, {query:'reference', limit:1});
    assert.equal(firstCategory.categories[0].accepts_media, true);
    assert.equal(firstCategory.next_category_offset, 1);
    const secondCategory = catalog.assets(library, {query:'reference', category_offset:1, limit:1});
    assert.equal(secondCategory.categories[0].library_id, 'two');
    assert.equal(secondCategory.categories[0].accepts_media, false);
    assert.equal(secondCategory.next_category_offset, null);
});

test('workflow search matches either display title or file name and returns a stable next page', () => {
    const workflows = [{name:'studio/one.json', title:'Portrait'}, {name:'other/portrait.json', title:'Other'},
        {name:'else.json', title:'Landscape'}];
    const first = catalog.workflows(workflows, {query:'portrait', limit:1});
    assert.equal(first.total, 2);
    assert.equal(first.items[0].name, 'studio/one.json');
    assert.equal(first.next_offset, 1);
    const second = catalog.workflows(workflows, {query:'portrait', limit:1, offset:first.next_offset});
    assert.equal(second.items[0].name, 'other/portrait.json');
    assert.equal(second.next_offset, null);
});

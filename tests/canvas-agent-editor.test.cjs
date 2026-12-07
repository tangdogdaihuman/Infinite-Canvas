const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');
const vm = require('node:vm');

function editor() {
    const context = vm.createContext({window:{}, URL, location:{origin:'http://studio.test'}});
    vm.runInContext(fs.readFileSync(path.join(__dirname, '../static/js/canvas-agent-bridge.js'), 'utf8'), context);
    const doc = {id:'c1', title:'Test'};
    const nodes = [{id:'n1', type:'image', x:1, y:2, url:'/assets/example.png', internalState:'private'}];
    const adapter = {
        kind:'classic', types:{image:{url:'media', name:'option'}}, canvas:() => doc,
        nodes:() => nodes, selected:() => [], connections:() => [], center:() => ({x:0,y:0}),
        create(type,x,y) {
            const node = {id:'n2',type,x,y};
            nodes.push(node);
            return node;
        },
        values:node => node, update:Object.assign, beforeEdit(){}, refresh(){}, save:async () => true
    };
    context.window.CanvasAgentBridge.install(adapter);
    return {api:context.window.CanvasAgentEditor, adapter, doc, nodes};
}

test('invalid create fields leave the graph untouched and image nodes accept project media', async () => {
    const {api,nodes} = editor();
    for (const fields of [{promptDraftHtml:'unrecognized'}, {x:'16'}, {url:'https://other.test/image.png'}]) {
        await assert.rejects(api.execute('create_node', {type:'image',fields}));
    }
    assert.equal(nodes.length, 1);
    const result = await api.execute('create_node', {type:'image', x:16, fields:{url:'/api/storage-files/generated/a%20b.png'}});
    assert.equal(result.node.x,16);
    assert.equal(result.node.url,'/api/storage-files/generated/a%20b.png');
});

test('node inspection includes outputs and omits internal state and inline media', () => {
    const {api,nodes} = editor();
    nodes[0].outputText = 'finished';
    nodes[0].images = [{url:'data:image/png;base64,inline'}, {url:'/assets/a.png'}];
    const node = api.describe({id:'n1'}).node;
    assert.equal(node.outputText,'finished');
    assert.deepEqual(Array.from(node.media), ['/assets/a.png']);
    assert.equal(Object.hasOwn(node,'internalState'), false);
});

test('a late run completion cannot save the newly opened canvas', async () => {
    const {api,adapter,doc} = editor();
    let saves = 0;
    let finish;
    adapter.run = () => new Promise(resolve => { finish = resolve; });
    adapter.save = async () => { saves++; return true; };
    const running = api.execute('run_node', {id:'n1',canvasId:'c1'});
    doc.id = 'another-canvas';
    finish();
    await assert.rejects(running, /切换/);
    assert.equal(saves,0);
});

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
        isGroup:() => false, values:node => node, update:Object.assign, beforeEdit(){}, refresh(){}, save:async () => true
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

test('malformed mutation arguments never fall through to undo, generation, selection or a partial update',async () => {
    const {api,adapter,nodes}=editor();
    nodes.push({id:'n2',type:'image',x:42,y:0});
    const original=structuredClone(nodes);
    let writes=0;
    adapter.undo=adapter.run=adapter.connect=adapter.beforeEdit=adapter.refresh=adapter.save=() => {writes++; return true;};
    for(const [tool,args] of [
        ['undo',{id:'n1'}],['run_node',{id:'n1',cascade:'true'}],['run_node',{id:'n1',cascade:null}],
        ['arrange_nodes',{node_ids:['n2']}],['create_node',{type:'image',x:null}],['create_node',{type:'image',fields:null}],
        ['connect_nodes',{from:'n1',to:'n2',fromPort:''}],
        ['update_nodes',{updates:[{id:'n1',fields:{x:31}},{id:'n2',fields:{y:51},scope:'selected'}]}]
    ]) await assert.rejects(api.execute(tool,args));
    assert.equal(writes,0);
    assert.deepEqual(nodes,original);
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

test('run errors expose a short diagnostic and an output removed during save cannot report completion', async () => {
    const {api,adapter,nodes} = editor();
    adapter.run = async () => { throw Error('{"detail":"模型不可用","trace":"private diagnostic"}'); };
    await assert.rejects(api.execute('run_node',{id:'n1'}), error => error.message === '模型不可用');
    adapter.run = async () => { throw Error('<html><body>private diagnostic</body></html>'); };
    await assert.rejects(api.execute('run_node',{id:'n1'}), error => !error.message.includes('private diagnostic'));
    nodes.push({id:'output',type:'image'});
    adapter.run = async () => ({run:'pending',output_node_id:'output'});
    assert.equal((await api.execute('run_node',{id:'n1'})).run,'pending');
    adapter.save = async () => { nodes.pop(); return true; };
    await assert.rejects(api.execute('run_node',{id:'n1'}),/生成结果节点已被移除/);
});

test('validates the entire bulk edit before checkpointing, changing nodes or saving', async () => {
    const {api,adapter,nodes,doc} = editor();
    nodes.push({id:'n2',type:'image',x:4,y:5});
    const first = {id:'n1',fields:{x:412}};
    let writes = 0;
    adapter.beforeEdit = adapter.refresh = adapter.save = () => { writes++; return true; };
    for(const updates of [null, [], Array(151).fill(first), [first,first], [first,null],
        [first,{id:'missing',fields:{y:2}}], [first,{id:'n2',fields:{}}],
        [first,{id:'n2',fields:{x:1.4e6}}], [first,{id:'n2',fields:{unknown:true}}]]){
        await assert.rejects(api.execute('update_nodes',{updates}));
        assert.equal(nodes[0].x,1);
    }
    assert.equal(writes,0);
    assert.equal(api.canvasId(),'c1');
    doc.id = '';
    assert.equal(api.canvasId(),'');
});

test('62 coordinates, one undo checkpoint, one repaint and one save', async () => {
    const {api,adapter,nodes} = editor();
    const checkpoints = [];
    let renders = 0, saves = 0;
    adapter.beforeEdit = () => checkpoints.push(structuredClone(nodes));
    adapter.refresh = () => renders++;
    adapter.save = async () => { saves++; return true; };
    adapter.undo = () => nodes.splice(0, nodes.length, ...checkpoints.pop());
    for(let i=2;i<=62;i++) nodes.push({id:'n'+i,type:'image',x:i,y:0});
    const original = structuredClone(nodes);
    const updates = nodes.map((node,i) => ({id:node.id,fields:{x:(i%8)*320,y:Math.floor(i/8)*240}}));
    const result = await api.execute('update_nodes',{updates});
    assert.deepEqual(JSON.parse(JSON.stringify(result)),{
        ok:true,canvasId:'c1',action:'update_nodes',updated:62,node_ids:nodes.map(node => node.id)
    });
    assert.deepEqual(nodes.map(({x,y}) => ({x,y})), updates.map(change => change.fields));
    assert.deepEqual([checkpoints.length,renders,saves],[1,1,1]);
    await api.execute('undo');
    assert.deepEqual(nodes,original);
});

test('remote deletions merged while saving a batch or a single node do not report success', async () => {
    for(const action of ['update_nodes','update_node']){
        const {api,adapter,nodes} = editor();
        adapter.save = async () => { nodes.splice(0,1); return true; };
        const change = {id:'n1',fields:{x:35}};
        await assert.rejects(api.execute(action,action === 'update_nodes' ? {updates:[change]} : change),/已被移除/);
    }
});

function nativeEditor(kind,nodes){
    const calls = {checkpoints:0,renders:0,saves:0,scheduled:0,syncs:0};
    const elements = new Map(nodes.map(n => [n.id,{style:{width:(n.w || 20)+'px',height:(n.h || 20)+'px'}}]));
    const selected = new Set();
    const context = vm.createContext({
        window:{}, URL, location:{origin:'http://studio.test'}, nodes, canvas:{id:'test',connections:[]},
        connections:[], selected, selectedNodeIds:() => [...selected], viewport:{x:-20,y:0,scale:2},
        shell:{clientWidth:800,clientHeight:600}, currentWorldViewRect:() => ({x:10,y:0,w:400,h:300}),
        estimatedNodeRect:n => ({w:n.w || 20,h:n.h || 20}),
        pushUndo:() => calls.checkpoints++, render:() => calls.renders++,
        saveCanvas:async () => { calls.saves++; return true; }, scheduleSave:() => calls.scheduled++,
        isSmartGroupNode:n => n.type === 'smart-group', isSmartImageNode:n => n.type === 'smart-image',
        isSmartRunnableNode:n => ['smart-image','smart-group'].includes(n.type),
        smartSettingsForNode:n => n.runSettings || {}, activeComposerNode:() => null,
        smartGroupMembers:g => nodes.filter(n => g.items?.includes(n.id) && n.type !== 'smart-group'),
        mediaKindForItem:() => 'image', CSS:{escape:s => s},
        nodesEl:{querySelector:selector => elements.get(selector.match(/data-id="([^"]+)"/)?.[1])},
        nodeRect:n => {
            const style = elements.get(n.id).style;
            const w = parseFloat(style.width), h = parseFloat(style.height);
            return {x:n.x,y:n.y,w,h,width:w,height:h,cx:n.x+w/2,cy:n.y+h/2};
        },
        CANVAS_GENERATOR_TYPES:[], syncGeneratorInputs:() => calls.syncs++, refreshGeneratorInputViews:() => {}
    });
    const script = name => fs.readFileSync(path.join(__dirname,'../static/js',name+'.js'),'utf8');
    vm.runInContext(script('canvas-sync'),context);
    if(kind === 'classic'){
        // Use the real membership rules and their native refresh/save contract.
        const membership = script('canvas').match(/function updateGroupMembership\([^]*?\r?\n\}/)[0];
        vm.runInContext(membership,context);
    } else {
        for(const name of ['splitSmartPromptItems','setSmartLoopPromptFieldValues']){
            const def = script('smart-canvas').match(new RegExp('function '+name+'\\([^]*?\\r?\\n\\}'))[0];
            vm.runInContext(def,context);
        }
    }
    const editorSource = script(kind === 'classic' ? 'canvas' : 'smart-canvas');
    const start = kind === 'classic' ? 'connectedClusterIds' : 'connectedSmartClusterIds';
    const end = kind === 'classic' ? 'handoffExistingInputsToGroup' : 'applyViewport';
    vm.runInContext(editorSource.slice(editorSource.indexOf(`function ${start}(`), editorSource.indexOf(`function ${end}(`)),context);
    vm.runInContext(script('canvas-agent-bridge'),context);
    vm.runInContext(script('canvas-agent-'+kind),context);
    return {api:context.window.CanvasAgentEditor, calls, context};
}

for(const kind of ['classic','smart']){
    test(kind+' grouped and ungrouped nodes use final absolute coordinates regardless of input order', async () => {
        const prefix = kind === 'classic' ? '' : 'smart-';
        const nodes = [
            {id:'group',type:prefix+'group',x:0,y:0,w:300,h:240,items:['a','b']},
            {id:'a',type:prefix+'prompt',x:20,y:10},{id:'b',type:prefix+'prompt',x:80,y:70}
        ];
        const {api,calls} = nativeEditor(kind,nodes);
        const result = await api.execute('update_nodes',{updates:[
            {id:'a',fields:{x:125}},{id:'group',fields:{x:100,y:200}}
        ]});
        assert.deepEqual(Array.from(result.node_ids),['a','group']);
        assert.deepEqual(nodes.map(n => [n.x,n.y]),[[100,200],[125,210],[180,270]]);
        assert.deepEqual([calls.checkpoints,calls.renders,calls.saves],[1,1,1]);
        const snapshot = api.describe();
        assert.deepEqual(Array.from(snapshot.nodes[0].member_ids),['a','b']);
        assert.deepEqual(JSON.parse(JSON.stringify(snapshot.nodes[0].bounds)),{width:300,height:240});
        assert.equal(snapshot.viewport.width,400);
    });
}

test('classic native group membership uses resized bounds, one deferred refresh, and preserves the manual path', async () => {
    const nodes = [{id:'group',type:'group',x:0,y:0,w:300,h:240,items:[]},{id:'a',type:'prompt',x:700,y:10}];
    const {api,calls,context} = nativeEditor('classic',nodes);
    await api.execute('update_nodes',{updates:[{id:'a',fields:{x:420}},{id:'group',fields:{w:560}}]});
    assert.deepEqual(nodes[0].items,['a']);
    assert.deepEqual(calls,{checkpoints:1,renders:1,saves:1,scheduled:0,syncs:1});
    nodes[1].x = 900;
    context.updateGroupMembership([nodes[1]]);
    assert.deepEqual(nodes[0].items,[]);
    assert.equal(calls.scheduled,1);
    assert.equal(calls.renders,2);
});

for(const kind of ['classic','smart']){
    test(kind+' whole-canvas arrangement exceeds the explicit-ID limit without changing content or connections', async () => {
        const type = kind === 'classic' ? 'prompt' : 'smart-prompt';
        const nodes = Array.from({length:241}, (_,i) => ({id:'p'+i,type,x:20,y:2*i,text:'Prompt '+i}));
        const links = Array.from({length:198}, (_,i) => ({from:nodes[i].id,to:nodes[i+43].id}));
        const {api,calls,context} = nativeEditor(kind,nodes);
        const actualLinks = kind === 'classic' ? context.connections : context.canvas.connections;
        actualLinks.push(...links);
        const original = structuredClone(nodes);
        await assert.rejects(api.execute('arrange_nodes',{scope:'all',ids:['p0','p1']}));
        await assert.rejects(api.execute('arrange_nodes',{scope:'selected'}));
        await assert.rejects(api.execute('arrange_nodes',{ids:nodes.map(n => n.id)}));
        assert.deepEqual(nodes,original);
        context.selected.add('p3');
        const result = await api.execute('arrange_nodes',{scope:'all'});
        assert.equal(result.updated,241);
        assert.deepEqual(Array.from(context.selected),['p3']);
        assert.equal(nodes.every((node,index) => node.text === original[index].text),true);
        assert.ok(links.every(({from,to}) => nodes.find(n => n.id === from).x < nodes.find(n => n.id === to).x));
        assert.deepEqual(actualLinks,links);
        assert.deepEqual(calls,{checkpoints:1,renders:1,saves:1,scheduled:0,syncs:0});
    });

    test(kind+' native arrangement places a join and its successor in separate columns', async () => {
        const type = kind === 'classic' ? 'prompt' : 'smart-prompt';
        const nodes = ['root','join','branch','leaf','outside'].map((id,i) => ({id,type,x:42,y:i*35,text:id}));
        const links = [['root','join'],['root','branch'],['branch','join'],['join','leaf']].map(([from,to]) => ({from,to}));
        const {api,calls,context} = nativeEditor(kind,nodes);
        (kind === 'classic' ? context.connections : context.canvas.connections).push(...links);
        const ids = ['root','join','branch','leaf'];
        const original = structuredClone(nodes);
        const viewport = {...context.viewport};

        for(const requested of [undefined, ['root','root'], ['root','missing'], ['root',1], [], null]){
            const args = requested === undefined ? {} : {ids:requested};
            await assert.rejects(api.execute('arrange_nodes',args));
            assert.deepEqual(nodes,original);
        }
        context.selected.add('root');
        await assert.rejects(api.execute('arrange_nodes',{}));
        assert.deepEqual(calls,{checkpoints:0,renders:0,saves:0,scheduled:0,syncs:0});

        const result = await api.execute('arrange_nodes',{ids});
        assert.deepEqual(JSON.parse(JSON.stringify(result)),{ok:true,canvasId:'test',action:'arrange_nodes',updated:4,node_ids:ids});
        const {root,branch,join,leaf} = Object.fromEntries(nodes.map(node => [node.id,node]));
        assert.ok(root.x < branch.x && branch.x < join.x && join.x < leaf.x);
        assert.equal(nodes.every((node,index) => node.text === original[index].text),true);
        assert.deepEqual(nodes[4],original[4]);
        assert.deepEqual(kind === 'classic' ? context.connections : context.canvas.connections,links);
        assert.deepEqual(context.viewport,viewport);
        assert.deepEqual(calls,{checkpoints:1,renders:1,saves:1,scheduled:0,syncs:0});
    });

    test(kind+' arrangement uses current selection and moves grouped nodes together', async () => {
        const prefix = kind === 'classic' ? '' : 'smart-';
        const nodes = [
            {id:'group',type:prefix+'group',x:700,y:230,w:300,h:120,items:['member']},
            {id:'member',type:prefix+'prompt',x:740,y:265,text:'keep this'},
            {id:'other',type:prefix+'prompt',x:30,y:42}
        ];
        const {api,calls,context} = nativeEditor(kind,nodes);
        (kind === 'classic' ? context.connections : context.canvas.connections).push({from:'member',to:'other'});
        await assert.rejects(api.execute('arrange_nodes',{ids:['group','member']}));
        context.selected.add('member');
        context.selected.add('group');
        context.selected.add('other');
        const result = await api.execute('arrange_nodes',{});
        assert.deepEqual(Array.from(result.node_ids),['group','other']);
        assert.deepEqual([nodes[1].x - nodes[0].x,nodes[1].y - nodes[0].y],[40,35]);
        assert.deepEqual([nodes[0].x,nodes[0].y],[30,42]);
        assert.ok(nodes[2].x > nodes[0].x);
        assert.equal(nodes[1].text,'keep this');
        assert.deepEqual(Array.from(context.selected),['member','group','other']);
        assert.deepEqual([calls.checkpoints,calls.renders,calls.saves],[1,1,1]);
    });
}

test('classic arrangement completes for a cyclic legacy group', async () => {
    const nodes = [
        {id:'g1',type:'group',x:20,y:20,items:['g2']},
        {id:'g2',type:'group',x:40,y:40,items:['g1']},
        {id:'other',type:'prompt',x:60,y:60}
    ];
    const {context} = nativeEditor('classic',nodes);
    const result = await vm.runInContext("window.CanvasAgentEditor.execute('arrange_nodes',{ids:['g2','other']})",context,{timeout:500});
    assert.deepEqual(Array.from(result.node_ids),['g1','other']);
    assert.deepEqual([nodes[1].x - nodes[0].x,nodes[1].y - nodes[0].y],[20,20]);
});

test('smart native loop count changes its actual input and one media update preserves sibling assets', async () => {
    const originals = [{url:'/assets/one.jpg',width:200},{url:'/assets/two.jpg',width:400}];
    const nodes = [{id:'loop',type:'smart-loop',x:0,y:0,count:1,variablePrompts:['old']},{id:'images',type:'smart-image',x:2,y:2,images:originals}];
    const {api} = nativeEditor('smart',nodes);
    const result = await api.execute('update_node',{id:'loop',fields:{count:55,variablePrompt:'first\nsecond'}});
    assert.equal(result.node.count,55);
    assert.equal(nodes[0].count,55);
    assert.deepEqual(Array.from(nodes[0].variablePrompts),['first','second']);
    assert.equal(nodes[0].runSettings,undefined);
    await api.execute('update_node',{id:'images',fields:{url:'/assets/one.jpg'}});
    assert.equal(nodes[1].images[0],originals[0]);
    await api.execute('update_nodes',{updates:[{id:'images',fields:{url:'/assets/replacement.jpg',count:2}}]});
    assert.equal(nodes[1].images.length,2);
    assert.equal(nodes[1].images[0].url,'/assets/replacement.jpg');
    assert.equal(nodes[1].images[1],originals[1]);
    assert.equal(nodes[1].runSettings.count,2);
});

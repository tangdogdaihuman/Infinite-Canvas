const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');
const vm = require('node:vm');

const source = name => fs.readFileSync(path.join(__dirname,'../static/js',name + '.js'),'utf8');
const plain = value => JSON.parse(JSON.stringify(value));

function editor(kind){
    let seq = 0;
    const history = [];
    const calls = {render:0,save:0,schedule:0};
    const context = vm.createContext({
        window:{innerWidth:800,innerHeight:600}, URL, location:{origin:'http://studio.test'},
        canvas:{id:'c',connections:[]}, nodes:[{id:'old',type:kind === 'classic' ? 'generator' : 'smart-angle',generatedOutputs:['/assets/a.png']}],
        connections:[], selected:new Set(['old']), selectedId:'old', selectedIds:[],
        uid:prefix => prefix + (++seq), tr:key => key, resolveChatProviderId:() => 'p', resolveChatModel:() => 'chat',
        screenToWorld:() => ({x:10,y:20}), defaultPoint:() => ({x:10,y:20}),
        estimatedNodeRect:() => ({w:300,h:200}), nodeRect:() => ({width:300,height:200}),
        selectedNodeIds:() => ['old'], canvasArrangeAtoms(){}, arrangeIdsByConnections(){},
        smartArrangeAtoms(){}, arrangeSmartIdsByConnections(){}, deleteNode(){},
        isSmartGroupNode:n => n.type === 'smart-group', isSmartImageNode:n => n.type === 'smart-image',
        isSmartRunnableNode:() => false, fitSmartLoopNode:n => {n.h=300;}, activeComposerNode:() => null,
        CANVAS_GENERATOR_TYPES:['generator'], CANVAS_MEDIA_OUTPUT_TYPES:['generator'],
        render:() => calls.render++, scheduleSave:() => calls.schedule++,
        saveCanvas:async () => { calls.save++; calls.onSave?.(); return true; },
        pushUndo:() => history.push(plain([context.nodes,links()])), undoStack:history,
        performUndo:() => { const state=history.pop(); context.nodes=state[0]; setLinks(state[1]); },
        addNode:() => {throw Error('Unexpected native insertion during preparation');},
        generatorSources:node => links().filter(link => link.to === node.id).map(link => ({id:link.from})),
        imageApiProviders:() => [], allImageModels:() => [], defaultApiImageResolution:() => '1k',
        outputUrlValue:item => typeof item === 'string' ? item : item.url,
        syncGeneratorInputs(){}, syncLatestGeneratedOutputToConnection(){},
    });
    const links = () => kind === 'classic' ? context.connections : context.canvas.connections;
    const setLinks = list => { if(kind === 'classic') context.connections=list; else context.canvas.connections=list; };
    const native = source(kind === 'classic' ? 'canvas' : 'smart-canvas');
    const defs = kind === 'classic'
        ? ['createNodeByType','addPromptNode','addOutputNode','addGeneratorNode','addLoopNode','canConnect','wouldCreateGeneratorCycle','canvasOutgoingIds',
            'syncLatestGeneratedOutputToConnection','latestGeneratedOutputItem','appendOutputImagesWithoutDuplicates','outputHasUrl','appendOutputImages','orderedSources']
        : ['insertSmartNode','createPromptNode','createLoopNode','addConnection','connectInputNode','smartLoopInputImages'];
    for(const name of defs){
        const definition = native.match(new RegExp('^function '+name+'\\([^]*?\\r?\\n\\}', 'm'))[0];
        vm.runInContext(definition,context);
    }
    vm.runInContext(source('canvas-agent-bridge'),context);
    vm.runInContext(source('canvas-agent-'+kind),context);
    return {api:context.window.CanvasAgentEditor,context,links,history,calls};
}

for(const kind of ['classic','smart']){
    const smart = kind === 'smart';
    const prompt = smart ? 'smart-prompt' : 'prompt';
    const target = smart ? 'smart-loop' : 'output';
    test(kind+' standalone creation saves the final node fields in one repaint', async () => {
        const {api,calls,history} = editor(kind);
        const result = await api.execute('create_node',{type:prompt,fields:{text:'ready'}});
        assert.equal(result.node.text,'ready');
        assert.deepEqual([history.length,calls.render,calls.save,calls.schedule],[1,1,1,0]);
    });
    test(kind+' bulk creation uses native defaults, reports real IDs and commits only once', async () => {
        const {api,context,links,calls,history} = editor(kind);
        const original = plain(context.nodes);
        const result = await api.execute('build_graph',{
            nodes:[{ref:'p',type:prompt,fields:{text:'first'}},{ref:'t',type:target}],
            connections:[{from:'old',to:'t'},{from:'old',to:'t'},...(smart ? [{from:'p',to:'t'}] : [])]
        });
        assert.deepEqual(plain(result.nodes.map(n => n.ref)),['p','t']);
        assert.deepEqual(plain(result.node_ids),plain(context.nodes.slice(1).map(n => n.id)));
        const [p,t] = context.nodes.slice(1);
        assert.equal(p.text,'first');
        assert.ok(t.x >= p.x+300);
        if(smart){
            assert.deepEqual(plain(t.inputNodeIds),['old',p.id]);
            assert.ok(t.showPrompt && t.imageInput);
            assert.equal(t.count,1);
        } else assert.equal(t.images[0].url,'/assets/a.png');
        assert.equal(result.created,2);
        assert.equal(result.connected,smart ? 2 : 1);
        const again = await api.execute('build_graph',{connections:[{from:'old',to:t.id}]});
        assert.equal(again.connected,0);
        assert.deepEqual([history.length,calls.render,calls.save,calls.schedule],[1,1,1,0]);
        assert.equal(context.selectedId,'old');
        await api.execute('undo');
        assert.deepEqual(plain(context.nodes),original);
        assert.equal(links().length,0);
    });
    test(kind+' invalid final edge or field leaves original node, links and undo history untouched', async () => {
        const {api,context,links,calls,history} = editor(kind);
        const receiver = {id:'sink',type:target,imageInput:false,showPrompt:false,images:[]};
        context.nodes.push(receiver);
        if(smart) context.nodes.push({id:'bad',type:'smart-tripo'});
        const original = plain(context.nodes);
        const p = {ref:'p',type:prompt};
        const valid = {from:'old',to:'sink'};
        const bad = smart ? {from:'bad',to:'sink'} : {from:'p',to:'sink'};
        for(const args of [{nodes:[p],connections:[valid,bad]}, {nodes:[p,{...p,ref:'q',fields:{unknown:true}}]},
            {nodes:[p,{...p,ref:'q',text:'misplaced text'}]}, {nodes:[p],connections:[{...valid,fromPort:'wrong'}]},
            {nodes:[{...p,ref:'old'}]},{nodes:[p,p]},{connections:[valid,{from:'old',to:'gone'}]}, {}, {nodes:Array(101).fill(p)}]){
            await assert.rejects(api.execute('build_graph',args));
            assert.deepEqual(plain(context.nodes),original);
            assert.equal(context.nodes[1],receiver);
            assert.equal(links().length,0);
        }
        assert.deepEqual([history.length,calls.render,calls.save,calls.schedule],[0,0,0,0]);
    });
    test(kind+' building beside legacy duplicate IDs preserves both nodes and refuses ambiguous targets', async () => {
        const {api,context,history}=editor(kind);
        context.nodes.push({id:'old',type:prompt,text:'different existing content',x:7,y:19});
        const before=plain(context.nodes);
        for(const [tool,args] of [
            ['update_nodes',{updates:[{id:'old',fields:{x:121}}]}],
            ['build_graph',{nodes:[{ref:'end',type:target}],connections:[{from:'old',to:'end'}]}],
            ['delete_node',{id:'old'}],['arrange_nodes',{scope:'all'}]
        ]) await assert.rejects(api.execute(tool,args),/相同 ID|重复的节点 ID/);
        assert.equal(history.length,0);
        await api.execute('build_graph',{nodes:[{ref:'unrelated',type:prompt}]});
        assert.deepEqual(plain(context.nodes.slice(0,2)),before);
    });
    test(kind+' remote link removal while saving cannot produce a successful build receipt', async () => {
        const {api,links,calls} = editor(kind);
        calls.onSave=() => links().pop();
        await assert.rejects(api.execute('build_graph',{nodes:[{ref:'end',type:target}],
            connections:[{from:'old',to:'end'}]}),/保存时节点或连线已变更/);
    });
}

test('smart cyclic loop image inputs still resolve a reachable image', () => {
    const {context} = editor('smart');
    const a = {id:'a',type:'smart-loop',imageInput:true};
    const b = {id:'b',type:'smart-loop',imageInput:true};
    const image = {id:'img',images:[{url:'/assets/one.png',name:'one'}]};
    context.inputNodesFor = node => node === a ? [b] : [a,image];
    context.imagesForNode = node => node.images;
    assert.equal(context.smartLoopInputImages(a,{}).at(0).url,'/assets/one.png');
});

test('classic detects a cycle completed by a later output link before native save could prune earlier connections',async () => {
    const {api,context,links,calls,history} = editor('classic');
    context.nodes.push({id:'gen2',type:'generator'});
    links().push({id:'keep',from:'old',to:'gen2'});
    await assert.rejects(api.execute('build_graph',{nodes:[{ref:'out',type:'output'}],
        connections:[{from:'gen2',to:'out'},{from:'out',to:'old'}]}),/循环/);
    assert.deepEqual(plain(links()),[{id:'keep',from:'old',to:'gen2'}]);
    assert.deepEqual([context.nodes.length,history.length,calls.save],[2,0,0]);
});

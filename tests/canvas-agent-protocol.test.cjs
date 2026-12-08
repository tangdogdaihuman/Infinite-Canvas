const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');
const vm = require('node:vm');

const window = {};
const source = fs.readFileSync(path.join(__dirname, '../static/js/canvas-agent-protocol.js'), 'utf8');
vm.runInNewContext(source, {window});
const protocol = window.CanvasAgentProtocol;
const instruction = {role:'user', content:'Rearrange the canvas'};

function exchange(round, count, result = '{}') {
    const toolCalls = Array.from({length:count}, (_, index) => ({
        id:`call-${round}-${index}`, type:'function', function:{name:'update_node', arguments:'{}'}
    }));
    return [
        {role:'assistant', content:'', tool_calls:toolCalls, reasoning_content:`opaque-${round}`},
        ...toolCalls.map(call => ({role:'tool', tool_call_id:call.id, content:result}))
    ];
}

test('a long tool run drops whole earlier exchanges and keeps matching results with the latest calls', () => {
    const rounds = Array.from({length:5}, (_, index) => exchange(index, 50));
    const progress = {recent:['changed 250 nodes']};
    const request = protocol.request({}, instruction, [], rounds, progress, 2);
    assert.equal(request.messages.length, 103);
    assert.equal(request.messages[0], instruction);
    assert.equal(request.messages[1].reasoning_content, 'opaque-3');
    assert.equal(request.messages[52].reasoning_content, 'opaque-4');
    const messages = request.messages.slice(1);
    for (let index = 0; index < messages.length;) {
        const assistant = messages[index++];
        for (const call of assistant.tool_calls) {
            assert.equal(messages[index].role, 'tool');
            assert.equal(messages[index++].tool_call_id, call.id);
        }
    }
    assert.equal(request.context.execution.earlier_tool_results, progress);
});

test('large completed rounds preserve the last exchange under the payload budget', () => {
    const data = JSON.stringify({preview:'图'.repeat(8000)});
    const rounds = Array.from({length:6}, (_, index) => exchange(index, 12, data));
    const request = protocol.request({nodeCount:133}, instruction, [], rounds, {recent:['changed nodes']}, 0);
    assert.ok(JSON.stringify(request).length < 440000);
    assert.equal(request.messages.at(-13).reasoning_content, 'opaque-5');
    assert.equal(request.context.execution.steps_remaining, 0);
});

test('oversized tool output remains valid JSON and is bounded for a large tool batch', () => {
    const result = {names:'"示例'.repeat(10000)};
    const encoded = protocol.toolContent(result, 100);
    assert.ok(encoded.length <= 1200);
    assert.equal(JSON.parse(encoded).truncated, true);
    assert.equal(protocol.toolContent({updated:62}, 1), '{"updated":62}');
});

test('oversized assistant turns are rejected before a tool batch could run without its result feedback', () => {
    const group = exchange(1, 2);
    group[0].reasoning_content = 'x'.repeat(435000);
    const context = {graph:'g'.repeat(12000)};
    assert.throws(() => protocol.resultBudget(context, instruction, group[0], {recent:[]}), /尚未执行/);
    assert.throws(() => protocol.request(context, instruction, [], [group], {recent:[]}, 1), /最近的工具结果/);
});

test('shortened graph pages advance by rows actually delivered, including the original last page', () => {
    const all = Array.from({length:78}, (_,i) => ({id:'real-'+i,type:'prompt',text:'description'.repeat(70)}));
    const seen = [];
    let offset = 0;
    do {
        const result = {id:'canvas',kind:'classic',totalNodes:78,matchedNodes:78,offset,
            nodes:all.slice(offset,offset+35),next_offset:offset+35 < all.length ? offset+35 : null};
        const encoded = protocol.toolContent(result,1,1400,'inspect_canvas');
        assert.ok(encoded.length <= 1400);
        const page = JSON.parse(encoded);
        assert.ok(page.nodes.length);
        seen.push(...page.nodes.map(n => n.id));
        assert.equal(page.next_offset,seen.length < all.length ? seen.length : null);
        offset = page.next_offset;
    } while (offset !== null);
    assert.deepEqual(seen,all.map(n => n.id));
});

test('both asset cursors advance independently and never drop undelivered categories on their last page', () => {
    const items = Array.from({length:11},(_,i) => ({id:'item'+i,name:'large'.repeat(40),library_id:'l',category_id:'c'+i}));
    const cats = Array.from({length:9},(_,i) => ({category_id:'c'+i,library_id:'l',category:'category'.repeat(25)}));
    let offset=2, cat=4;
    const seenItems=[], seenCats=[];
    while (offset < items.length || cat < cats.length) {
        const data={items:items.slice(offset),categories:cats.slice(cat),offset,category_offset:cat,total:items.length,category_total:cats.length,
            next_offset:null,next_category_offset:null};
        const p=JSON.parse(protocol.toolContent(data,1,620,'list_assets'));
        if(offset < items.length) assert.ok(p.items.length > 0);
        if(cat < cats.length) assert.ok(p.categories.length > 0);
        seenItems.push(...p.items.map(i => i.id));
        seenCats.push(...p.categories.map(c => c.category_id));
        offset=p.next_offset ?? items.length;
        cat=p.next_category_offset ?? cats.length;
    }
    assert.deepEqual(seenItems,items.slice(2).map(i => i.id));
    assert.deepEqual(seenCats,cats.slice(4).map(c => c.category_id));
});

test('text pagination keeps full Unicode and real offsets even for heavily escaped output', () => {
    const plain = ('😀"\\\n').repeat(350);
    let offset = 0, received = '';
    do {
        const data={id:'canvas',kind:'smart',node_id:'real-node',field:'text',text_offset:offset,text:plain.slice(offset),
            total_length:plain.length,next_text_offset:null};
        const encoded=protocol.toolContent(data,1,360,'inspect_canvas');
        assert.ok(encoded.length <= 360);
        const page=JSON.parse(encoded);
        assert.ok(page.text.length);
        assert.ok(!/[\uD800-\uDBFF]$/.test(page.text));
        assert.equal(page.node_id,'real-node');
        received+=page.text;
        offset=page.next_text_offset;
        assert.equal(offset,received.length < plain.length ? received.length : null);
    } while(offset !== null);
    assert.equal(received,plain);
});

test('oversized changes preserve real IDs, including build references or the original node order', () => {
    const node={id:'exact-id',type:'prompt',text:'large'.repeat(9000)};
    const create=JSON.parse(protocol.toolContent({ok:true,action:'create_node',node},100,350,'create_node'));
    assert.equal(create.node.id,node.id);
    assert.equal(create.ok,true);
    const nodes=Array.from({length:9},(_,i) => ({id:'exact-'+i,ref:'my-local-name-'.repeat(4)+i}));
    const build=JSON.parse(protocol.toolContent({ok:true,action:'build_graph',created:9,connected:8,nodes,
        node_ids:nodes.map(n=>n.id)},1,350,'build_graph'));
    assert.deepEqual(build.node_ids,nodes.map(n=>n.id));
    assert.equal(build.created,9);
});

test('a delegated summary retains its findings and tool counts under a constrained parent budget', () => {
    const all = {ok:true,mode:'edit',tool_calls:4,failed_tools:1,result:'Moved node-23. '+'details '.repeat(250)};
    const encoded = protocol.toolContent(all,30,600,'delegate_task');
    const data = JSON.parse(encoded);
    assert.ok(encoded.length <= 600);
    assert.ok(data.result.startsWith('Moved node-23.'));
    assert.equal(data.truncated,true);
    assert.equal(data.failed_tools,1);
});

test('constrained run receipt identifies the pending output even when source details cannot fit',() => {
    for(const id of ['source','source'.repeat(100)]){
        const result={ok:true,action:'run_node',run:'needs_query',output_node_id:'actual-output',
            node:{id,type:'prompt',text:'long'.repeat(6000)}};
        const encoded=protocol.toolContent(result,10,200,'run_node');
        assert.ok(encoded.length <= 200);
        const receipt=JSON.parse(encoded);
        assert.equal(receipt.run,'needs_query');
        assert.equal(receipt.output_node_id,'actual-output');
    }
});

function toolRound(id, name, args, data, opaque='') {
    return [{role:'assistant', content:'', reasoning_content:opaque,
        tool_calls:[{id,type:'function',function:{name,arguments:JSON.stringify(args)}}]},
    {role:'tool',tool_call_id:id,content:JSON.stringify(data)}];
}

test('timeout recovery preserves the complete latest exchange, selection, prior decisions and successful actions', () => {
    const prior = [[{role:'user',content:'Keep group A together'}, {role:'assistant',content:'Agreed'}]];
    const canvas = {id:'current',kind:'smart',selected:['picked'],node_types:['smart-prompt'],types:{'smart-prompt':{text:'text'}},
        viewport:{scale:2},totalNodes:241,conversation_summary:'Workspace decision'};
    const create = toolRound('creation','build_graph',{}, {ok:true,created:1,nodes:[{ref:'temp',id:'real-new'}],node_ids:['real-new']},'old-private');
    const read = toolRound('read','inspect_canvas',{id:'picked'}, {node:{id:'picked',text:'valid reply'}},'  exact current opaque\n');
    const progress = {completed_actions:[{tool:'create_node',node_ids:['delegated-real-id']}]};
    const recovered = protocol.recoveryRequest(canvas,instruction,prior,[create,read],progress,2);
    assert.equal(recovered.messages[0],instruction);
    assert.equal(recovered.messages[1],read[0]);
    assert.equal(recovered.messages[2],read[1]);
    assert.deepEqual(recovered.context.selected,canvas.selected);
    assert.deepEqual(recovered.context.types,canvas.types);
    assert.equal(recovered.context.execution.steps_remaining,2);
    const summary = JSON.stringify(recovered.context);
    for (const value of ['real-new','delegated-real-id','Keep group A together','Workspace decision']) assert.ok(summary.includes(value));
    assert.equal(summary.includes('old-private'),false);
    assert.equal(summary.includes('current opaque'),false);
});

test('recovery coalesces repeated query pages while retaining distinct page IDs and later real results', () => {
    const old = Array.from({length:12},(_,i) => toolRound('read'+i,'inspect_canvas',{offset:0},{
        totalNodes:241,matchedNodes:241,offset:0,next_offset:1,nodes:[{id:'first-'+i,type:'prompt',text:'background'.repeat(900)}]
    },'opaque-old-'+i));
    const next = toolRound('page2','inspect_canvas',{offset:1},{offset:1,next_offset:2,nodes:[{id:'second-node',type:'prompt'}]});
    const last = toolRound('run','update_node',{id:'changed'},{ok:true,node:{id:'changed'}},'latest-opaque');
    const result = protocol.recoveryRequest({id:'canvas'},instruction,[],[...old,next,last],{},1);
    const state = JSON.stringify(result);
    assert.ok(!state.includes('"first-0"'));
    assert.ok(state.includes('first-11') && state.includes('second-node') && state.includes('changed'));
    assert.ok(state.length < JSON.stringify(old).length / 5);
    assert.equal(result.messages.at(-1).tool_call_id,'run');
});

test('large latest replies are compacted with matching IDs and unchanged DeepSeek assistant state', () => {
    const nodePage = toolRound('wide','inspect_canvas',{},{
        offset:0,next_offset:30,nodes:Array.from({length:30},(_,i)=>({id:'node-'+i,type:'prompt',text:'long'.repeat(1000)}))
    },'exact-opaque');
    const before = JSON.stringify(nodePage);
    const retry = protocol.recoveryRequest({},instruction,[],[nodePage],{},0);
    const [, assistant, tool] = retry.messages;
    assert.equal(assistant,nodePage[0]);
    assert.equal(tool.tool_call_id,assistant.tool_calls[0].id);
    assert.equal(assistant.reasoning_content,'exact-opaque');
    assert.ok(tool.content.includes('node-29'));
    assert.equal(JSON.stringify(nodePage),before);
    assert.ok(JSON.stringify(retry).length < 20000);
});

test('oversized opaque state drops its entire exchange with an ID-bearing receipt and no orphaned tool messages', () => {
    const tooBig = toolRound('big','run_node',{id:'target'},{ok:true,run:'pending',task_ids:['real-task-id'],output_node_id:'output-node'},'z'.repeat(501000));
    const retry = protocol.recoveryRequest({id:'c'},instruction,[],[tooBig],
        {completed_actions:['✓ child edit exact-id']},1);
    assert.deepEqual(Array.from(retry.messages),[instruction]);
    const snapshot=JSON.stringify(retry.context);
    for(const value of ['target','pending','real-task-id','output-node','exact-id']) assert.ok(snapshot.includes(value));
    assert.equal(snapshot.includes('zzzzzz'),false);
    assert.ok(snapshot.length < 4000);
});

test('failed delegate preserves the failure and completed child edits when its output is too large', () => {
    const receipt={error:'upstream error ' + 'x'.repeat(16000),completed_actions:[{tool:'update_node',node_ids:['child-17']}]};
    const limited=JSON.parse(protocol.toolContent(receipt,1,700,'delegate_task'));
    assert.ok(limited.error.includes('upstream error'));
    assert.equal(limited.completed_actions[0].node_ids[0],'child-17');
    assert.ok(JSON.stringify(limited).length <= 700);
});

test('long tool failures remain errors after truncation and do not displace a successful lookup on recovery',() => {
    const detail='missing asset '+ 'very long diagnostic '.repeat(800);
    for(const name of ['save_asset','inspect_canvas','update_node']){
        const encoded=protocol.toolContent({error:detail},1,230,name);
        assert.ok(encoded.length <= 230);
        assert.match(JSON.parse(encoded).error,/missing asset/);
        assert.equal(JSON.parse(encoded).ok,false);
    }
    const lookup=toolRound('ok','inspect_canvas',{id:'node-a'},{node:{id:'node-a'}});
    const failed=toolRound('bad','inspect_canvas',{id:'node-a'},JSON.parse(protocol.toolContent({error:detail},1,230,'inspect_canvas')));
    const retry=protocol.recoveryRequest({},instruction,[],[lookup,failed],{},0);
    assert.equal(JSON.parse(retry.messages.at(-1).content).ok,false);
    assert.equal(retry.context.execution.recovery.observations[0].result.node.id,'node-a');
});

test('recovery keeps a failed lookup alongside the last successful page and offers a valid text continuation', () => {
    const args={id:'node',field:'text',text_offset:100};
    const text='a'.repeat(599)+'🧭'+'high-volume output '.repeat(2000);
    const success=toolRound('success','inspect_canvas',args,{node_id:'node',field:'text',text_offset:100,text,next_text_offset:null});
    const fail=toolRound('failure','inspect_canvas',args,{error:'Lookup failed'});
    const result=protocol.recoveryRequest({},instruction,[],[success,fail],{},1);
    const observation=result.context.execution.recovery.observations[0];
    assert.equal(observation.result.text,text.slice(0,599));
    assert.equal(observation.result.next_text_offset,699);
    assert.equal(result.messages.at(-1).tool_call_id,'failure');
});

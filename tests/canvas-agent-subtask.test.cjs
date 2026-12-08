const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');
const vm = require('node:vm');

const window = {};
for(const file of ['canvas-agent-protocol','canvas-agent-subtask']){
    vm.runInNewContext(fs.readFileSync(path.join(__dirname,'../static/js',file+'.js'),'utf8'),{window});
}
const call = (id,name,args={}) => ({id,type:'function',function:{name,arguments:JSON.stringify(args)}});
const use = (...calls) => ({role:'assistant',content:'',tool_calls:calls,reasoning_content:'opaque'});
const finish = content => ({role:'assistant',content});
function fixture(sequence,override={}){
    const asked=[], invoked=[], activity=[];
    const input = {
        mode:'explore',task:'核查连线',instruction:{role:'user',content:'检查所选节点'},
        overview:options => ({id:'c',...options}), latest(){},
        ask:async request => {
            asked.push(request);
            const next = sequence.shift();
            if(next instanceof Error) throw next;
            return {message:next};
        },
        execute:async (name,args) => {invoked.push({name,args}); return {ok:true,id:'real-1'};},
        notify:(name,result,state) => activity.push({name,result,state}),...override
    };
    return {run:() => window.CanvasAgentSubtask.run(input),asked,invoked,activity};
}

test('read-only delegation has isolated context, enforces its tools and returns paired results',async () => {
    const f=fixture([use(call('a','inspect_canvas',{id:'a'}),call('b','save_asset'),call('c','delegate_task')),finish('已查阅')]);
    const result=await f.run();
    assert.equal(result.result,'已查阅');
    assert.equal(result.tool_calls,3);
    assert.equal(result.failed_tools,2);
    assert.deepEqual(f.invoked.map(i => i.name),['inspect_canvas']);
    assert.equal(f.asked[0].messages.length,1);
    assert.match(f.asked[0].messages[0].content,/检查所选节点/);
    assert.match(f.asked[0].messages[0].content,/核查连线/);
    assert.equal(f.asked[0].context.includeTypes,true);
    assert.equal(f.asked[1].context.includeTypes,false);
    const replay=f.asked[1].messages.slice(1);
    assert.equal(replay[0].reasoning_content,'opaque');
    assert.deepEqual(Array.from(replay.slice(1),item => item.tool_call_id),['a','b','c']);
    assert.match(replay[2].content,/仅允许/);
    assert.match(replay[3].content,/直接使用/);
    assert.deepEqual(f.activity.map(i => i.state),['pending','done','pending','failed','pending','failed']);
});

test('edit delegation preserves successful receipts when a later dispatch fails or aborts',async () => {
    let lane=0, cancelled=false;
    const stopped = () => {throw Object.assign(Error('stop'),{name:'AbortError'});};
    const f=fixture([use(call('a','build_graph'),call('b','update_nodes'),call('c','run_node'),call('d','undo'))],{
        mode:'edit', latest:() => {if(cancelled) stopped();},
        execute:async () => {
            if(++lane === 1) return {ok:true,node_ids:['one']};
            if(lane === 2) return {ok:false,error:'invalid node'};
            cancelled=true; stopped();
        }
    });
    await assert.rejects(f.run(),{name:'AbortError'});
    assert.deepEqual(f.activity.map(i => i.state),['pending','done','pending','failed','pending','stopped']);
    assert.deepEqual(Array.from(f.activity[1].result.node_ids),['one']);
    assert.ok(!f.activity.some(i => i.name === 'undo'));
});

test('terminal step forbids tool execution even if the provider still sends calls',async () => {
    const turns=Array.from({length:6},(_,i) => use(call('a'+i,'list_assets')));
    const f=fixture(turns);
    await assert.rejects(f.run(),/预算/);
    assert.equal(f.asked.length,6);
    assert.equal(f.asked[5].finish_only,true);
    assert.equal(f.invoked.length,5);
});

test('24 allowed calls leave a summary round, and an oversized batch never starts',async () => {
    const calls = Array.from({length:24},(_,i) => call('id'+i,'list_connections'));
    const f=fixture([use(...calls),finish('完成')]);
    await f.run();
    assert.deepEqual(f.asked.map(r => r.finish_only),[false,true]);
    const overflow=fixture([use(...calls,call('extra','inspect_canvas'))]);
    await assert.rejects(overflow.run(),/本批工具尚未执行/);
    assert.equal(overflow.invoked.length,0);
    for(const override of [{mode:'all'},{task:' '},{instruction:''}]){
        const invalid=fixture([] ,override);
        await assert.rejects(invalid.run());
        assert.equal(invalid.asked.length,0);
    }
});

const timeout = () => Object.assign(Error('模型响应超时'),{status:504});

test('recovery reuses a completed creation with re-ordered arguments only on the recovered response',async () => {
    const first={type:'prompt',fields:{text:'hello',x:1}};
    const reordered={fields:{x:1,text:'hello'},type:'prompt'};
    let created=0;
    const f=fixture([use(call('old','create_node',first)),timeout(),use(call('retry-id','create_node',reordered)),
        use(call('intentional','create_node',first)),finish('two nodes')],{
        mode:'edit', execute:async () => ({ok:true,node:{id:'id-'+(++created)},action:'create_node'})
    });
    await f.run();
    assert.equal(created,2);
    assert.deepEqual(f.activity.map(i => i.state),['pending','done','pending','done']);
    const replay = f.asked[3].messages.at(-1);
    assert.equal(replay.tool_call_id,'retry-id');
    assert.deepEqual(JSON.parse(replay.content),{ok:true,already_applied:true,node:{id:'id-1'},action:'create_node'});
});

test('persistent timeout carries only completed mutating tool facts and actual IDs',async () => {
    const f=fixture([use(call('inspect','inspect_canvas'),call('update','update_nodes',{updates:[]}),
        call('run','run_node',{id:'input-id'}),call('connect','connect_nodes',{from:'a',to:'b'})),timeout(),timeout()],{
        mode:'edit',
        execute:async name => ({
            inspect_canvas:{node:{id:'read-id',text:'private-prompt'}},
            update_nodes:{ok:true,node_ids:['real-1','real-2'],updated:2,privateSetting:'private-key'},
            run_node:{ok:true,node:{id:'real-input',text:'private-prompt'},output_node_id:'output-1',run:'pending'},
            connect_nodes:{ok:true}
        })[name]
    });
    await assert.rejects(f.run(),error => {
        assert.equal(error.status,504);
        assert.deepEqual(JSON.parse(JSON.stringify(error.completedActions)),[
            {tool:'update_nodes',node_ids:['real-1','real-2'],updated:2},
            {tool:'run_node',node_ids:['real-input'],output_node_id:'output-1',run:'pending'},
            {tool:'connect_nodes',from:'a',to:'b'}
        ]);
        return true;
    });
    assert.equal(f.asked.length,3);
});

test('retry budget spans the entire delegation; cancellation and non-timeout errors take precedence',async () => {
    const f=fixture([timeout(),use(call('read','inspect_canvas')),timeout()]);
    await assert.rejects(f.run(),error => error.status === 504 && error.completedActions.length === 0);
    assert.equal(f.asked.length,3);
    const unauthorized=fixture([Object.assign(Error('wrong key'),{status:401})]);
    await assert.rejects(unauthorized.run(),error => error.status === 401 && !Object.hasOwn(error,'completedActions'));
    assert.equal(unauthorized.asked.length,1);
    let requests=0,stopped=false;
    const cancel=fixture([],{
        ask:async () => {requests++; stopped=true; throw timeout();},
        latest:() => {if(stopped) throw Object.assign(Error('stopped'),{name:'AbortError'});}
    });
    await assert.rejects(cancel.run(),{name:'AbortError'});
    assert.equal(requests,1);
});

test('a 502 following an edit reports the successful ID without replaying the request or leaking the prompt',async () => {
    const f=fixture([use(call('a','create_node',{type:'prompt',fields:{text:'private text'}})),
        Object.assign(Error('upstream failure'),{status:502})],{
        mode:'edit',execute:async() => ({ok:true,node:{id:'created-before-502',text:'private text'}})
    });
    await assert.rejects(f.run(),error => {
        assert.equal(error.status,502);
        assert.deepEqual(JSON.parse(JSON.stringify(error.completedActions)),[{tool:'create_node',node_ids:['created-before-502']}]);
        return true;
    });
    assert.equal(f.asked.length,2);
});

test('retry guard only covers side effects that may create another result or start external work',() => {
    const {recoveryKey} = window.CanvasAgentSubtask;
    assert.equal(recoveryKey('update_nodes',{updates:[]}), '');
    assert.equal(recoveryKey('use_node_control',{id:'a',value:false}), '');
    assert.ok(recoveryKey('use_node_control',{id:'a',control:'control-1'}));
    assert.equal(recoveryKey('run_node',{id:'a'}),recoveryKey('run_node',{id:'a',cascade:false}));
    assert.equal(recoveryKey('run_node',{id:'a',cascade:'false'}),'');
    assert.equal(recoveryKey('run_node',{id:'a',includeUpstream:true}),'');
    assert.notEqual(recoveryKey('run_node',{id:'a'}),recoveryKey('run_node',{id:'b'}));
});

test('identical earlier creates do not make a fresh recovery call silently return the wrong node',() => {
    const {rememberApplied,reusedResult}=window.CanvasAgentSubtask;
    const seen=new Map();
    rememberApplied(seen,'same','first',{ok:true,node:{id:'n1'}});
    const beforeSecond=new Map(seen);
    rememberApplied(seen,'same','second',{ok:true,node:{id:'n2'}});
    assert.equal(reusedResult(seen,'same','first').node.id,'n1');
    assert.equal(reusedResult(beforeSecond,'same','another').node.id,'n1');
    const ambiguous=reusedResult(seen,'same','another');
    assert.equal(ambiguous.node,undefined);
    assert.deepEqual(Array.from(ambiguous.candidate_ids),['n1','n2']);
    rememberApplied(seen,'same','first',{ok:true,node:{id:'n3'}});
    const reusedId=reusedResult(seen,'same','first');
    assert.equal(reusedId.node,undefined);
    assert.deepEqual(Array.from(reusedId.candidate_ids),['n1','n3']);
});

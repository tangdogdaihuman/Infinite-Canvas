const test = require('node:test');
const assert = require('node:assert/strict');
const {readFileSync} = require('node:fs');
const {join} = require('node:path');
const {runInNewContext} = require('node:vm');

const script = file => readFileSync(join(__dirname, '../static/js', file), 'utf8');
const between = (source, first, last) => source.slice(source.indexOf(first), source.indexOf(last));
const response = body => ({ok:true, json:async () => body});

function setup(smart, status){
    const source = script(smart ? 'smart-canvas.js' : 'canvas.js');
    const node = {id:'node-a', type:smart ? 'smart-tripo' : 'tripo', tripoTaskId:'old-task', tripoTaskStatus:status};
    const saved = [], messages = [], requests = [];
    let onQuery, finishQuery;
    const queryStarted = new Promise(resolve => { onQuery = resolve; });
    const queryResponse = new Promise(resolve => { finishQuery = resolve; });
    const context = {
        window:{}, nodes:[node], tripoPolls:new Set(), render(){}, refreshNodes(){}, scheduleSave(){},
        tr:key => key, toast:message => messages.push(message), alert:message => messages.push(message),
        tripoUpdateProgressDom(){}, smartTripoUpdateProgressDom(){}, pushTripoHistory(){},
        finalizeTripoTask:async task => saved.push(task), setTimeout:callback => callback(),
        fetch:async url => {
            requests.push(url);
            if(url === '/api/tripo/task') return response({task_id:'new-task'});
            onQuery();
            return queryResponse;
        },
    };
    runInNewContext(script('tripo-common.js'), context);
    context.TripoAPI = context.window.TripoAPI;
    context.TripoAPI.finalizeOutputs = async task => saved.push(task);
    const handlers = smart
        ? between(source, 'async function runSmartTripoPostProcess(', 'function bindTripoNodeControls(')
        : between(source, 'async function pollTripoTask(', 'async function finalizeTripoTask(')
          + between(source, 'async function runTripoPostProcess(', 'function renderTripoBody(');
    const [postProcess, resume] = runInNewContext(handlers + (smart
        ? '\n[runSmartTripoPostProcess, resumeSmartTripoTasks]'
        : '\n[runTripoPostProcess, resumeTripoTasks]'), context);
    return {node, saved, messages, requests, queryStarted, finishQuery, postProcess, resume};
}

for(const smart of [false, true]){
    const canvas = smart ? 'Smart' : 'Classic';

    test(`${canvas} Tripo post-processing stops waiting without saving a late result`, {timeout:2000}, async () => {
        const run = setup(smart, '');
        run.node.tripoStopped = true;
        const waiting = run.postProcess(smart ? run.node : run.node.id, 'texture_model');
        const started = await Promise.race([run.queryStarted.then(() => true), waiting.then(() => false)]);
        assert.equal(started, true, 'A new post-process must clear the previous stop flag');
        run.node.tripoStopped = true;
        run.finishQuery(response({task:{status:'success'}}));
        await waiting;
        assert.deepEqual(run.requests, ['/api/tripo/task', '/api/tripo/task/new-task']);
        assert.equal(run.node.tripoTaskId, 'new-task');
        assert.equal(run.node.running, false);
        assert.deepEqual(run.saved, []);
        assert.deepEqual(run.messages, []);
    });

    test(`${canvas} Tripo recovery marks the node busy and only polls once until stopped`, {timeout:2000}, async () => {
        const run = setup(smart, 'queued');
        run.resume();
        assert.equal(run.node.running, true);
        run.resume();
        await run.queryStarted;
        run.node.tripoStopped = true;
        run.finishQuery(response({task:{status:'success'}}));
        await new Promise(resolve => setImmediate(resolve));
        assert.deepEqual(run.requests, ['/api/tripo/task/old-task']);
        assert.equal(run.node.tripoTaskId, 'old-task');
        assert.equal(run.node.running, false);
        assert.equal(run.node.tripoTaskStatus, '');
        assert.equal(run.node.runError || run.node.tripoError || '', '');
        assert.deepEqual(run.saved, []);
    });
}

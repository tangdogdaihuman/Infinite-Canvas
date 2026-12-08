const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');
const vm = require('node:vm');

const source = fs.readFileSync(path.join(__dirname, '../static/js/canvas.js'), 'utf8');
const start = source.indexOf('function pendingById(');
const end = source.indexOf('function renderOutputMedia(');
const taskCode = source.slice(start, end);
const canvasStatusUrl = '/api/canvas-image-tasks/local-task';
const jimengStatusUrl = '/api/jimeng/query-media';
const accepted = {status:'jimeng_pending', submit_id:'jimeng-task', kind:'image', message:'Waiting in queue'};
const completed = {status:'succeeded', urls:['/assets/output/result.png']};

function editor(responses, startingPending={}){
    const requests = [];
    const saves = [];
    const pending = {id:'pending', canvasTaskId:'local-task', canvasTaskType:'online-image',
        providerId:'jimeng', run:{node:{id:'generator'}}, ...startingPending};
    const output = {id:'output', type:'output', _pending:[pending]};
    const generator = {id:'generator'};
    const context = vm.createContext({
        nodes:[output, generator], activeCanvasTaskPolls:new Map(),
        setTimeout:resolve => resolve(), nowMs:() => 1000, tr:key => key,
        ensureCascadeActive:() => {}, cascadeTargetIdFromOptions: options => options.cascadeTargetId || '',
        normalizeCanvasTaskError:err => err.message, isCascadeAbortError:() => false,
        cascadeBackendRestartMessage:() => 'Lost local task', responseErrorMessage:async () => 'Query failed',
        addGenerationLog:() => {}, refreshRunNodes:() => {}, refreshNodes:() => {}, setStatus:() => {},
        showErrorModal:() => {}, requestMetaFromResult:result => result,
        appendOutputImages:(node, images) => { node.images = Array.from(images); },
        mergeGeneratedOutputs:(node, images) => { node.generatedOutputs = Array.from(images); },
        scheduleSave:() => { saves.push(JSON.parse(JSON.stringify(output._pending))); },
        cascadeFetch:async (url, init) => {
            requests.push({url, method:init.method || 'GET', body:init.body ? JSON.parse(init.body) : null});
            const response = responses.shift();
            if(!response) throw new Error('Unexpected extra request');
            return {ok:!response.httpError, status:response.httpError || 200, json:async () => response};
        },
    });
    context.fetch = context.cascadeFetch;
    vm.runInContext(taskCode, context);
    return {context, requests, saves, output, generator, pending};
}

test('Classic persists an accepted Jimeng task and only queries until it completes', async () => {
    const {context, requests, saves, output, generator} = editor([accepted, {status:'pending'}, completed]);

    const result = await context.pollCanvasImageTask('local-task');

    const query = {url:jimengStatusUrl, method:'POST', body:{submit_id:'jimeng-task', kind:'image'}};
    assert.equal(result, 'succeeded');
    assert.deepEqual(requests, [{url:canvasStatusUrl, method:'GET', body:null}, query, query]);
    assert.equal(saves[0][0].jimengSubmitId, 'jimeng-task');
    assert.deepEqual(output.images, ['/assets/output/result.png']);
    assert.deepEqual(generator.generatedOutputs, output.images);
    assert.equal(output._pending.length, 0);
});

test('Classic resumes a saved Jimeng task without its original server-side task', async () => {
    const {context, requests, output} = editor([completed], {jimengSubmitId:'jimeng-task', jimengKind:'image'});

    assert.equal(await context.pollCanvasImageTask('local-task'), 'succeeded');

    assert.equal(requests[0].url, jimengStatusUrl);
    assert.equal(requests.length, 1);
    assert.deepEqual(output.images, ['/assets/output/result.png']);
});

test('Classic keeps manual recovery on the same Jimeng task after query errors', async () => {
    const {context, requests, output, pending} = editor([accepted, {httpError:503}, completed]);

    assert.equal(await context.pollCanvasImageTask('local-task'), 'failed');
    assert.equal(pending.recoverTaskId, 'jimeng-task');
    await context.queryRecoverPendingOutput('pending');

    assert.deepEqual(requests.map(request => request.url), [canvasStatusUrl, jimengStatusUrl, jimengStatusUrl]);
    assert.deepEqual(output.images, ['/assets/output/result.png']);
});

test('Classic without an output node follows the Jimeng result without resubmitting', async () => {
    const {context, requests} = editor([accepted, completed]);

    const result = await context.waitCanvasImageTaskResult('local-task');

    assert.deepEqual(requests.map(request => request.url), [canvasStatusUrl, jimengStatusUrl]);
    assert.equal(result.task_id, 'jimeng-task');
    assert.deepEqual(Array.from(result.images), ['/assets/output/result.png']);
});

test('Classic preserves recovery when Jimeng reports success without media', async () => {
    const {context, output, pending} = editor([accepted, {status:'succeeded', urls:[]}]);

    assert.equal(await context.pollCanvasImageTask('local-task'), 'failed');

    assert.equal(pending.recoverTaskId, 'jimeng-task');
    assert.equal(output.images, undefined);
});

test('Classic stops polling a long-running Jimeng job and keeps its submit ID', async () => {
    const responses = [accepted, ...Array.from({length:1440}, () => ({status:'pending'}))];
    const {context, requests, pending} = editor(responses);

    assert.equal(await context.pollCanvasImageTask('local-task'), 'failed');

    assert.equal(requests.length, 1441);
    assert.equal(pending.recoverTaskId, 'jimeng-task');
    assert.match(pending.error, /jimeng-task/);
});

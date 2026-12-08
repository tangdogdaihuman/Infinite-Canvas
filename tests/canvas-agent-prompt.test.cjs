const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');
const vm = require('node:vm');

const source = fs.readFileSync(path.join(__dirname, '../static/js/smart-canvas.js'), 'utf8');
const start = source.indexOf('async function runPromptLLMNode(');
const end = source.indexOf('function comfyFieldKind(', start);
const code = source.slice(start, end);

function fixture(response) {
    const node = {id:'prompt', type:'smart-prompt', text:'original'};
    const toasts = [];
    const requests = [];
    let saves = 0;
    const context = vm.createContext({
        nodes:[node], tr:key => key, render() {}, scheduleSave:() => saves++,
        toast:message => toasts.push(message), promptNodeLLMInputText:() => 'original',
        resolveChatProviderId:() => 'platform', resolveChatModel:() => 'model',
        promptNodeInputMediaForLLM:() => [], imageRefsOnly:() => [], videoRefsOnly:() => [],
        fetch:async (url, options) => { requests.push({url, options}); return response; },
    });
    vm.runInContext(code, context);
    return {run:context.runPromptLLMNode, node, toasts, requests, saves:() => saves};
}

test('agent prompt generation propagates HTTP failure without copying the upstream body', async () => {
    const {run, node, toasts, requests, saves} = fixture({ok:false, status:502, text:async () => 'raw diagnostic'});

    await assert.rejects(run('prompt', {propagateError:true}), error => {
        assert.match(error.message, /502/);
        assert.doesNotMatch(error.message, /raw diagnostic/);
        return true;
    });

    assert.equal(requests.length, 1);
    assert.equal(requests[0].url, '/api/canvas-llm');
    assert.equal(node.running, false);
    assert.equal(node.text, 'original');
    assert.equal(saves(), 0);
    assert.deepEqual(toasts, []);
});

test('manual prompt generation keeps the toast and clears the running flag on failure', async () => {
    const {run, node, toasts, saves} = fixture({ok:false, status:502, text:async () => 'raw diagnostic'});

    await run('prompt');

    assert.equal(node.running, false);
    assert.equal(node.text, 'original');
    assert.equal(saves(), 0);
    assert.deepEqual(toasts, ['raw diagnostic']);
});

test('agent prompt generation still applies valid output and schedules saving', async () => {
    const {run, node, toasts, saves} = fixture({ok:true, json:async () => ({text:'finished'})});

    await run('prompt', {propagateError:true});

    assert.equal(node.running, false);
    assert.equal(node.text, 'finished');
    assert.equal(saves(), 1);
    assert.deepEqual(toasts, []);
});

const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');
const vm = require('node:vm');

function editorFunctions(filename, names, bindings) {
    const source = fs.readFileSync(path.join(__dirname, '../static/js', filename), 'utf8').replace(/\r\n/g, '\n');
    const context = vm.createContext(bindings);
    for (const name of names) {
        const start = source.search(new RegExp('^(?:async )?function ' + name + '\\(', 'm'));
        assert.notEqual(start, -1, name);
        vm.runInContext(source.slice(start, source.indexOf('\n}', start) + 2), context);
    }
    return context;
}

test('classic native generation, video, workflow and 3D validation reaches the assistant without opening modals', async () => {
    const names = ['runGenerator', 'runVideoNode', 'runComfyNode', 'runTripoNode', 'runLLMNode', 'runRhNode',
        'runMsGenNode', 'runMiniMaxNode', 'runLTXDirectorNode', 'runMidjourneyNode'];
    const node = {id:'node', type:'ltxDirector'};
    const alerts = [];
    const empty = () => [];
    const nothing = () => {};
    const ctx = editorFunctions('canvas.js', ['rejectCanvasRun', ...names], {
        nodes:[node], alert:text => alerts.push(text), showErrorModal:text => alerts.push(text), tr:key => key,
        cascadeTargetIdFromOptions:() => '', generatorSources:empty, orderedSources:empty, nowMs:() => 1,
        imageRefsOnly:empty, videoRefsOnly:empty, audioRefsOnly:empty, applyUploadedUrlToRefs:empty,
        llmInputText:() => '', tripoCollectInputs:() => ({mode:'multiview', missing:true}),
        ensureRhNodeSelection:nothing, rhCurrentKind:() => 'workflow', resolveMidjourneyProviderId:() => '',
        MS_GEN_MODELS:{zimage:{}}, currentMsModelId:() => '', modelscopeLorasForModel:empty,
        miniMaxRefsForNode:() => ({}), miniMaxSelectedSegment:() => null, miniMaxRefsForSegment:empty,
        clearStuckGeneratorRunning:nothing, ltxFlushTimelineToNode:nothing, ltxDirectorTimelineSegments:empty, setStatus:nothing
    });
    const expected = [/needPromptOrImage/, /videoNeedsPrompt/, /needPrompt/, /tripoNeedFourViews/, /LLM/,
        /rhNeedWorkflowId/, /needPrompt/, /MiniMax/, /needPromptOrImage/, /APIMart/];
    for (let i = 0; i < names.length; i++) {
        await assert.rejects(ctx[names[i]](node.id, {propagateError:true}), expected[i], names[i]);
        await assert.rejects(ctx[names[i]](node.id, {cascade:true}), expected[i], names[i]);
    }
    assert.deepEqual(alerts, []);
    await ctx.runGenerator(node.id);
    assert.deepEqual(alerts, ['canvas.needPromptOrImage']);
});

test('classic upstream failure stops the next node and rejects a tool run on an output', async () => {
    const nodes = [{id:'upstream'}, {id:'later'}, {id:'output'}];
    const runs = [], finished = [];
    const ctx = editorFunctions('canvas.js', ['runNodeCascade'], {
        nodes, cascadeContexts:new Map(), computeCascadeOrder:() => ['upstream','later'],
        resolveCascadeLoop:() => null, beginCascade:() => ({}), refreshNodes() {}, cascadeUiNodeIds:() => [],
        ensureCascadeActive() {}, loopContext:null, isCascadeAbortError:() => false,
        runCascadeNodeWithLoopContext:async node => { runs.push(node.id); throw Error('upstream failed'); },
        finalizeCascade:(_id, state) => finished.push(state)
    });
    await assert.rejects(ctx.runNodeCascade('output', {propagateError:true}), /upstream failed/);
    assert.deepEqual(runs, ['upstream']);
    assert.deepEqual(finished, ['failed']);
    assert.equal(nodes[0].runStatus, 'failed');
});

test('two classic task observers await one shared terminal outcome', async () => {
    let finish, calls = 0;
    const ctx = editorFunctions('canvas.js', ['pollCanvasImageTask'], {
        activeCanvasTaskPolls:new Map(),
        followCanvasImageTask:() => { calls++; return new Promise(resolve => { finish = resolve; }); }
    });
    const pending = [ctx.pollCanvasImageTask('one'), ctx.pollCanvasImageTask('one')];
    finish('failed');
    assert.deepEqual(await Promise.all(pending), ['failed','failed']);
    assert.equal(calls, 1);
    assert.equal(ctx.activeCanvasTaskPolls.size, 0);
});

test('smart Tripo validates input and propagates polling failures, successful submission survives stopping the wait', async () => {
    const node = {id:'3d', tripoMode:'text'};
    let failure = Error('provider failed');
    const toasts = [];
    const ctx = editorFunctions('smart-canvas.js', ['smartRunProblem', 'runSmartTripoNode'], {
        nodes:[node], window:{}, inputNodesFor:() => [], inputPromptTextFor:() => '', render() {},
        scheduleSave() {}, toast:text => toasts.push(text), addSmartGenerationLog() {},
        TripoAPI:{createTask:async () => ({task_id:'submitted'}), pollTask:async () => { throw failure; }}
    });
    await assert.rejects(ctx.runSmartTripoNode(node.id, {propagateError:true}), /提示词/);
    node.tripoPrompt = 'input';
    await assert.rejects(ctx.runSmartTripoNode(node.id, {propagateError:true}), /provider failed/);
    assert.equal(node.running, false);
    failure = Object.assign(Error('stopped'), {code:'stopped'});
    const receipt = await ctx.runSmartTripoNode(node.id, {propagateError:true});
    assert.equal(receipt.run, 'pending');
    assert.equal(node.tripoTaskId, 'submitted');
    assert.deepEqual(toasts, []);
});

test('smart MiniMax returns the native error after cleanup and retains manual feedback', async () => {
    const node = {id:'video', type:'smart-minimax'};
    const toasts = [];
    const ctx = editorFunctions('smart-canvas.js', ['smartRunProblem','runMinimaxNode'], {
        nodes:[node], savePromptDraftForCurrent() {}, nowMs:() => 12, smartMinimaxRunSnapshot:() => ({settings:{}}),
        smartMinimaxEngine:() => 'runninghub', runMinimaxRunningHub:async () => { throw Error('workflow failed'); },
        smartMinimaxReadableError:e => e.message, smartMinimaxLogError:e => e.message, addSmartGenerationLog() {},
        render() {}, scheduleSave() {}, toast:text => toasts.push(text)
    });
    await assert.rejects(ctx.runMinimaxNode(node.id, {propagateError:true}), /workflow failed/);
    assert.equal(node.running, false);
    assert.deepEqual(toasts, []);
    await ctx.runMinimaxNode(node.id);
    assert.deepEqual(toasts, ['workflow failed']);
});

test('smart assistant scopes the cascade to the requested target and detects cycles before execution', () => {
    const [root, target, sibling, below] = ['root','requested','other','below'].map(id => ({id}));
    const links = new Map([[root,[target,sibling]],[target,[below]],[sibling,[]],[below,[]]]);
    const ctx = editorFunctions('smart-canvas.js', ['smartCascadeGraphForTail'], {
        smartImageChainTo:() => [root,target], isSmartImageNode:() => true, isHistoryGroupNode:() => false,
        resolveSmartCascadeLoop:() => null, upstreamNodesForId:() => [root], downstreamCascadeTargetsFor:n => links.get(n)
    });
    assert.deepEqual(Array.from(ctx.smartCascadeGraphForTail(target, true).edges, edge => edge.key), ['root->requested']);
    assert.equal(ctx.smartCascadeGraphForTail(target).edges.length, 3);
    links.get(target).push(root);
    assert.equal(ctx.smartCascadeGraphForTail(target,true).cyclic, true);
});

test('a failed smart parallel round drains in-flight work and starts no further rounds', async () => {
    const ctx = editorFunctions('smart-canvas.js', ['runSmartCascadeRoundsWithLimit'], {});
    let finishInFlight, returned = false;
    const started = [];
    const run = ctx.runSmartCascadeRoundsWithLimit([1,2,3,4], 2, async index => {
        started.push(index);
        if(index === 1) throw Error('round failed');
        await new Promise(resolve => { finishInFlight = resolve; });
    }, {}).finally(() => { returned = true; });
    await new Promise(setImmediate);
    assert.equal(returned, false);
    finishInFlight();
    await assert.rejects(run, /round failed/);
    assert.deepEqual(started,[1,2]);
});

test('a partial batch preserves accepted task IDs and rejects a batch with no valid receipts', async () => {
    const ctx = editorFunctions('canvas-sync.js', [], {window:{}});
    const source = fs.readFileSync(path.join(__dirname, '../static/js/canvas-sync.js'), 'utf8');
    vm.runInContext(source, ctx);
    const submit = ctx.window.CanvasSync.submitImageBatch;
    const attempts = [() => ({task_id:'first'}), () => { throw Error('gateway offline'); }, () => ({})];
    const result = await submit(3, () => attempts.shift()());
    assert.deepEqual(Array.from(result.tasks, task => task.task_id), ['first']);
    assert.match(result.submissionIssue, /3.+1/);
    await assert.rejects(submit(1, async () => ({})), /任务 ID/);
});

test('smart image and workflow receipts distinguish failure, pending, recovery and completed output', async () => {
    const node = {id:'image', type:'smart-image', images:[]};
    const engine = {engine:'api', apiKind:'image', count:1};
    const empty = () => {};
    const ctx = editorFunctions('smart-canvas.js', ['runGeneration','smartRunProblem','smartPendingRunReceipt'], {
        nodes:[node], settings:engine, selectedNode:() => node, smartLoopContext:null,
        buildPromptRequest:() => ({prompt:'test', refs:[]}), smartNodeInFlight:() => false,
        cloneSmartSettings:s => ({...s}), smartSettingsForNode:() => engine, isApiLikeEngine:e => e === 'api',
        snapshotRunMeta:empty, smartRunSnapshot:empty, rememberRecentSmartSettings:empty, nowMs:() => 100,
        isSmartGroupNode:() => false, isSmartImageNode:() => true, smartImageUsesWorkflowInput:() => false,
        undoSuppressed:false, pushUndo:empty, pendingBoxSize:() => ({w:50,h:50}), attachRunMeta:empty,
        coolNodeRunningState:empty, syncRunButtonState:empty, render:empty, scheduleSave:empty,
        runApiGeneration:async () => ({taskIds:['task']}), saveCanvas:async () => true, clearPromptInput:empty,
        tr:key => key, smartRecoverableImageTask:n => n.recover, addSmartGenerationLog:empty,
        handleJimengPendingSignal:() => false, toast:empty
    });
    ctx.resumeSmartPendingNode = async () => ({id:node.id,jimengPending:true});
    assert.equal((await ctx.runGeneration({propagateError:true})).run, 'pending');
    ctx.resumeSmartPendingNode = async () => ({id:node.id,recover:true});
    assert.equal((await ctx.runGeneration({propagateError:true})).run, 'needs_query');
    ctx.resumeSmartPendingNode = async () => ({id:node.id,images:[{url:'/done.png'}]});
    const completed = await ctx.runGeneration({propagateError:true});
    assert.equal(completed.run, 'completed');
    assert.equal(completed.output_node_id, node.id);
    ctx.runApiGeneration = async () => ({taskIds:['task'],submissionIssue:'only one accepted'});
    await assert.rejects(ctx.runGeneration({propagateError:true}), /only one accepted/);
    engine.engine = 'comfy';
    ctx.runComfyGeneration = async () => { throw Error('workflow missing'); };
    await assert.rejects(ctx.runGeneration({propagateError:true}), /workflow missing/);
});

test('multiple queued Smart image tasks survive out-of-order acceptance, a reload and one failed result', async () => {
    const node = {id:'image', pendingTasks:[{taskId:'a'}, {taskId:'b'}, {taskId:'c'}]};
    const ctx = editorFunctions('smart-canvas.js', ['smartPendingTasks','setNodeJimengPending','promoteQueuedJimengTask',
        'resumeSmartPendingNode','applyJimengQueryResult','finalizeSmartPendingTask'], {
        nodes:[node], MEDIA_GROUP_DEFAULT_SCALE:1, MEDIA_NODE_DEFAULT_SCALE:1,
        tr:k => k, render() {}, scheduleSave() {}, nowMs:() => 1, toast() {}, startJimengPoll() {},
        pollSmartCanvasTask:async id => { throw {jimengPending:true,submitId:'remote-' + id,kind:'image'}; },
        resultMediaUrls:v => v, cleanHistoryImages:v => v, stripImageGenerationMeta:v => v, copyMediaSizeFields:(_v,x) => x
    });
    await ctx.resumeSmartPendingNode(node);
    assert.deepEqual(Array.from(node.pendingTasks, task => task.jimengSubmitId), ['remote-a','remote-b','remote-c']);
    const saved = JSON.parse(JSON.stringify(node));
    ctx.nodes = [saved];
    ctx.pollSmartCanvasTask = () => { throw Error('resubmitted or repolled local task'); };
    await ctx.resumeSmartPendingNode(saved);
    ctx.applyJimengQueryResult(saved, {status:'succeeded', urls:['/a.png']});
    assert.equal(saved.jimengPending.submitId, 'remote-b');
    ctx.applyJimengQueryResult(saved, {status:'failed', error:'failed'});
    assert.equal(saved.jimengPending.submitId, 'remote-c');
    ctx.applyJimengQueryResult(saved, {status:'succeeded', urls:['/c.png']});
    assert.equal(saved.jimengPending, undefined);
    assert.deepEqual(Array.from(saved.images, image => image.url), ['/a.png','/c.png']);
});

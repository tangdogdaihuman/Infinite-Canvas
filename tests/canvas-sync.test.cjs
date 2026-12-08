const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');
const vm = require('node:vm');

function source(name){
    return fs.readFileSync(path.join(__dirname, '../static/js', name), 'utf8');
}

function loadSync(globals = {}){
    const context = vm.createContext({window:{}, ...globals});
    vm.runInContext(source('canvas-sync.js'), context);
    return context;
}

function readFunctions(file, start, end){
    const code = source(file);
    const boundary = name => code.search(new RegExp(`^(?:async )?function ${name}\\(`, 'm'));
    return code.slice(boundary(start), boundary(end));
}

test('a classic node keeps independent edits made in two tabs', () => {
    const {mergeItems} = loadSync().window.CanvasSync;
    const base = [{id:'node', x:0, prompt:'old', note:'remove me'}];
    const local = [{id:'node', x:120, prompt:'old', note:'remove me'}];
    const remote = [{id:'node', x:0, prompt:'new'}];
    const [node] = mergeItems(base, local, remote, item => item.id);

    assert.equal(node.x, 120);
    assert.equal(node.prompt, 'new');
    assert.equal(Object.hasOwn(node, 'note'), false);
});

test('a smart node conflict keeps independent edits and respects removed images', () => {
    const firstImage = {url:'/first.png'};
    const secondImage = {url:'/second.png'};
    const newImage = {url:'/new.png'};
    const base = {id:'node', x:0, promptDraftText:'old', images:[firstImage, secondImage]};
    const local = {...base, x:120, images:[secondImage]};
    const remote = {...base, promptDraftText:'new', images:[firstImage, secondImage, newImage]};
    const context = loadSync({
        base, local, remote,
        smartPendingTasks:() => [],
        completeSmartNodeWithImages:(node, images) => ({...node, images})
    });
    vm.runInContext(readFunctions('smart-canvas.js', 'mergeSmartImageLists', 'liveSmartNode'), context);
    vm.runInContext(readFunctions('smart-canvas.js', 'mergeSmartNode', 'applyMergedServerCanvas'), context);
    const [node] = vm.runInContext(
        'window.CanvasSync.mergeItems([base], [local], [remote], item => item.id, mergeSmartNode)', context
    );

    assert.equal(node.x, 120);
    assert.equal(node.promptDraftText, 'new');
    assert.deepEqual(Array.from(node.images, image => image.url), ['/second.png', '/new.png']);
});

test('smart editor loads, saves and merges legacy inputs without restoring deliberately removed links', async () => {
    const oldNodes = [{id:'source'}, {id:'other'}, {id:'target',inputNodeIds:['other','source','missing','other','target']}];
    let stored = {id:'canvas',title:'test',updated_at:1,nodes:oldNodes};
    let writes = 0;
    const noop = () => {};
    const context = loadSync({
        canvasId:'canvas',canvas:null,nodes:[],viewport:{scale:1},settings:{},lastSavedCanvas:{},structuredClone,
        document:{documentElement:{dataset:{canvasAgentCanvasId:'canvas'}},getElementById:() => ({})},
        selectedId:'',selectedIds:[],undoStack:[],redoStack:[],pendingUndoSnapshot:null,
        rememberCanvasListProject:noop,normalizeLegacySmartNode:n => n,migrateSmartGroupImageMembers:noop,
        smartPendingTasks:() => [],smartNodeHasDisplayResult:() => false,clearCompletedNodeBusyStates:noop,
        recoverStuckLoopOutputsFromLogs:noop,hideCompletedRunTimers:noop,cleanupDetachedRunInputRefs:noop,
        safeScale:n => n,normalizeSmartVideoModeSettings:noop,cloneSmartSettings:structuredClone,
        loadRecentSmartSettings:noop,updateProviderModels:noop,applyViewport:noop,render:noop,
        resumeSmartPendingTasks:noop,resumeJimengPendingNodes:noop,resumeSmartTripoTasks:noop,startCanvasMetaPoll:noop,
        activeComposerNode:() => null,smartClientId:'test',tr:key => key,
        toast:msg => assert.fail(msg),scheduleSave:() => assert.fail('loading scheduled a save'),
        canvasForStorage:() => structuredClone(context.canvas),
        fetch:async (_url,options) => {
            if(options?.method === 'PUT'){
                stored = {...stored,...JSON.parse(options.body),updated_at:stored.updated_at+1};
                writes++;
            }
            return {ok:true,json:async () => ({canvas:structuredClone(stored)})};
        }
    });
    for(const [first,last] of [['mergeSmartNode','mergeReloadCanvasNow'],['loadCanvas','scheduleSave'],
                              ['flushCanvasSaves','imageMetaFromNode'],['upstreamNodesForKinds','clearDetachedRunInputRefs']]){
        vm.runInContext(readFunctions('smart-canvas.js',first,last),context);
    }
    const inputs = () => Array.from(context.inputNodesFor(context.nodes.find(n => n.id === 'target')),n => n.id);
    const savedEdges = ['other','source'].map(from => ({from,to:'target',kind:'input'}));
    await context.loadCanvas();
    assert.deepEqual(inputs(),['other','source']);
    assert.equal(writes,0);
    context.nodes[0].x = 56;
    assert.equal(await context.flushCanvasSaves(),true);
    assert.deepEqual(stored.connections,savedEdges);
    await context.loadCanvas();
    assert.deepEqual(inputs(),['other','source']);
    assert.equal(context.nodes[0].x,56);
    // A newer legacy revision may still have only inputNodeIds.
    delete stored.connections;
    stored.nodes[2].inputNodeIds = ['source'];
    stored.updated_at++;
    assert.equal(context.applyMergedServerCanvas(structuredClone(stored)),true);
    assert.deepEqual(inputs(),['source']);
    // A modern revision can delete every edge while the old per-node cache is still present.
    stored.connections = [];
    stored.updated_at++;
    assert.equal(context.applyMergedServerCanvas(structuredClone(stored)),true);
    assert.deepEqual(inputs(),[]);
    await context.loadCanvas();
    assert.deepEqual(inputs(),[]);
    assert.equal(writes,1);
});

test('a concurrent edit keeps the running smart node task and its timer together', () => {
    const base = {id:'node', x:0, title:'old', pending:1, pendingTasks:[{taskId:'task'}], runStartedAt:100};
    const local = {...base, x:120, running:true};
    const remote = {id:'node', x:0, title:'new', pending:0};
    const context = loadSync({base, local, remote});
    vm.runInContext(readFunctions('smart-canvas.js', 'smartPendingTasks', 'extractUpstreamTaskId'), context);
    vm.runInContext(readFunctions('smart-canvas.js', 'mergeSmartImageLists', 'liveSmartNode'), context);
    vm.runInContext(readFunctions('smart-canvas.js', 'mergeSmartNode', 'applyMergedServerCanvas'), context);
    const node = vm.runInContext('mergeSmartNode(local, remote, base)', context);

    assert.equal(node.x, 120);
    assert.equal(node.title, 'new');
    assert.equal(node.pendingTasks?.[0]?.taskId, 'task');
    assert.equal(node.runStartedAt, 100);
});

test('a classic canvas defers applying a newer revision until the drag ends', () => {
    const context = loadSync({
        canvas:{id:'canvas'}, localCanvasDirty:false, savingCanvasNow:null,
        dragNode:{node:{id:'node'}}, resizeNode:null, llmPaneDrag:null, knifeActive:false, tempLink:null,
        applyingRemoteCanvas:false, lastSavedCanvas:{}, lastCanvasUpdatedAt:1,
        selected:new Set(), viewport:{}, undoStack:[], redoStack:[], structuredClone,
        resetCascadeRuntimeState:() => {}, localViewportForCanvas:() => ({}),
        resetTransientRunState:() => {}, sanitizeConnections:() => {}, pruneMissingComfyWorkflows:() => {},
        refreshMissingCanvasAssets:async () => {}, renderCanvasList:() => {}, render:() => {},
        resumeCanvasImageTasks:() => {}, currentCanvasTitle:null, currentCanvasTime:null, setStatus:() => {},
        remote:{id:'canvas', nodes:[{id:'other-node'}], updated_at:2}
    });
    vm.runInContext(readFunctions('canvas.js', 'applyRemoteCanvasData', 'resetTransientRunState'), context);
    vm.runInContext('applyRemoteCanvasData(remote)', context);
    assert.equal(context.lastCanvasUpdatedAt, 1);

    context.dragNode = null;
    vm.runInContext('applyRemoteCanvasData(remote)', context);
    assert.equal(context.lastCanvasUpdatedAt, 2);
});

test('classic undo keeps the node added by another tab after a local edit', () => {
    const original = {id:'original', x:0, title:'old'};
    const context = loadSync({
        canvas:{id:'canvas', updated_at:2}, nodes:[original], connections:[],
        localCanvasDirty:false, savingCanvasNow:null, dragNode:null, resizeNode:null,
        llmPaneDrag:null, knifeActive:false, tempLink:null, applyingRemoteCanvas:false,
        lastSavedCanvas:{}, lastCanvasUpdatedAt:2, selected:new Set(), viewport:{}, structuredClone,
        undoStack:[], redoStack:[], UNDO_MAX:20,
        resetCascadeRuntimeState:() => {}, localViewportForCanvas:() => ({}),
        resetTransientRunState:() => {}, sanitizeConnections:() => {}, pruneMissingComfyWorkflows:() => {},
        refreshMissingCanvasAssets:async () => {}, renderCanvasList:() => {}, render:() => {}, scheduleSave:() => {},
        resumeCanvasImageTasks:() => {}, currentCanvasTitle:null, currentCanvasTime:null, setStatus:() => {},
        remote:{id:'canvas', updated_at:3, nodes:[{id:'original', x:10, title:'new'}, {id:'remote', x:20}]}
    });
    vm.runInContext(readFunctions('canvas.js', 'serializableCanvasNode', 'mergeCanvasConflict'), context);
    vm.runInContext(readFunctions('canvas.js', 'snapshotCanvasState', 'cloneNode'), context);
    vm.runInContext(readFunctions('canvas.js', 'applyRemoteCanvasData', 'resetTransientRunState'), context);
    vm.runInContext('pushUndo(); nodes[0].x = 10; applyRemoteCanvasData(remote); performUndo();', context);

    assert.deepEqual(Array.from(context.nodes, node => node.id), ['original', 'remote']);
    assert.equal(context.nodes[0].x, 0);
    assert.equal(context.nodes[0].title, 'new');
});

test('the smart prompt editor saves the new remote draft after a reload', () => {
    const original = {id:'node', promptDraftHtml:'old', promptDraftText:'old', runSettings:{ratio:'square'}};
    const revised = {...original, promptDraftHtml:'new', promptDraftText:'new', runSettings:{ratio:'wide'}};
    const context = loadSync({
        canvas:{updated_at:1}, nodes:[original], lastSavedCanvas:{nodes:[original]},
        undoStack:[], redoStack:[], pendingUndoSnapshot:null,
        selectedIds:['node'], selectedId:'node', smartCascadeSilentSelection:false,
        activeComposerSubject:original, lastComposerNodeId:'node:node', composerUpdateTimer:0, composerUpdateSeq:0,
        settings:{ratio:'square'}, composer:{classList:{toggle:() => {}}},
        promptInput:{dataset:{}, innerHTML:'old', style:{setProperty:() => {}}},
        normalizeLegacySmartNode:node => node, clearCompletedNodeBusyStates:() => false,
        recoverStuckLoopOutputsFromLogs:() => false, structuredClone,
        resumeSmartPendingTasks:() => {}, resumeJimengPendingNodes:() => {}, resumeSmartTripoTasks:() => {},
        syncRunButtonState:() => {}, cascadeRunBtn:null, isSmartRunnableNode:Boolean,
        promptInputNodesFor:() => [], smartSettingsForNode:node => ({...node.runSettings}),
        setPromptInputLocked:() => {}, syncCascadeRunButton:() => {}, positionComposerForNode:() => {},
        renderInputThumbsRow:() => {}, renderInputPromptPreview:() => {}, scheduleDynamicParamsRefresh:() => {},
        cloneSmartSettings:value => ({...value}), promptHtmlWithMentionTokens:() => '',
        remote:{updated_at:2, nodes:[revised]}
    });
    vm.runInContext(readFunctions('smart-canvas.js', 'activeComposerNode', 'persistActiveSmartSettings'), context);
    vm.runInContext(readFunctions('smart-canvas.js', 'savePromptDraftForCurrent', 'positionComposerForNode'), context);
    vm.runInContext(readFunctions('smart-canvas.js', 'updateComposer', 'renderInputPromptPreview'), context);
    vm.runInContext(readFunctions('smart-canvas.js', 'mergeSmartNode', 'mergeReloadCanvasNow'), context);
    vm.runInContext(`
        function selectedNode(){ return nodes.find(node => node.id === selectedId); }
        function render(){ updateComposer(); }
        function promptPlainText(){ return promptInput.innerHTML; }
        applyMergedServerCanvas(remote);
        savePromptDraftForCurrent();
    `, context);

    assert.equal(context.nodes[0].promptDraftText, 'new');
    assert.equal(context.nodes[0].runSettings.ratio, 'wide');
});

test('smart redo keeps another tab\'s edit and added node', () => {
    const original = {id:'original', x:0, title:'old'};
    const context = loadSync({
        canvas:{updated_at:1, connections:[]}, nodes:[original], lastSavedCanvas:{nodes:[{...original}]},
        undoStack:[], redoStack:[], UNDO_LIMIT:20, undoSuppressed:false, pendingUndoSnapshot:null,
        selectedId:'original', selectedIds:[], selectedImage:{},
        activeComposerNode:() => null, normalizeLegacySmartNode:node => node,
        clearCompletedNodeBusyStates:() => false, recoverStuckLoopOutputsFromLogs:() => false, structuredClone,
        resumeSmartPendingTasks:() => {}, resumeJimengPendingNodes:() => {}, resumeSmartTripoTasks:() => {},
        render:() => {}, scheduleSave:() => {}, toast:() => {}, tr:key => key,
        remote:{updated_at:2, nodes:[{id:'original', x:0, title:'new'}, {id:'remote', x:20}]}
    });
    vm.runInContext(readFunctions('smart-canvas.js', 'snapshotForUndo', 'tr').split('let comfyWorkflowCache')[0], context);
    vm.runInContext(readFunctions('smart-canvas.js', 'mergeSmartNode', 'mergeReloadCanvasNow'), context);
    vm.runInContext('pushUndo(); nodes[0].x = 10; performUndo(); applyMergedServerCanvas(remote); performRedo();', context);

    assert.deepEqual(Array.from(context.nodes, node => node.id), ['original', 'remote']);
    assert.equal(context.nodes[0].x, 10);
    assert.equal(context.nodes[0].title, 'new');
});

test('a smart task finishing after undo updates the visible node once', async () => {
    const original = {id:'node', x:0, pending:2, pendingTasks:[{taskId:'task-1'}, {taskId:'task-2'}]};
    let finishFirst;
    let finishSecond;
    const firstResult = new Promise(resolve => { finishFirst = resolve; });
    const secondResult = new Promise(resolve => { finishSecond = resolve; });
    const context = loadSync({
        canvas:{connections:[]}, nodes:[original], undoStack:[], redoStack:[], UNDO_LIMIT:20, undoSuppressed:false,
        selectedId:'node', selectedIds:[], selectedImage:{},
        pollSmartCanvasTask:taskId => taskId === 'task-1' ? firstResult : secondResult,
        cleanHistoryImages:items => items, resultMediaUrls:items => items,
        copyMediaSizeFields:(_source, target) => target, stripImageGenerationMeta:item => item,
        nowMs:() => 100, render:() => {}, scheduleSave:() => {}, toast:() => {}, tr:key => key,
        resumeSmartPendingTasks:() => {}
    });
    vm.runInContext(readFunctions('smart-canvas.js', 'snapshotForUndo', 'tr').split('let comfyWorkflowCache')[0], context);
    vm.runInContext(readFunctions('smart-canvas.js', 'smartPendingTasks', 'extractUpstreamTaskId'), context);
    vm.runInContext(readFunctions('smart-canvas.js', 'finalizeSmartPendingTask', 'resumeSmartPendingTasks'), context);
    const originalPoll = vm.runInContext('resumeSmartPendingNode(nodes[0])', context);
    vm.runInContext('pushUndo(); nodes[0].x = 10; performUndo();', context);
    const resumedPoll = vm.runInContext('resumeSmartPendingNode(nodes[0])', context);
    const duplicatePoll = vm.runInContext('resumeSmartPendingNode(nodes[0])', context);
    finishFirst({images:['/first.png']});
    await new Promise(setImmediate);
    assert.equal(context.nodes[0].pending, 1);
    assert.equal(context.nodes[0].images[0].url, '/first.png');
    finishSecond({images:['/second.png']});
    await Promise.all([originalPoll, resumedPoll, duplicatePoll]);
    assert.deepEqual(Array.from(context.nodes[0].images, image => image.url), ['/first.png', '/second.png']);
});

test('classic reload preserves the zoom used to fit a large canvas', () => {
    const context = loadSync({loadLocalViewportMap:() => ({canvas:{x:-200, y:-120, scale:0.06}})});
    vm.runInContext(readFunctions('canvas.js', 'localViewportForCanvas', 'saveLocalViewport'), context);
    const view = vm.runInContext("localViewportForCanvas('canvas')", context);
    assert.equal(view.scale, 0.06);
    assert.equal(view.x, -200);
    assert.equal(view.y, -120);
});

test('classic add menu fits inside the board near its right and bottom edges', () => {
    const menu = {style:{}, classList:{add:() => {}}, offsetWidth:190, offsetHeight:300};
    const context = loadSync({
        createMenu:menu, menuPoint:null, screenToWorld:() => ({}),
        board:{getBoundingClientRect:() => ({left:25, top:15, width:500, height:400})},
        closeLinkCreateMenu:() => {}, refreshIcons:() => {}
    });
    vm.runInContext(readFunctions('canvas.js', 'addOutputNode', 'closeCreateMenu'), context);
    vm.runInContext('openCreateMenu(520, 408)', context);

    assert.equal(menu.style.left, '302px');
    assert.equal(menu.style.top, '92px');
});

test('smart add menu uses its real size and the available canvas width', () => {
    const menu = {style:{}, classList:{add:() => {}}, offsetWidth:400, offsetHeight:190};
    const context = loadSync({
        createMenu:menu, createMenuPoint:null, createMenuGroupId:'', screenToWorld:() => ({}),
        shell:{getBoundingClientRect:() => ({left:20, top:0, right:480, bottom:400})},
        refreshIcons:() => {}
    });
    context.window.innerWidth = 780;
    context.window.innerHeight = 400;
    vm.runInContext(readFunctions('smart-canvas.js', 'closeCreateMenu', 'addCreatedNodeToMenuGroup'), context);
    vm.runInContext('openCreateMenu({clientX:470, clientY:390})', context);

    assert.equal(menu.style.left, '66px');
    assert.equal(menu.style.top, '196px');
});

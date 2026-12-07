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
        selected:new Set(), viewport:{}, structuredClone,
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

test('the smart prompt editor saves the new remote draft after a reload', () => {
    const original = {id:'node', promptDraftHtml:'old', promptDraftText:'old', runSettings:{ratio:'square'}};
    const revised = {...original, promptDraftHtml:'new', promptDraftText:'new', runSettings:{ratio:'wide'}};
    const context = loadSync({
        canvas:{updated_at:1}, nodes:[original], lastSavedCanvas:{nodes:[original]},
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

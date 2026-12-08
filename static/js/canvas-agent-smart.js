/* Adapter for the smart canvas. Loaded after smart-canvas.js. */
(() => {
    'use strict';
    const {install, tripo, loop} = window.CanvasAgentBridge;
    const generation = {
        engine:'api|volcengine|modelscope|comfy|runninghub', apiKind:'image|video',
        provider_id:'option', model:'option', ratio:'option', resolution:'option', quality:'option',
        count:'integer:1:8', customSize:'option', customRatio:'option', videoProvider:'option',
        videoModel:'option', videoAspect:'option', videoResolution:'option', videoDuration:'integer:1:120',
        comfyMode:'text|edit|enhance|custom', comfyWorkflow:'option', msgenModel:'option',
        msCustomModel:'option', rhConfigKey:'option'
    };
    const types = {
        'smart-image':{...generation, url:'media', promptDraftText:'text'},
        'smart-prompt':{text:'text', llmEnabled:'boolean', llmProvider:'option', llmModel:'option',
            llmInstruction:'text', llmSystemEnabled:'boolean', llmSystemPrompt:'text', promptSplitEnabled:'boolean'},
        'smart-group':{...generation, title:'option', promptDraftText:'text', w:'number:220:10000', h:'number:150:10000'},
        'smart-loop':loop,
        'smart-angle':{angleYaw:'number:-90:90', anglePitch:'number:-90:90', angleDistance:'number:0.1:8', angleEngine:'local|cloud'},
        'smart-minimax':{minimaxEngine:'option', duration:'number:1:120', aspectRatio:'option', megapixels:'number:0.1:8'},
        'smart-tripo':tripo
    };
    function newNode(type, x, y){
        const options = {detached:true};
        switch(type){
            case 'smart-image': return createNode(x, y, [], options);
            case 'smart-prompt': return createPromptNode(x, y, options);
            case 'smart-loop': return createLoopNode(x, y, options);
            case 'smart-group': return createSmartGroupNode(x, y, options);
            case 'smart-minimax': return createMinimaxNode(x, y, options);
            case 'smart-tripo': return createTripoNode(x, y, options);
            case 'smart-angle': return createSmartAngleNode(x, y, options);
        }
    }
    function update(node, fields){
        const oldX = node.x, oldY = node.y;
        const runSettings = {};
        const usesGenerationSettings = isSmartImageNode(node) || isSmartGroupNode(node);
        for(const [key, value] of Object.entries(fields)){
            if(usesGenerationSettings && Object.hasOwn(generation, key)) runSettings[key] = value;
            else if(key === 'promptDraftText') setPromptDraftForNode(node, value);
            else if(key === 'variablePrompt') setSmartLoopPromptFieldValues(node, splitSmartPromptItems(value));
            else if(key === 'url'){
                if(node.images?.[0]?.url === value) continue;
                const image = {url:value, name:value.split('/').pop()};
                image.kind = mediaKindForItem(image);
                node.images = [image, ...(Array.isArray(node.images) ? node.images.slice(1) : [])];
            } else node[key] = value;
        }
        if(Object.keys(runSettings).length){
            node.runSettings = {...smartSettingsForNode(node), ...runSettings};
            if(activeComposerNode()?.id === node.id) settings = cloneSmartSettings(node.runSettings);
        }
        if(isSmartGroupNode(node) && (oldX !== node.x || oldY !== node.y)){
            for(const member of smartGroupMembers(node)){
                member.x += node.x - oldX;
                member.y += node.y - oldY;
            }
        }
    }
    function duplicate(node){
        pushUndo();
        const originals = isSmartGroupNode(node) ? [node, ...smartGroupMembers(node)] : [node];
        const copies = new Map(originals.map(source => [source.id, cloneSmartNode(source, 48, 48)]));
        for(const copy of copies.values()){
            copy.inputNodeIds = [];
            delete copy.sourceNodeId;
            if(Array.isArray(copy.items)) copy.items = copy.items.map(id => copies.get(id)?.id).filter(Boolean);
        }
        nodes.push(...copies.values());
        for(const link of (canvas.connections || []).slice()){
            const from = copies.get(link.from), to = copies.get(link.to);
            if(!from || !to) continue;
            if(link.kind === 'input') connectInputNode(from.id, to.id);
            else addConnection(from.id, to.id, link.kind);
        }
        return copies.get(node.id);
    }
    function connect(from, to){
        if((canvas.connections || []).some(link => link.from === from.id && link.to === to.id && link.kind === 'input')) return;
        capturePendingUndo();
        if(!connectInputNode(from.id, to.id)){
            discardPendingUndo();
            throw Error('编辑器不支持这两个节点的连线');
        }
        commitPendingUndo();
    }
    function disconnect(from, to){
        const indices = new Set();
        (canvas.connections || []).forEach((link, i) => {
            if(link.from === from.id && link.to === to.id) indices.add(i);
        });
        if(!indices.size) throw Error('未找到这条连线');
        const previous = connectionEraseState;
        try {
            connectionEraseState = {indices};
            finishConnectionErase();
        } finally {
            connectionEraseState = previous;
        }
    }
    async function run(node, cascade){
        const pendingNodes = cascade ? [node] : [node, ...(canvas.connections || [])
            .filter(link => link.from === node.id && link.kind === 'flow')
            .map(link => nodes.find(item => item.id === link.to)).filter(Boolean)];
        for(const output of pendingNodes){
            if(output.jimengPending || smartPendingTasks(output).length || output.pending){
                return {run:smartRecoverableImageTask(output) ? 'needs_query' : 'pending', output_node_id:output.id};
            }
        }
        if(node.running || smartNodeInFlight(node)) throw Error('节点正在运行');
        if(cascade){
            if(smartCascadeAnyRunning()) throw Error('当前已有链路正在运行');
            return runSmartCascade(node, {propagateError:true});
        }
        switch(node.type){
            case 'smart-angle': return runSmartAngleNode(node);
            case 'smart-prompt':
                if(!promptNodeLLMInputText(node).trim()) throw Error('提示词节点需要输入文本');
                return runPromptLLMNode(node.id, {propagateError:true});
            case 'smart-tripo': return runSmartTripoNode(node.id, {propagateError:true});
            case 'smart-minimax': return runMinimaxNode(node.id, {propagateError:true});
        }
        if(!isSmartRunnableNode(node)) throw Error('此节点没有独立的运行操作');
        clearSelection();
        selectedId = node.id;
        render();
        updateComposer();
        return runGeneration({propagateError:true});
    }
    install({
        kind:'smart', defaultType:'smart-image', types, canvas:() => canvas, nodes:() => nodes,
        selected:selectedNodeIds, connections:() => canvas?.connections || [],
        element:node => world.querySelector(`.image-node[data-id="${CSS.escape(node.id)}"]`),
        values(node, detail){
            const values = {...node};
            if(detail && isSmartRunnableNode(node)) Object.assign(values, smartSettingsForNode(node));
            if(isSmartImageNode(node)) values.url = node.images?.[0]?.url;
            return values;
        },
        size(node){
            const {width,height} = nodeRect(node);
            return {width,height};
        },
        viewport(){
            const scale = viewport.scale || 1;
            return {x:-viewport.x/scale, y:-viewport.y/scale, width:shell.clientWidth/scale, height:shell.clientHeight/scale, scale};
        },
        center:() => screenToWorld({clientX:window.innerWidth / 2, clientY:window.innerHeight / 2}),
        beforeEdit:pushUndo, isGroup:isSmartGroupNode, update, connect, disconnect, duplicate, remove:node => deleteNode(node.id), run,
        create(type,x,y){
            const node = newNode(type,x,y);
            pushUndo();
            nodes.push(node);
            return node;
        },
        makeNode(type,x,y,fields){
            const node = newNode(type,x,y);
            update(node,fields);
            return node;
        },
        withDraftGraph(draftNodes,draftLinks,prepare){
            const liveNodes = nodes, liveCanvas = canvas;
            try {
                nodes = draftNodes;
                canvas = {...liveCanvas, connections:draftLinks};
                prepare();
            } finally {
                nodes = liveNodes;
                canvas = liveCanvas;
            }
        },
        buildLinkMatches:(link,from,to) => link.from === from && link.to === to && link.kind === 'input',
        addDraftLink:(from,to) => connectInputNode(from,to),
        appendLinks:links => (canvas.connections ||= []).push(...links),
        arrangeAtoms:smartArrangeAtoms, arrange:arrangeSmartIdsByConnections,
        undo(){
            if(!undoStack.length) throw Error('没有可撤销的编辑');
            performUndo();
        },
        refresh:render, save:saveCanvas
    });
})();

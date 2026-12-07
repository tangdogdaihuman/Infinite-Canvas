/* Adapter for the classic canvas. Loaded after canvas.js. */
(() => {
    'use strict';
    const {install, tripo, loop} = window.CanvasAgentBridge;
    const imageSize = {ratio:'option', resolution:'option', customSize:'option', customRatio:'option'};
    const types = {
        image:{url:'media', name:'option'},
        prompt:{text:'text'},
        group:{w:'number:80:10000', h:'number:60:10000'},
        loop:{...loop, fixedPrompt:'text'},
        llm:{llmProvider:'option', model:'option', systemPrompt:'text', userInput:'text'},
        generator:{...imageSize, apiProvider:'option', model:'option', count:'integer:1:8'},
        midjourney:{apiProvider:'option', mode:'imagine|blend|describe', size:'option', version:'option', speed:'option'},
        msgen:{msgenModel:'option', msCustomModel:'option', msRatio:'option', msResolution:'option', count:'integer:1:8'},
        comfy:{...imageSize, mode:'text|edit|enhance|custom', comfyWorkflow:'option', width:'integer:16:8192',
            height:'integer:16:8192', count:'integer:1:8', enhanceStrength:'number:0:1', enhanceUpscale:'boolean'},
        angle:{angleYaw:'number:-90:90', anglePitch:'number:-90:90', angleDistance:'number:0.1:8', angleEngine:'local|cloud'},
        tripo,
        video:{apiProvider:'option', model:'option', duration:'integer:1:120', aspectRatio:'option',
            resolution:'option', generateAudio:'boolean', watermark:'boolean', cameraFixed:'boolean'},
        rh:{rhMode:'app|workflow|model', webappId:'option', workflowId:'option', instanceType:'option', rhPayment:'option'},
        minimax:{minimaxEngine:'option', duration:'number:1:120', aspectRatio:'option', megapixels:'number:0.1:8'},
        ltxDirector:{}, output:{}
    };
    function update(node, fields){
        const oldX = node.x, oldY = node.y;
        Object.assign(node, fields);
        if(fields.url) node.mediaKind = mediaKindForRef({url:fields.url});
        if((node.type === 'group' || node.type === 'promptGroup') && (oldX !== node.x || oldY !== node.y)){
            for(const child of nodes.filter(item => node.items?.includes(item.id))){
                child.x += node.x - oldX;
                child.y += node.y - oldY;
            }
        }
        if((oldX !== node.x || oldY !== node.y) && node.type !== 'group' && node.type !== 'promptGroup') updateGroupMembership([node]);
        syncGeneratorInputs();
    }
    install({
        kind:'classic', types, canvas:() => canvas, nodes:() => nodes, selected:() => [...selected],
        connections:() => connections, values:node => node, center:() => defaultPoint(),
        element:node => nodesEl.querySelector(`.node[data-id="${CSS.escape(node.id)}"]`),
        beforeEdit:pushUndo, update,
        create(type, x, y){
            pushUndo();
            const node = createNodeByType(type, {x,y});
            if(!node) throw Error('编辑器未创建节点');
            return node;
        },
        connect(from, to){
            if(!canConnect(from.id, to.id)) throw Error('编辑器不支持这两个节点的连线');
            if(connections.some(link => link.from === from.id && link.to === to.id)) return;
            pushUndo();
            connections.push({id:uid('c'), from:from.id, to:to.id});
            syncLatestGeneratedOutputToConnection(from.id, to.id);
            syncGeneratorInputs();
        },
        disconnect(from, to){
            const link = connections.find(item => item.from === from.id && item.to === to.id);
            if(!link) throw Error('未找到这条连线');
            deleteConnection(link.id);
        },
        remove:node => deleteNode(node.id),
        duplicate(node){
            pushUndo();
            const copy = duplicateNodesForAltDrag(node);
            update(copy, {x:node.x + 48, y:node.y + 48});
            return copy;
        },
        async run(node, cascade){
            if(node.running || cascadeRunningIds.has(node.id)) throw Error('节点正在运行');
            if(cascade){
                if(!computeCascadeOrder(node.id).length) throw Error('此链路没有可运行的生成节点');
                await runNodeCascade(node.id);
            } else {
                if(!canvasRunTypes().includes(node.type)) throw Error('请选择生成节点或使用 cascade 运行上游链路');
                await runCanvasGenerate(node.id);
            }
            if(node.runStatus === 'failed') throw Error(node.runError || '节点运行失败');
        },
        undo(){
            if(!undoStack.length) throw Error('没有可撤销的编辑');
            performUndo();
        },
        refresh:render, save:saveCanvas
    });
})();

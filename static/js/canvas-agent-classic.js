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
        midjourney:{apiProvider:'option', mode:'imagine|blend|edit', size:'option', version:'option', speed:'option'},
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
    const isGroup = node => node.type === 'group' || node.type === 'promptGroup';
    function updateMany(changes){
        const movedNodes = [];
        for(const {node,fields} of changes){
            const oldX = node.x, oldY = node.y;
            Object.assign(node, fields);
            if(fields.url) node.mediaKind = mediaKindForRef({url:fields.url});
            if(isGroup(node) && ('w' in fields || 'h' in fields)){
                // The native membership test measures the rendered group bounds.
                const element = nodesEl.querySelector(`.node[data-id="${CSS.escape(node.id)}"]`);
                if(element && 'w' in fields) element.style.width = `${fields.w}px`;
                if(element && 'h' in fields) element.style.height = `${fields.h}px`;
            }
            if(oldX === node.x && oldY === node.y) continue;
            if(isGroup(node)){
                for(const child of nodes.filter(item => node.items?.includes(item.id))){
                    child.x += node.x - oldX;
                    child.y += node.y - oldY;
                }
            } else movedNodes.push(node);
        }
        if(movedNodes.length) updateGroupMembership(movedNodes, {deferRefresh:true});
        syncGeneratorInputs();
    }
    const update = (node, fields) => updateMany([{node,fields}]);
    function makeNode(type,x,y,fields={}){
        const node = createNodeByType(type,{x,y}, value => value);
        if(!node) throw Error('编辑器未创建节点');
        Object.assign(node,fields);
        if(fields.url) node.mediaKind = mediaKindForRef({url:fields.url});
        return node;
    }
    function addDraftLink(from,to){
        if(!canConnect(from,to)) return false;
        connections.push({id:uid('c'),from,to});
        syncLatestGeneratedOutputToConnection(from,to);
        return true;
    }
    install({
        kind:'classic', types, canvas:() => canvas, nodes:() => nodes, selected:() => [...selected],
        connections:() => connections, values:node => node, center:() => defaultPoint(),
        size(node){
            const {w,h} = estimatedNodeRect(node);
            return {width:w, height:h};
        },
        viewport(){
            const {x,y,w,h} = currentWorldViewRect();
            return {x,y, width:w, height:h, scale:viewport.scale};
        },
        element:node => nodesEl.querySelector(`.node[data-id="${CSS.escape(node.id)}"]`),
        beforeEdit:pushUndo, isGroup, update, updateMany,
        arrangeAtoms:canvasArrangeAtoms, arrange:arrangeIdsByConnections,
        makeNode,
        create(type, x, y){
            const node = makeNode(type,x,y);
            pushUndo();
            nodes.push(node);
            return node;
        },
        withDraftGraph(draftNodes,draftLinks,prepare){
            const liveNodes = nodes, liveLinks = connections;
            try {
                nodes = draftNodes;
                connections = draftLinks;
                prepare();
            } finally {
                nodes = liveNodes;
                connections = liveLinks;
            }
        },
        buildLinkMatches:(link,from,to) => link.from === from && link.to === to,
        addDraftLink,
        finishDraftLinks(added){
            if(!added.length) return;
            // A later output edge can close a cycle around a generator-to-generator link
            // accepted earlier. Native save would then prune that previously valid link.
            const byId = new Map(nodes.map(node => [node.id,node]));
            const generationLinks = connections.filter(({from,to}) =>
                CANVAS_GENERATOR_TYPES.includes(byId.get(from)?.type) && CANVAS_GENERATOR_TYPES.includes(byId.get(to)?.type));
            if(generationLinks.length){
                const outgoing = canvasOutgoingIds(connections);
                if(generationLinks.some(({from,to}) => wouldCreateGeneratorCycle(from,to,outgoing))){
                    throw Error('这些连线会使生成节点形成循环，原有连线已保留');
                }
            }
            const targets = new Set(added.map(link => link.to));
            for(const node of nodes){
                if(!targets.has(node.id) || !CANVAS_GENERATOR_TYPES.includes(node.type)) continue;
                orderedSources(node,generatorSources(node));
                if(node.type === 'ltxDirector') ltxSyncConnectedImagesToTimeline(node,{deferRefresh:true});
            }
        },
        appendLinks:links => connections.push(...links),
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
            const ids = new Set(cascade ? computeCascadeOrder(node.id) : [node.id]);
            for(const output of nodes){
                const pending = output._pending?.find(item => ids.has(item.run?.node?.id));
                if(pending) return {run:pending.failed && pending.recoverTaskId ? 'needs_query' : 'pending', output_node_id:output.id};
            }
            if(node.running || [...cascadeContexts.values()].some(ctx => ctx.status === 'running' && ctx.order.some(id => ids.has(id)))) throw Error('节点正在运行');
            if(cascade) return runNodeCascade(node.id, {propagateError:true});
            if(!canvasRunTypes().includes(node.type)) throw Error('请选择生成节点或使用 cascade 运行上游链路');
            return runCanvasGenerate(node.id, {propagateError:true});
        },
        undo(){
            if(!undoStack.length) throw Error('没有可撤销的编辑');
            performUndo();
        },
        refresh:render, save:saveCanvas
    });
})();

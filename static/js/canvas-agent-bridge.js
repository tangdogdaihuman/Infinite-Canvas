/* Canvas editor tool protocol, shared by both native editors. */
(() => {
    'use strict';
    const geometry = {x:'number:-1000000:1000000', y:'number:-1000000:1000000'};
    const createArgs = ['type','fields','x','y'];
    const linkArgs = ['from','to','fromPort','toPort'];
    const mutationArgs = {
        create_node:createArgs, build_graph:['nodes','connections'], update_node:['id','fields'], update_nodes:['updates'],
        arrange_nodes:['ids','scope'], connect_nodes:linkArgs, disconnect_nodes:linkArgs, delete_node:['id'],
        duplicate_node:['id'], run_node:['id','cascade'], use_node_control:['id','control','value'], undo:[]
    };
    function checkKeys(args, keys, allowCanvasId=false){
        if(!args || typeof args !== 'object' || Array.isArray(args)) throw Error('工具参数应为对象');
        const unknown = Object.keys(args).find(key => !(allowCanvasId && key === 'canvasId') && !keys.includes(key));
        if(unknown !== undefined) throw Error(`不支持参数 ${unknown.slice(0,80)}`);
    }
    const tripo = {
        tripoMode:'text|image|multiview', tripoModelVersion:'option', tripoPrompt:'text',
        tripoTexture:'boolean', tripoPbr:'boolean', tripoQuad:'boolean', tripoOrtho:'boolean',
        tripoSmartLowPoly:'boolean', tripoGenerateParts:'boolean', tripoAutofix:'boolean',
        tripoGeometryQuality:'standard|detailed', tripoTextureQuality:'standard|detailed'
    };
    const loop = {
        count:'integer:1:100', mode:'serial|parallel', imageInput:'boolean', showPrompt:'boolean',
        loopStart:'integer:1:9999', imageBatchSize:'integer:1:100', variablePrompt:'text'
    };
    const localMedia = /^\/(?:assets\/|output\/|api\/storage-files\/(?:upload|generated|local)\/)/;
    function mediaUrl(value){
        if(typeof value !== 'string' || !localMedia.test(value) || /[\s<>"'`\\]/.test(value)) return '';
        try {
            const url = new URL(value, location.origin);
            return url.origin === location.origin && localMedia.test(decodeURIComponent(url.pathname)) &&
                !decodeURIComponent(url.pathname).split('/').some(part => part === '..') ? url.pathname : '';
        } catch { return ''; }
    }
    function runMessageForAgent(error){
        let message = String(error?.message || error || '').trim();
        if(message.startsWith('{')){
            try {
                const data = JSON.parse(message);
                message = [data.detail, data.error?.message, data.error, data.message].find(item => typeof item === 'string') || '';
            } catch { message = ''; }
        }
        if(!message || /<\s*(?:!doctype|html|body|head)\b|\b(?:authorization|bearer|api[_ -]?key|access[_ -]?token)\s*[:= ]\s*["']?[\w./+=-]{8,}|\bsk-[\w-]{12,}/i.test(message)){
            return '节点调用失败，请在节点的运行记录中查看详情';
        }
        return message.split(/\r?\n/)[0].slice(0, 240);
    }
    function checkedValue(key, rule, value){
        let valid = false;
        if(rule === 'media'){
            const path = mediaUrl(value);
            if(path) return path;
        } else if(rule === 'text'){
            valid = typeof value === 'string' && value.length <= 32000;
        } else if(rule === 'option'){
            valid = typeof value === 'string' && value.length <= 256 && !/[<>"'`&\\\x00-\x1f]/.test(value);
        } else if(rule === 'boolean'){
            valid = typeof value === 'boolean';
        } else if(rule.includes(':')){
            const [kind, min, max] = rule.split(':');
            valid = Number.isFinite(value) && value >= Number(min) && value <= Number(max) &&
                (kind !== 'integer' || Number.isInteger(value));
        } else {
            valid = rule.split('|').includes(value);
        }
        if(!valid) throw Error(`字段 ${key} 的有效取值为 ${rule}`);
        return value;
    }
    function install(adapter){
        let nextHandle = 1;
        const controls = new Map();
        const handles = new WeakMap();
        const fieldsFor = type => ({...geometry, ...(Object.hasOwn(adapter.types, type) ? adapter.types[type] : {})});
        function clean(type, fields){
            if(!fields || Array.isArray(fields) || typeof fields !== 'object') throw Error('fields 应为对象');
            const rules = fieldsFor(type);
            return Object.fromEntries(Object.entries(fields).map(([key,value]) => {
                if(!Object.hasOwn(rules, key)) throw Error(`节点 ${type} 不支持字段 ${key}`);
                return [key,checkedValue(key, rules[key], value)];
            }));
        }
        function indexNodes(nodes){
            const byId = new Map();
            for(const node of nodes) byId.set(node.id,byId.has(node.id) ? null : node);
            return byId;
        }
        function nodeById(id, byId=indexNodes(adapter.nodes())){
            if(typeof id !== 'string' || !id.trim()) throw Error('请提供节点 ID');
            const node = byId.get(id);
            if(node === null) throw Error('画布中有多个相同 ID 的节点，无法确定目标');
            if(!node) throw Error('画布中没有这个节点');
            return node;
        }
        function prepareCreate(args, origin){
            if(typeof args?.type !== 'string' || !Object.hasOwn(adapter.types, args.type)) throw Error('此画布不支持该节点类型');
            const fields = clean(args.type, args.fields === undefined ? {} : args.fields);
            const x = checkedValue('x', geometry.x, args.x === undefined ? fields.x ?? origin.x : args.x);
            const y = checkedValue('y', geometry.y, args.y === undefined ? fields.y ?? origin.y : args.y);
            delete fields.x;
            delete fields.y;
            return {type:args.type, x, y, fields};
        }
        function buildGraph({nodes:specs=[], connections:edges=[]}){
            if(!Array.isArray(specs) || specs.length > 100 || !Array.isArray(edges) || edges.length > 200 || !(specs.length || edges.length)){
                throw Error('请提供要新建的节点或连线，每批最多 100 个节点、200 条连线');
            }
            const liveNodes = adapter.nodes();
            const existing = indexNodes(liveNodes);
            const newIds = new Set();
            const refs = new Map();
            const origin = adapter.center();
            let nextX = origin.x, nextY = origin.y, rowHeight = 0;
            for(const [index,spec] of specs.entries()){
                try {
                    checkKeys(spec,['ref',...createArgs]);
                    const ref = spec?.ref;
                    if(typeof ref !== 'string' || !ref.trim() || ref.length > 80 || refs.has(ref) || existing.has(ref)){
                        throw Error('ref 需要 1 至 80 个字符，且不能与已有节点 ID 或本批其他 ref 重名');
                    }
                    const {type,x,y,fields} = prepareCreate(spec, {x:nextX,y:nextY});
                    const node = adapter.makeNode(type,x,y,fields);
                    if(existing.has(node.id) || newIds.has(node.id)) throw Error('新节点 ID 有冲突，请重试');
                    newIds.add(node.id);
                    refs.set(ref,node);
                    const {width,height} = adapter.size(node);
                    nextX += width + 100;
                    rowHeight = Math.max(rowHeight,height);
                    if((index + 1) % 4 === 0){ nextX = origin.x; nextY += rowHeight + 80; rowHeight = 0; }
                } catch(error){ throw Error(`nodes[${index}]：${error.message}`); }
            }
            const requested = edges.map((edge,index) => {
                try { checkKeys(edge,['from','to']); }
                catch(error){ throw Error(`connections[${index}]：${error.message}`); }
                if(existing.get(edge.from) === null || existing.get(edge.to) === null){
                    throw Error(`connections[${index}] 引用了重复的节点 ID，无法确定目标`);
                }
                const from = (refs.get(edge?.from) || existing.get(edge?.from))?.id;
                const to = (refs.get(edge?.to) || existing.get(edge?.to))?.id;
                if(!from || !to || from === to) throw Error(`connections[${index}] 需要不同的有效节点 ID 或 ref`);
                return {from,to};
            });
            const created = [...refs.values()];
            // Connection rules may also populate an output, enable a loop input or resize its node.
            // Run them synchronously on copies before publishing any changes or touching undo history.
            const targets = new Set(requested.map(link => link.to));
            const drafts = liveNodes.map(node => targets.has(node.id) ? {...node} : node);
            const links = adapter.connections().slice();
            const originalCount = links.length;
            adapter.withDraftGraph([...drafts,...created],links, () => {
                for(const [index,{from,to}] of requested.entries()){
                    if(links.some(link => adapter.buildLinkMatches(link,from,to))) continue;
                    if(!adapter.addDraftLink(from,to)) throw Error(`connections[${index}]：编辑器不支持这两个节点的连线`);
                }
                if(adapter.finishDraftLinks) adapter.finishDraftLinks(links.slice(originalCount));
            });
            const appended = links.slice(originalCount);
            if(created.length || appended.length){
                adapter.beforeEdit();
                for(const [index,draft] of drafts.entries()){
                    const live = liveNodes[index];
                    if(live === draft) continue;
                    for(const key of Object.keys(live)) if(!Object.hasOwn(draft,key)) delete live[key];
                    Object.assign(live,draft);
                }
                liveNodes.push(...created);
                adapter.appendLinks(appended);
            }
            return {created:created.length, connected:appended.length, nodes:[...refs].map(([ref,{id}]) => ({ref,id})),
                node_ids:created.map(node => node.id), requested};
        }
        function prepareUpdate(change, byId){
            const node = nodeById(change?.id,byId);
            const fields = clean(node.type || adapter.defaultType, change.fields);
            if(!Object.keys(fields).length) throw Error('请提供要修改的字段');
            return {node,fields};
        }
        function applyUpdates(changes){
            adapter.beforeEdit();
            // Group movement carries its members. Apply explicit member coordinates last.
            if(changes.length > 1) changes.sort((a,b) => Number(adapter.isGroup(b.node)) - Number(adapter.isGroup(a.node)));
            if(adapter.updateMany) adapter.updateMany(changes);
            else for(const {node,fields} of changes) adapter.update(node, fields);
        }
        function controlLabel(el){
            const label = el.getAttribute('aria-label') || el.title || el.labels?.[0]?.innerText ||
                (el.tagName === 'BUTTON' ? el.innerText || el.querySelector('[data-lucide]')?.dataset.lucide : '') ||
                el.placeholder || el.name || (el.type === 'button' ? el.value : '') ||
                [...el.attributes].find(a => a.name.startsWith('data-'))?.name.slice(5) || el.type;
            return String(label).trim().slice(0, 160);
        }
        function controlType(el){
            if(!el.isConnected || el.matches(':disabled,[readonly]') ||
                el.closest('[hidden],[inert],[aria-hidden="true"]') || !el.getClientRects().length) return '';
            const style = getComputedStyle(el);
            if(style.visibility !== 'visible' || Number(style.opacity) === 0) return '';
            const sensitive = [el.name, el.id, el.autocomplete, el.placeholder, el.getAttribute('aria-label'), el.title, controlLabel(el)].join(' ');
            if(/password|passphrase|api[\s_-]*key|secret|access[\s_-]*token|密码|密钥|令牌/i.test(sensitive)) return '';
            if(el.tagName === 'BUTTON') return 'button';
            if(el.tagName === 'SELECT') return el.multiple ? '' : 'select';
            if(el.tagName === 'TEXTAREA') return 'textarea';
            if(el.tagName !== 'INPUT') return '';
            return ['button','text','search','number','range','color','checkbox','radio','date','time'].includes(el.type) ? el.type : '';
        }
        function listControls(node, args){
            const root = adapter.element(node);
            if(!root) throw Error('节点当前尚未渲染');
            for(const [key,item] of controls){
                if(!item.el.isConnected || item.canvasId !== adapter.canvas()?.id) controls.delete(key);
            }
            const all = [...root.querySelectorAll('button,select,input,textarea')].filter(el => controlType(el));
            const offset = Math.max(0, Math.floor(Number(args.offset) || 0));
            const limit = Math.max(1, Math.min(80, Math.floor(Number(args.limit) || 40)));
            const page = all.slice(offset, offset + limit).map(el => {
                const type = controlType(el);
                const control = handles.get(el) || 'control-' + nextHandle++;
                handles.set(el, control);
                const label = controlLabel(el);
                controls.set(control, {el, root, nodeId:node.id, canvasId:adapter.canvas().id, type, label});
                const info = {control, type, label};
                if(type === 'checkbox' || type === 'radio') info.value = el.checked;
                else if(type !== 'button') info.value = String(el.value).slice(0, 1000);
                if(type === 'select') info.options = [...el.options].filter(o => !o.disabled && !o.parentElement?.disabled)
                    .map(o => ({value:o.value, label:o.label})).slice(0, 160);
                if(type === 'number' || type === 'range') Object.assign(info, {min:el.min, max:el.max, step:el.step});
                return info;
            });
            return {id:node.id, total:all.length, offset, next_offset:offset+page.length < all.length ? offset+page.length : null, controls:page};
        }
        function useControl(node, args){
            const item = controls.get(args.control);
            if(!item || item.nodeId !== node.id || item.canvasId !== adapter.canvas()?.id ||
                adapter.element(node) !== item.root || !item.root.contains(item.el) ||
                controlType(item.el) !== item.type || controlLabel(item.el) !== item.label){
                throw Error('控件已更新，请重新调用 list_node_controls');
            }
            const {el,type} = item, value = args.value;
            if(type === 'button'){
                if(value !== undefined) throw Error('按钮无需 value');
                el.click();
                return 'button';
            }
            if(type === 'checkbox' || type === 'radio'){
                if(typeof value !== 'boolean' || (type === 'radio' && !value)) throw Error('请提供有效的选择状态');
                if(el.checked !== value) el.click();
                return type;
            }
            if(typeof value !== 'string' && !Number.isFinite(value)) throw Error('请输入文本或数值');
            const next = String(value);
            if(next.length > 32000 || (el.maxLength >= 0 && next.length > el.maxLength)) throw Error('输入过长');
            if(type === 'select' && ![...el.options].some(o => o.value === next && !o.disabled && !o.parentElement?.disabled)) throw Error('选项不可用');
            const old = el.value;
            el.value = next;
            if(!el.checkValidity() || ((type === 'number' || type === 'range') && (!next.trim() || el.valueAsNumber !== Number(next)))){
                el.value = old;
                throw Error('输入超出了控件的有效范围');
            }
            el.dispatchEvent(new Event('input', {bubbles:true}));
            if(el.isConnected) el.dispatchEvent(new Event('change', {bubbles:true}));
            return type;
        }
        function summary(node, detail=false){
            const result = {id:node.id, type:node.type || adapter.defaultType, x:node.x, y:node.y};
            if(adapter.size) result.bounds = adapter.size(node);
            if(adapter.isGroup(node) && Array.isArray(node.items)){
                result.member_count = node.items.length;
                result.member_ids = node.items.slice(0, detail ? 80 : 20);
            }
            if(node.running || node.pending) result.running = true;
            if(node.runStatus) result.runStatus = String(node.runStatus).slice(0, 80);
            if(node.runError) result.runError = runMessageForAgent(node.runError);
            const values = adapter.values(node, detail);
            const shortFields = ['title','text','promptDraftText','name','url'];
            const fields = detail ? new Set([...shortFields, ...Object.keys(fieldsFor(result.type)), 'runPrompt','outputText']) : shortFields;
            for(const field of fields){
                const value = values[field];
                if(field === 'url'){
                    if(mediaUrl(value)) result.url = mediaUrl(value);
                } else if(typeof value === 'string'){
                    const limit = detail ? (field === 'outputText' ? 4000 : 2000) : 100;
                    result[field] = value.slice(0,limit);
                    if(detail && value.length > limit) (result.truncated_fields ||= []).push(field);
                }
                else if(typeof value === 'boolean' || Number.isFinite(value)) result[field] = value;
            }
            if(detail){
                const media = [node.tripoResult?.model, node.tripoResult?.preview];
                for(const collection of [node.images, node.generatedOutputs]){
                    if(Array.isArray(collection)) media.push(...collection.slice(-20).map(item => item?.url || item));
                }
                result.media = [...new Set(media.map(mediaUrl).filter(Boolean))];
                result.editableFields = fieldsFor(result.type);
            }
            return result;
        }
        function locationInfo(){
            const current = adapter.canvas();
            if(!current?.id) throw Error('请先打开画布');
            return {id:current.id, kind:adapter.kind};
        }
        function pageRange({offset=0,limit=40}){
            if(!Number.isSafeInteger(offset) || offset < 0 || !Number.isInteger(limit) || limit < 1 || limit > 100){
                throw Error('offset 需要是非负整数，limit 需要是 1 至 100 的整数');
            }
            return {offset,limit};
        }
        function overview({includeTypes=true}={}){
            const all = adapter.nodes();
            const selected = adapter.selected();
            const result = {
                ...locationInfo(), title:adapter.canvas().title, totalNodes:all.length, totalConnections:adapter.connections().length,
                selected:selected.slice(0,32), selected_count:selected.length,
                ...(adapter.viewport ? {viewport:adapter.viewport()} : {}),
                node_types:Object.keys(adapter.types)
            };
            if(includeTypes){
                const preferred = new Set(selected.slice(0,8));
                const preview = preferred.size ? [...all.filter(node => preferred.has(node.id)), ...all.slice(0,8).filter(node => !preferred.has(node.id))].slice(0,8) : all.slice(0,8);
                Object.assign(result,{types:adapter.types, commonFields:geometry, ports:{fromPort:'out',toPort:'in'},
                    nodes:preview.map(node => summary(node))});
            }
            return result;
        }
        function textFields(type){
            const fields = Object.entries(fieldsFor(type)).filter(([,rule]) => rule === 'text').map(([key]) => key);
            return new Set(['title','name','text','promptDraftText','outputText','runPrompt',...fields]);
        }
        function readText(node,field,offset=0){
            if(!textFields(node.type || adapter.defaultType).has(field)) throw Error('请选择节点公开的文本字段');
            const value = adapter.values(node,false)[field];
            if(typeof value !== 'string') throw Error('此节点没有该文本字段');
            if(!Number.isSafeInteger(offset) || offset < 0 || offset > value.length) throw Error('text_offset 超出文本范围');
            let end = Math.min(offset+3000,value.length);
            if(end < value.length && /[\uD800-\uDBFF]/.test(value[end-1]) && /[\uDC00-\uDFFF]/.test(value[end])) end--;
            return {node_id:node.id,field,text_offset:offset,text:value.slice(offset,end),
                total_length:value.length,next_text_offset:end < value.length ? end : null};
        }
        function describe(args={}){
            const info = locationInfo();
            if(args.id !== undefined){
                const node = nodeById(args.id);
                if(args.field !== undefined) return {...info,...readText(node,args.field,args.text_offset)};
                if(args.text_offset !== undefined) throw Error('读取后续文本需要指定 field');
                return {...info,node:summary(node,true)};
            }
            if(args.field !== undefined || args.text_offset !== undefined) throw Error('读取特定字段需要提供节点 ID 和 field');
            const {offset,limit} = pageRange(args);
            const {query='',type,group_id,selected_only=false} = args;
            if(typeof query !== 'string' || query.length > 256 || typeof selected_only !== 'boolean' || (type !== undefined && typeof type !== 'string')){
                throw Error('请提供有效的查询条件');
            }
            const term = query.trim().toLowerCase();
            let members;
            if(group_id !== undefined){
                const group = nodeById(group_id);
                if(!adapter.isGroup(group)) throw Error('group_id 必须是分组节点 ID');
                members = new Set(group.items || []);
            }
            const selected = selected_only ? new Set(adapter.selected()) : null;
            const all = adapter.nodes();
            const page = [];
            let count = 0;
            for(const node of all){
                const nodeType = node.type || adapter.defaultType;
                if((type && type !== nodeType) || (members && !members.has(node.id)) || (selected && !selected.has(node.id))) continue;
                let match;
                if(term && ![node.id,nodeType].some(value => String(value || '').toLowerCase().includes(term))){
                    const values = adapter.values(node,false);
                    for(const field of textFields(nodeType)){
                        if(typeof values[field] !== 'string') continue;
                        const index = values[field].toLowerCase().indexOf(term);
                        if(index < 0) continue;
                        match = {field,excerpt:values[field].slice(Math.max(0,index-36),index+term.length+36)};
                        break;
                    }
                    if(!match) continue;
                }
                if(count >= offset && page.length < limit) page.push({...summary(node), ...(match ? {match} : {})});
                count++;
            }
            return {...info, totalNodes:all.length, matchedNodes:count, offset, next_offset:offset+page.length < count ? offset+page.length : null,
                nodes:page, ...(type && Object.hasOwn(adapter.types,type) ? {editableFields:fieldsFor(type)} : {}),
                ...(adapter.viewport ? {viewport:adapter.viewport()} : {})};
        }
        function listConnections(args){
            const {offset,limit} = pageRange(args);
            const {node_id,direction='both'} = args;
            if(!['both','incoming','outgoing'].includes(direction) || (direction !== 'both' && node_id === undefined)) throw Error('按方向筛选连线需要指定节点和有效的 direction');
            if(node_id !== undefined) nodeById(node_id);
            const all = adapter.connections();
            const matches = node_id === undefined ? all : all.filter(link =>
                (direction !== 'incoming' && link.from === node_id) || (direction !== 'outgoing' && link.to === node_id));
            const connections = matches.slice(offset,offset+limit).map(({from,to,kind}) => ({from,to,...(kind ? {kind} : {})}));
            const next = offset+connections.length;
            return {...locationInfo(), totalConnections:all.length, matchedConnections:matches.length, offset,
                next_offset:next < matches.length ? next : null, connections};
        }
        async function execute(name, args={}){
            if(Object.hasOwn(mutationArgs,name)) checkKeys(args,mutationArgs[name],true);
            const id = adapter.canvas()?.id;
            if(!id || (args.canvasId !== undefined && args.canvasId !== id)) throw Error('当前画布已经切换，请重新读取画布');
            if(name === 'inspect_canvas') return describe(args);
            if(name === 'list_connections') return listConnections(args);
            if(name === 'list_node_controls') return listControls(nodeById(args.id), args);
            if(name === 'use_node_control'){
                const type = useControl(nodeById(args.id), args);
                if(type !== 'button'){
                    if(adapter.canvas()?.id !== id || !await adapter.save() || adapter.canvas()?.id !== id) throw Error('控件已修改，请检查当前画布的保存状态');
                }
                return {ok:true, canvasId:id, action:name, status:type === 'button' ? 'dispatched' : 'saved', id:args.id};
            }
            let affected;
            let updatedIds;
            let built;
            let runReceipt;
            switch(name){
                case 'create_node': {
                    const {type,x,y,fields} = prepareCreate(args,adapter.center());
                    affected = adapter.create(type, x, y);
                    adapter.update(affected, fields);
                    break;
                }
                case 'build_graph':
                    built = buildGraph(args);
                    break;
                case 'update_node': {
                    const change = prepareUpdate(args);
                    affected = change.node;
                    applyUpdates([change]);
                    break;
                }
                case 'update_nodes': {
                    if(!Array.isArray(args.updates) || !args.updates.length || args.updates.length > 150) throw Error('updates 应包含 1 至 150 个节点');
                    const seen = new Set();
                    const byId = indexNodes(adapter.nodes());
                    const changes = args.updates.map((change,index) => {
                        try {
                            checkKeys(change,mutationArgs.update_node);
                            const prepared = prepareUpdate(change,byId);
                            if(seen.has(prepared.node.id)) throw Error('同一批中节点 ID 不可重复');
                            seen.add(prepared.node.id);
                            return prepared;
                        } catch(error){
                            throw Error(`updates[${index}]：${error.message}`);
                        }
                    });
                    updatedIds = changes.map(({node}) => node.id);
                    applyUpdates(changes);
                    break;
                }
                case 'arrange_nodes': {
                    if(args.scope !== undefined && args.scope !== 'all' && args.scope !== 'selected'){
                        throw Error('请选择 all 或 selected 排版范围');
                    }
                    let requested;
                    if(args.ids !== undefined){
                        if(args.scope !== undefined) throw Error('请只提供 scope 或 ids 中的一项');
                        if(!Array.isArray(args.ids) || args.ids.length < 2 || args.ids.length > 150 ||
                            new Set(args.ids).size !== args.ids.length){
                            throw Error('请指定 2 至 150 个不重复的节点 ID');
                        }
                        requested = args.ids;
                    } else {
                        requested = args.scope === 'all' ? adapter.nodes().map(node => node.id) : adapter.selected();
                    }
                    const byId = indexNodes(adapter.nodes());
                    for(const nodeId of requested) nodeById(nodeId,byId);
                    const layout = adapter.arrangeAtoms(requested);
                    if(layout.ids.length < 2) throw Error('请指定或选中至少两个独立节点或分组');
                    adapter.beforeEdit();
                    adapter.arrange(layout);
                    updatedIds = layout.ids;
                    break;
                }
                case 'connect_nodes':
                case 'disconnect_nodes': {
                    const from = nodeById(args.from), to = nodeById(args.to);
                    if(from === to || (args.fromPort !== undefined && args.fromPort !== 'out') ||
                        (args.toPort !== undefined && args.toPort !== 'in')) throw Error('连线需要两个不同节点的输出和输入端口');
                    if(name === 'connect_nodes') adapter.connect(from, to);
                    else adapter.disconnect(from, to);
                    break;
                }
                case 'delete_node':
                    adapter.remove(nodeById(args.id));
                    break;
                case 'duplicate_node':
                    affected = adapter.duplicate(nodeById(args.id));
                    break;
                case 'run_node':
                    if(args.cascade !== undefined && typeof args.cascade !== 'boolean') throw Error('cascade 应为布尔值');
                    affected = nodeById(args.id);
                    try {
                        const receipt = await adapter.run(affected, args.cascade === true);
                        runReceipt = receipt?.run ? receipt : {run:'completed'};
                    } catch(error){
                        if(!error?.canvasRunReceipt) throw new Error(runMessageForAgent(error));
                        runReceipt = error.canvasRunReceipt;
                    }
                    break;
                case 'undo':
                    adapter.undo();
                    break;
                default: throw Error('未知画布工具');
            }
            if(adapter.canvas()?.id !== id) throw Error('操作期间切换了画布，请重新读取画布');
            if(!built || built.created || built.connected){
                if(!runReceipt) adapter.refresh();
                const saved = await adapter.save();
                if(!saved) throw Error('画布保存失败，修改可能仍在当前页面。请检查连接后保存。');
            }
            if(adapter.canvas()?.id !== id) throw Error('画布已经切换，请重新读取画布');
            if(built){
                const {requested,...receipt} = built;
                const liveIds = new Set(adapter.nodes().map(node => node.id));
                const links = adapter.connections();
                if(built.node_ids.some(nodeId => !liveIds.has(nodeId)) ||
                    requested.some(({from,to}) => !links.some(link => adapter.buildLinkMatches(link,from,to)))){
                    throw Error('保存时节点或连线已变更，请重新读取画布核对结果');
                }
                return {ok:true, canvasId:id, action:name, ...receipt};
            }
            if(updatedIds){
                const liveIds = new Set(adapter.nodes().map(node => node.id));
                if(updatedIds.some(nodeId => !liveIds.has(nodeId))) throw Error('保存时部分节点已被移除，请重新读取画布核对结果');
                return {ok:true, canvasId:id, action:name, updated:updatedIds.length, node_ids:updatedIds};
            }
            const live = affected && adapter.nodes().find(node => node.id === affected.id);
            if(affected && !live) throw Error('保存时节点已被移除，请重新读取画布核对结果');
            if(runReceipt?.output_node_id && !adapter.nodes().some(node => node.id === runReceipt.output_node_id)){
                throw Error('保存时生成结果节点已被移除，请重新读取画布核对结果');
            }
            return {ok:true, canvasId:id, action:name, ...runReceipt, ...(live ? {node:summary(live,true)} : {})};
        }
        window.CanvasAgentEditor = {canvasId:() => adapter.canvas()?.id || '', describe, overview, execute};
    }
    window.CanvasAgentBridge = {install, tripo, loop};
})();

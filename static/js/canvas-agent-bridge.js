/* Canvas editor tool protocol, shared by both native editors. */
(() => {
    'use strict';
    const geometry = {x:'number:-1000000:1000000', y:'number:-1000000:1000000'};
    const tripo = {
        tripoMode:'text|image|multiview', tripoModelVersion:'option', tripoPrompt:'text',
        tripoTexture:'boolean', tripoPbr:'boolean', tripoQuad:'boolean', tripoOrtho:'boolean',
        tripoSmartLowPoly:'boolean', tripoGenerateParts:'boolean', tripoAutofix:'boolean',
        tripoGeometryQuality:'standard|detailed', tripoTextureQuality:'standard|detailed'
    };
    const loop = {
        count:'integer:1:100', mode:'serial|parallel', imageInput:'boolean', showPrompt:'boolean',
        loopStart:'integer:1:10000', imageBatchSize:'integer:1:100', variablePrompt:'text'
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
        function nodeById(id){
            const node = adapter.nodes().find(item => item.id === id);
            if(!node) throw Error('画布中没有这个节点');
            return node;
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
            return {id:node.id, total:all.length, offset, controls:page};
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
            if(node.running || node.pending) result.running = true;
            if(node.runStatus) result.runStatus = String(node.runStatus).slice(0, 80);
            if(node.runError) result.runError = String(node.runError).slice(0, 300);
            const values = adapter.values(node);
            const fields = detail ? Object.keys(fieldsFor(result.type)) : ['title','text','promptDraftText','name','url'];
            for(const field of fields){
                const value = values[field];
                if(field === 'url'){
                    if(mediaUrl(value)) result.url = mediaUrl(value);
                } else if(typeof value === 'string') result[field] = value.slice(0, detail ? 2000 : 100);
                else if(typeof value === 'boolean' || Number.isFinite(value)) result[field] = value;
            }
            if(detail){
                if(typeof node.outputText === 'string') result.outputText = node.outputText.slice(0, 4000);
                const media = [node.tripoResult?.model, node.tripoResult?.preview];
                for(const collection of [node.images, node.generatedOutputs]){
                    if(Array.isArray(collection)) media.push(...collection.slice(-20).map(item => item?.url || item));
                }
                result.media = [...new Set(media.map(mediaUrl).filter(Boolean))];
                result.editableFields = fieldsFor(result.type);
            }
            return result;
        }
        function describe({id,offset=0,limit=40}={}){
            const current = adapter.canvas();
            if(!current?.id) throw Error('请先打开画布');
            if(id) return {id:current.id, kind:adapter.kind, node:summary(nodeById(id), true)};
            const all = adapter.nodes();
            const start = Math.max(0, Math.floor(Number(offset) || 0));
            const page = all.slice(start, start + Math.max(1, Math.min(100, Math.floor(Number(limit) || 40))));
            const visible = new Set(page.map(node => node.id));
            const links = adapter.connections().filter(link => visible.has(link.from) || visible.has(link.to));
            return {
                id:current.id, title:current.title, kind:adapter.kind, selected:adapter.selected(),
                types:adapter.types, commonFields:geometry, ports:{fromPort:'out', toPort:'in'},
                inspectOptions:'id: read one node; offset/limit: page nodes. Use list_node_controls to inspect native controls.',
                totalNodes:all.length, offset:start, nodes:page.map(node => summary(node)),
                totalConnections:adapter.connections().length,
                connections:links.slice(0, 200).map(({from,to,kind}) => ({from,to,kind})),
            };
        }
        async function execute(name, args={}){
            const id = adapter.canvas()?.id;
            if(!id || (args.canvasId && args.canvasId !== id)) throw Error('当前画布已经切换，请重新读取画布');
            if(name === 'inspect_canvas') return describe(args);
            if(name === 'list_node_controls') return listControls(nodeById(args.id), args);
            if(name === 'use_node_control'){
                const type = useControl(nodeById(args.id), args);
                if(type !== 'button'){
                    if(adapter.canvas()?.id !== id || !await adapter.save()) throw Error('控件已修改，请检查当前画布的保存状态');
                }
                return {ok:true, canvasId:id, action:name, status:type === 'button' ? 'dispatched' : 'saved', id:args.id};
            }
            let affected;
            let run = false;
            switch(name){
                case 'create_node': {
                    if(!Object.hasOwn(adapter.types, args.type)) throw Error('此画布不支持该节点类型');
                    const fields = clean(args.type, args.fields ?? {});
                    const origin = adapter.center();
                    const x = checkedValue('x', geometry.x, args.x ?? fields.x ?? origin.x);
                    const y = checkedValue('y', geometry.y, args.y ?? fields.y ?? origin.y);
                    delete fields.x;
                    delete fields.y;
                    affected = adapter.create(args.type, x, y);
                    adapter.update(affected, fields);
                    break;
                }
                case 'update_node': {
                    affected = nodeById(args.id);
                    const fields = clean(affected.type || adapter.defaultType, args.fields);
                    if(!Object.keys(fields).length) throw Error('请提供要修改的字段');
                    adapter.beforeEdit();
                    adapter.update(affected, fields);
                    break;
                }
                case 'connect_nodes':
                case 'disconnect_nodes': {
                    const from = nodeById(args.from), to = nodeById(args.to);
                    if(from === to || (args.fromPort && args.fromPort !== 'out') || (args.toPort && args.toPort !== 'in')) throw Error('连线需要两个不同节点的输出和输入端口');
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
                    affected = nodeById(args.id);
                    await adapter.run(affected, args.cascade === true);
                    run = true;
                    break;
                case 'undo':
                    adapter.undo();
                    break;
                default: throw Error('未知画布工具');
            }
            if(adapter.canvas()?.id !== id) throw Error('操作期间切换了画布，请重新读取画布');
            if(!run) adapter.refresh();
            const saved = await adapter.save();
            if(!saved) throw Error('画布保存失败，修改可能仍在当前页面。请检查连接后保存。');
            if(adapter.canvas()?.id !== id) throw Error('画布已经切换，请重新读取画布');
            const live = affected && adapter.nodes().find(node => node.id === affected.id);
            return {ok:true, canvasId:id, action:name, ...(run ? {run:'invoked'} : {}), ...(live ? {node:summary(live,true)} : {})};
        }
        window.CanvasAgentEditor = {describe, execute};
    }
    window.CanvasAgentBridge = {install, tripo, loop};
})();

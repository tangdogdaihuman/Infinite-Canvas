/* Shared side panel for the two native editors. Keys and messages stay in this page's memory. */
(() => {
    'use strict';
    const panel = document.createElement('aside');
    panel.id = 'canvasAgentPanel';
    panel.setAttribute('aria-label', '画布助手');
    panel.innerHTML = `
        <header class="ca-heading"><div class="ca-mark" aria-hidden="true">✦</div><strong>画布助手</strong>
            <button type="button" data-config aria-label="连接设置" title="连接设置">⚙</button>
            <button type="button" data-close aria-label="收起助手" title="收起助手">×</button></header>
        <form class="ca-config" hidden>
            <label>模型平台<select name="provider"><option value="@custom">自定义 · OpenAI 兼容</option></select></label>
            <label data-endpoint>API Base URL<input name="endpoint" type="url" value="https://api.openai.com/v1" autocomplete="off" spellcheck="false"></label>
            <label>模型名称<input name="model" required list="canvasAgentModels" placeholder="平台提供的模型 ID" spellcheck="false"></label>
            <datalist id="canvasAgentModels"></datalist>
            <label>API Key<input name="credential" type="password" autocomplete="off" spellcheck="false" placeholder="仅本页使用"></label>
            <button type="submit">使用此连接</button>
        </form>
        <div class="ca-messages" role="log" aria-live="polite"><div class="ca-empty">
            <h2>在画布上做什么？</h2><p>描述你的想法，助手会直接编辑当前画布。</p>
            <button type="button" data-example="概括当前画布的节点和连接。">梳理当前画布 <span>↗</span></button>
            <button type="button" data-example="创建一个提示词节点，写一段关于雨夜街景的提示词。">创建提示词节点 <span>↗</span></button>
        </div></div>
        <div class="ca-status" role="status"></div>
        <form class="ca-compose"><textarea rows="2" maxlength="20000" aria-label="画布指令" placeholder="输入画布指令…"></textarea>
            <div class="ca-actions"><button type="button" data-model title="连接设置">配置模型</button>
            <button type="button" data-stop hidden>停止</button>
            <button type="submit" class="ca-send" title="发送指令" aria-label="发送指令">↑</button></div>
        </form>`;
    const toggle = document.createElement('button');
    toggle.id = 'canvasAgentToggle';
    toggle.type = 'button';
    toggle.textContent = '✦  画布助手';
    toggle.setAttribute('aria-controls', panel.id);
    document.body.append(toggle, panel);

    const find = selector => panel.querySelector(selector);
    const config = find('.ca-config');
    const { provider, endpoint, model, credential } = config.elements;
    const compose = find('.ca-compose');
    const prompt = find('textarea');
    const log = find('.ca-messages');
    const status = find('.ca-status');
    const stop = find('[data-stop]');
    const providers = new Map();
    let active = null;
    let history = [];
    let conversationCanvas = '';
    let chosenProvider = false;
    let configured = false;

    function showPanel(open) {
        panel.hidden = !open;
        toggle.hidden = open;
        document.body.classList.toggle('canvas-agent-open', open);
        toggle.setAttribute('aria-expanded', String(open));
        requestAnimationFrame(() => window.dispatchEvent(new Event('resize')));
    }

    function showConfig(open) {
        config.hidden = !open;
        find('[data-config]').setAttribute('aria-expanded', String(open));
        if (open) provider.focus();
    }

    function selectProvider() {
        const saved = providers.get(provider.value);
        find('[data-endpoint]').hidden = !!saved;
        endpoint.disabled = !!saved;
        credential.value = '';
        credential.required = !saved || !saved.has_key;
        credential.placeholder = saved?.has_key ? '已配置密钥，可留空' : '仅本页使用';
        const options = (saved?.chat_models || []).map(name => new Option(name, name));
        find('datalist').replaceChildren(...options);
        model.value = saved?.chat_models?.[0] || '';
        configured = false;
        find('[data-model]').textContent = '配置模型';
    }

    async function loadProviders() {
        try {
            const response = await fetch('/api/providers');
            if (!response.ok) return;
            const data = await response.json();
            for (const entry of data.providers || []) {
                if (entry.enabled === false || !['openai','apimart','volcengine'].includes(entry.protocol || 'openai')) continue;
                providers.set(entry.id, entry);
                provider.add(new Option(entry.name || entry.id, entry.id));
            }
            const preferred = [...providers.values()].filter(p => p.has_key && p.chat_models?.length)
                .sort((a,b) => Number(!!b.primary) - Number(!!a.primary))[0];
            if (!chosenProvider && !configured && preferred) {
                provider.value = preferred.id;
                selectProvider();
                configured = true;
                find('[data-model]').textContent = model.value;
            }
        } catch { /* Manual connections also work without a saved platform. */ }
    }

    function addMessage(kind, content) {
        find('.ca-empty')?.remove();
        const line = document.createElement('div');
        line.className = 'ca-message ca-' + kind;
        line.textContent = content;
        log.append(line);
        log.scrollTop = log.scrollHeight;
        return line;
    }

    const toolLabels = {
        inspect_canvas:'读取画布', create_node:'创建节点', update_node:'修改节点', connect_nodes:'连接节点',
        disconnect_nodes:'断开连线', delete_node:'移除节点', duplicate_node:'复制节点', run_node:'运行节点',
        undo:'撤销编辑', list_assets:'查询素材库', list_workflows:'查询工作流', list_models:'查询模型', save_asset:'保存素材',
        list_node_controls:'查看节点控件', use_node_control:'操作节点控件'
    };

    async function localJson(path, options = {}) {
        const response = await fetch(path, options);
        const data = await response.json();
        if (!response.ok) throw new Error(typeof data.detail === 'string' ? data.detail : '请求失败 HTTP ' + response.status);
        return data;
    }

    async function execute(name, args, id, signal) {
        if (!Object.hasOwn(toolLabels, name)) throw new Error('编辑器没有此工具');
        if (!args || Array.isArray(args) || typeof args !== 'object') throw new Error('工具参数格式错误');
        if (name === 'list_models') {
            const data = await localJson('/api/providers', {signal});
            return data.providers.filter(p => p.enabled !== false).map(p => ({
                id:p.id, name:p.name, image_models:p.image_models, video_models:p.video_models, chat_models:p.chat_models
            }));
        }
        if (name === 'list_workflows') {
            const data = await localJson('/api/workflows', {signal});
            const query = String(args.query || '').toLowerCase();
            return data.workflows.filter(w => (w.name + ' ' + w.title).toLowerCase().includes(query));
        }
        if (name === 'list_assets') {
            const {library} = await localJson('/api/asset-library', {signal});
            const categories = [], matches = [];
            const query = String(args.query || '').toLowerCase();
            for (const lib of library.libraries || []) {
                for (const cat of lib.categories || []) {
                    categories.push({library_id:lib.id, category_id:cat.id, name:cat.name});
                    for (const item of cat.items || []) {
                        if ((cat.name + ' ' + item.name).toLowerCase().includes(query))
                            matches.push({name:item.name, kind:item.kind, url:item.url, category:cat.name});
                    }
                }
            }
            const offset = Math.max(0, Number(args.offset) || 0);
            return {categories, total:matches.length, items:matches.slice(offset, offset + 40)};
        }
        if (name === 'save_asset') {
            const {url, name:assetName, library_id, category_id} = args;
            const {item} = await localJson('/api/asset-library/items', {
                method:'POST', headers:{'Content-Type':'application/json'},
                body:JSON.stringify({url, name:assetName, library_id, category_id}), signal
            });
            return {id:item.id, name:item.name, url:item.url};
        }
        return window.CanvasAgentEditor.execute(name, {...args, canvasId:id});
    }

    function setBusy(busy) {
        stop.hidden = !busy;
        find('.ca-send').hidden = busy;
        for (const control of config.elements) control.disabled = busy;
        endpoint.disabled = busy || provider.value !== '@custom';
        find('[data-model]').disabled = busy;
        find('[data-config]').disabled = busy;
        prompt.readOnly = busy;
    }

    function waitForTool(operation, signal) {
        // A generation already submitted to its provider may finish after the user stops the chat.
        return new Promise((resolve, reject) => {
            const cancel = () => reject(new DOMException('已停止', 'AbortError'));
            signal.addEventListener('abort', cancel, {once:true});
            operation.then(resolve, reject).finally(() => signal.removeEventListener('abort', cancel));
            if (signal.aborted) cancel();
        });
    }

    async function send() {
        const input = prompt.value.trim();
        if (!input || active) return;
        const editor = window.CanvasAgentEditor;
        let state;
        try { state = editor?.describe(); }
        catch (error) { status.textContent = error.message; return; }
        if (!state?.id) { status.textContent = '请先打开一个画布。'; return; }
        if (!configured || !config.checkValidity()) {
            chosenProvider = true;
            showConfig(true);
            config.reportValidity();
            status.textContent = '请先选择模型连接。指令已保留。';
            return;
        }
        if (conversationCanvas && state.id !== conversationCanvas) { history = []; log.replaceChildren(); }
        conversationCanvas = state.id;
        const controller = new AbortController();
        active = controller;
        setBusy(true);
        showConfig(false);
        prompt.value = '';
        addMessage('user', input);
        const trace = [];
        const messages = [...history, {role:'user', content:input}];
        const latest = () => {
            if (controller.signal.aborted) throw new DOMException('已停止', 'AbortError');
            const current = editor.describe();
            if (current.id !== state.id) throw new Error('当前画布已切换，指令已停止。');
            return current;
        };
        let outcome = '';
        try {
            for (let round = 0; round < 24; round++) {
                status.textContent = '模型正在处理…';
                const headers = {'Content-Type':'application/json'};
                if (credential.value.trim()) headers['X-Canvas-Model-Key'] = credential.value.trim();
                const payload = {provider:provider.value, model:model.value.trim(), context:latest(), messages};
                if (provider.value === '@custom') payload.base_url = endpoint.value.trim();
                const {message} = await localJson('/api/canvas-agent/turn', {
                    method:'POST', headers, body:JSON.stringify(payload), signal:controller.signal
                });
                latest();
                messages.push(message);
                if (message.content) addMessage('assistant', message.content);
                if (!message.tool_calls?.length) {
                    outcome = message.content;
                    status.textContent = '';
                    return;
                }
                for (const call of message.tool_calls) {
                    latest();
                    const name = call.function.name;
                    const label = toolLabels[name] || '未知工具';
                    status.textContent = '正在' + label + '…';
                    const receipt = addMessage('tool', '…  ' + label);
                    let result;
                    try {
                        result = await waitForTool(
                            execute(name, JSON.parse(call.function.arguments), state.id, controller.signal),
                            controller.signal
                        );
                        if (result?.ok === false || result?.error) throw new Error(result.error || '工具未完成');
                        receipt.textContent = '✓  ' + label;
                    } catch (error) {
                        if (controller.signal.aborted) {
                            receipt.textContent = '已停止等待 · ' + label;
                            trace.push(receipt.textContent);
                            throw error;
                        }
                        result = {error:error.message || '工具失败'};
                        receipt.textContent = '×  ' + label + ' · ' + result.error;
                    }
                    const nodeId = result?.node?.id || result?.id;
                    trace.push(receipt.textContent + (nodeId ? ' ' + nodeId : ''));
                    latest();
                    const json = JSON.stringify(result ?? {ok:true});
                    messages.push({role:'tool', tool_call_id:call.id,
                        content:json.length <= 32000 ? json : json.slice(0, 32000) + '\n[结果已截短]'});
                }
            }
            throw new Error('已达到单条指令的操作轮数，请发下一条指令继续。');
        } catch (error) {
            outcome = controller.signal.aborted ? '已停止后续操作。' : (error.message || '连接失败');
            status.textContent = outcome;
            if (!trace.length && !controller.signal.aborted) prompt.value = input;
        } finally {
            if (trace.length || outcome) {
                history.push({role:'user', content:input}, {role:'assistant', content:[...trace, outcome].filter(Boolean).join('\n').slice(-8000)});
                history = history.slice(-16);
            }
            active = null;
            setBusy(false);
            if (!panel.hidden) prompt.focus();
        }
    }

    toggle.onclick = () => { showPanel(true); prompt.focus(); };
    find('[data-close]').onclick = () => { showPanel(false); toggle.focus(); };
    find('[data-config]').onclick = find('[data-model]').onclick = () => { chosenProvider = true; showConfig(config.hidden); };
    provider.onchange = () => { chosenProvider = true; selectProvider(); };
    endpoint.addEventListener('change', () => { credential.value = ''; configured = false; });
    config.oninput = () => { chosenProvider = true; configured = false; };
    config.onsubmit = e => {
        e.preventDefault();
        if (!model.value.trim() || (credential.required && !credential.value.trim())) return;
        configured = true;
        find('[data-model]').textContent = model.value.trim();
        showConfig(false);
        status.textContent = '';
        prompt.focus();
    };
    stop.onclick = () => { active?.abort(); status.textContent = '已停止后续操作。'; };
    compose.onsubmit = e => { e.preventDefault(); void send(); };
    prompt.addEventListener('keydown', e => {
        if (e.key === 'Enter' && !e.shiftKey && !e.isComposing && e.keyCode !== 229) {
            e.preventDefault(); void send();
        }
    });
    for (const button of panel.querySelectorAll('[data-example]'))
        button.onclick = () => { prompt.value = button.dataset.example; prompt.focus(); };
    for (const event of ['keydown','keyup','wheel','pointerdown','mousedown','click','dblclick','paste']) {
        panel.addEventListener(event, e => {
            e.stopPropagation();
            if (event === 'keydown' && e.key === 'Escape') {
                if (!config.hidden) { showConfig(false); prompt.focus(); }
                else { showPanel(false); toggle.focus(); }
            }
        });
    }
    window.addEventListener('pagehide', () => active?.abort());
    selectProvider();
    showPanel(window.innerWidth >= 1150);
    void loadProviders();
})();

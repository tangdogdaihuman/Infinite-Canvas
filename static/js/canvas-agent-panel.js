/* Shared side panel for the two native editors. */
(() => {
    'use strict';
    const panel = document.createElement('aside');
    panel.id = 'canvasAgentPanel';
    panel.inert = true;
    panel.setAttribute('aria-label', '画布助手');
    panel.innerHTML = `
        <header class="ca-heading"><div class="ca-mark" aria-hidden="true">✦</div><div class="ca-session-heading"><strong>画布助手</strong>
            <select data-session aria-label="切换当前画布的会话" title="切换当前画布的会话"><option value="default">当前会话</option></select></div>
            <button type="button" data-new-session aria-label="新建会话" title="新建会话">＋</button>
            <button type="button" data-config aria-label="连接设置" title="连接设置">⚙</button>
            <button type="button" data-close aria-label="收起助手" title="收起助手">×</button></header>
        <form class="ca-config" id="canvasAgentConfig" inert>
          <div class="ca-config-scroll"><div class="ca-config-fields">
            <label>模型平台<select name="provider"><option value="@custom">自定义 · OpenAI 兼容</option></select></label>
            <label data-endpoint>API Base URL<input name="endpoint" type="url" value="https://api.openai.com/v1" autocomplete="off" spellcheck="false"></label>
            <label>模型名称<input name="model" required list="canvasAgentModels" placeholder="平台提供的模型 ID" spellcheck="false"></label>
            <datalist id="canvasAgentModels"></datalist>
            <label>API Key<input name="credential" type="password" autocomplete="off" spellcheck="false" placeholder="当前标签页保留"></label>
            <div class="ca-model-settings">
                <label>思考强度<select name="effort">
                    <option value="">模型默认</option><option value="none">关闭</option>
                    <option value="low">低</option><option value="medium">中</option>
                    <option value="high">高</option><option value="max">最高</option>
                </select></label>
                <label>上下文上限<input name="context_limit" type="number" min="1" step="1" inputmode="numeric" placeholder="可选，单位 tokens"></label>
            </div>
            <small class="ca-config-hint">思考档位由模型平台决定。上下文上限留空时使用平台提供的数值。</small>
            <button type="submit">使用此连接</button>
          </div></div>
        </form>
        <div class="ca-timeline"><div class="ca-messages" role="log" aria-live="polite"><div class="ca-empty">
            <h2>在画布上做什么？</h2><p>描述你的想法，助手会直接编辑当前画布。</p>
            <button type="button" data-example="概括当前画布的节点和连接。">梳理当前画布 <span>↗</span></button>
            <button type="button" data-example="创建一个提示词节点，写一段关于雨夜街景的提示词。">创建提示词节点 <span>↗</span></button>
        </div></div><button type="button" class="ca-latest" hidden>↓ 回到最新</button></div>
        <div class="ca-status" role="status"></div>
        <div class="ca-recovery-actions">
            <button type="button" class="ca-resume" hidden>继续这次任务</button>
            <button type="button" class="ca-retry-save" hidden>重试保存记录</button>
        </div>
        <form class="ca-compose"><textarea rows="2" maxlength="20000" aria-label="画布指令" placeholder="输入画布指令…"></textarea>
            <div class="ca-actions">
                <details class="ca-context">
                    <summary aria-label="查看上下文用量" title="查看上下文用量" aria-controls="canvasAgentContext">
                        <svg data-context-ring viewBox="0 0 24 24" fill="none" aria-hidden="true" focusable="false">
                            <circle class="ca-context-track" cx="12" cy="12" r="8.5"></circle>
                            <circle data-context-arc cx="12" cy="12" r="8.5" pathLength="100" stroke-dasharray="0 100"></circle>
                        </svg>
                    </summary>
                    <div class="ca-composer-popover ca-context-popover" id="canvasAgentContext" inert>
                        <strong>上下文用量</strong>
                        <div data-context-summary>等待首条回复</div>
                        <progress aria-label="上次调用的上下文用量" hidden></progress>
                        <div data-context-detail></div>
                        <details data-checkpoint hidden><summary>查看会话摘要</summary><div data-summary-text></div></details>
                        <button type="button" data-compact>压缩当前会话</button>
                    </div>
                </details>
                <button type="button" data-model aria-controls="canvasAgentEffort" aria-expanded="false" title="选择思考强度或连接设置">
                    <span data-model-name>配置模型</span><span data-effort-label>模型默认</span>
                </button>
                <div class="ca-composer-popover ca-effort-popover" id="canvasAgentEffort" role="group" aria-labelledby="canvasAgentEffortTitle" hidden inert>
                    <strong id="canvasAgentEffortTitle">思考强度</strong>
                    <div class="ca-effort-options">
                        <button type="button" data-effort-option="" aria-pressed="true">模型默认</button>
                        <button type="button" data-effort-option="none" aria-pressed="false">关闭</button>
                        <button type="button" data-effort-option="low" aria-pressed="false">低</button>
                        <button type="button" data-effort-option="medium" aria-pressed="false">中</button>
                        <button type="button" data-effort-option="high" aria-pressed="false">高</button>
                        <button type="button" data-effort-option="max" aria-pressed="false">最高</button>
                    </div>
                    <button type="button" data-open-connection>连接设置</button>
                </div>
                <button type="button" data-stop hidden>停止</button>
                <button type="submit" class="ca-send" title="发送指令" aria-label="发送指令">↑</button>
            </div>
        </form>`;
    const toggle = document.createElement('button');
    toggle.id = 'canvasAgentToggle';
    toggle.type = 'button';
    toggle.textContent = '✦  画布助手';
    toggle.setAttribute('aria-controls', panel.id);
    document.body.append(toggle, panel);

    const find = selector => panel.querySelector(selector);
    const config = find('.ca-config');
    const configButton = find('[data-config]');
    const modelButton = find('[data-model]');
    const effortPopup = find('.ca-effort-popover');
    const effortOptions = [...effortPopup.querySelectorAll('[data-effort-option]')];
    const contextPopup = find('.ca-context');
    const contextTrigger = contextPopup.querySelector('summary');
    configButton.setAttribute('aria-controls', config.id);
    configButton.setAttribute('aria-expanded', 'false');
    const { provider, endpoint, model, credential, effort, context_limit: contextLimit } = config.elements;
    const compose = find('.ca-compose');
    const prompt = find('textarea');
    const log = find('.ca-messages');
    const latestButton = find('.ca-latest');
    const reducedMotion = matchMedia('(prefers-reduced-motion: reduce)');
    const emptyLog = find('.ca-empty');
    const earlierButton = document.createElement('button');
    earlierButton.type = 'button';
    earlierButton.className = 'ca-earlier';
    earlierButton.textContent = '查看更早消息';
    earlierButton.hidden = true;
    const status = find('.ca-status');
    const resumeButton = find('.ca-resume');
    const retrySaveButton = find('.ca-retry-save');
    const stop = find('[data-stop]');
    const providers = new Map();
    const storage = window.CanvasAgentConnection;
    const savedConnection = storage.loadPreferences();
    const formatNumber = new Intl.NumberFormat('zh-CN');
    let active = null;
    const pausedTurns = new Map();
    const unsavedTurns = new Map();
    let retryingSaves = false;
    let history = [];
    let replayTurns = null;
    let interruptedRuns = [];
    let conversationCanvas = '';
    let sessionId = 'default';
    let sessionSummary = null;
    let sessionTurnCount = 0;
    const sessionSelect = find('[data-session]');
    const newSessionButton = find('[data-new-session]');
    const compactButton = find('[data-compact]');
    const drafts = new Map();
    let conversationLoad = null;
    let restoredHistory = [];
    let earlierCursor = '';
    let chosenProvider = false;
    let configured = false;
    let currentConnection = null;
    let connectionId = '';
    let appliedEffort = '';
    let configuredLimit = 0;
    let lastUsage = null;
    let requestCharacters = 0;
    let sessionMotion;

    function validCount(value, minimum = 0) {
        return Number.isSafeInteger(value) && value >= minimum;
    }

    function updateContext() {
        const input = lastUsage?.input_tokens;
        const output = lastUsage?.output_tokens;
        const total = lastUsage?.total_tokens;
        const used = validCount(total) ? total
            : validCount(input) && validCount(output) ? input + output : null;
        const providedLimit = lastUsage?.context_window;
        const capacity = validCount(providedLimit, 1) ? providedLimit : configuredLimit;
        const count = validCount(used) ? used : validCount(input) ? input : null;
        const tokens = value => formatNumber.format(value) + ' tokens';
        const progress = find('.ca-context progress');
        progress.hidden = !capacity || count === null;
        if (!progress.hidden) {
            progress.max = capacity;
            progress.value = Math.min(count, capacity);
        }
        const summary = count !== null
            ? capacity ? formatNumber.format(count) + ' / ' + tokens(capacity) : tokens(count) + ' · 上限未知'
            : capacity ? '上限 ' + tokens(capacity)
            : requestCharacters ? '用量未返回' : '等待首条回复';
        find('[data-context-summary]').textContent = summary;
        contextTrigger.setAttribute('aria-label', '上下文：' + summary);
        contextTrigger.title = '上下文：' + summary;
        const percent = progress.hidden ? 0 : 100 * progress.value / progress.max;
        find('[data-context-arc]').setAttribute('stroke-dasharray', percent + ' 100');
        const stats = [];
        if (validCount(input)) stats.push('输入 ' + tokens(input));
        if (validCount(output)) stats.push('输出 ' + tokens(output));
        if (requestCharacters && count === null) stats.push('本地请求约 ' + formatNumber.format(requestCharacters) + ' 字符');
        const explanation = capacity
            ? (validCount(providedLimit, 1) ? '上限由平台提供' : '上限来自连接设置')
            : '可在连接设置填写模型的上下文上限';
        if (capacity && count !== null) stats.push((used === null ? '按输入计余量 ' : '估算剩余 ') + tokens(Math.max(0, capacity - count)));
        find('[data-context-detail]').textContent = [
            stats.length ? '最近一次调用 · ' + stats.join(' · ') : '发送后可查看最近一次调用的用量',
            explanation
        ].join('\n');
    }

    function updateModelLabel() {
        const name = currentConnection?.model || '';
        const selected = effortOptions.find(button => button.dataset.effortOption === appliedEffort);
        find('[data-model-name]').textContent = name.split('/').at(-1) || '配置模型';
        const label = find('[data-effort-label]');
        label.hidden = !name;
        label.textContent = appliedEffort ? selected?.textContent : '默认';
        modelButton.title = name ? name + ' · ' + label.textContent : '配置模型连接';
        modelButton.setAttribute('aria-label', modelButton.title);
        for (const button of effortOptions) button.setAttribute('aria-pressed', String(button === selected));
    }

    function applyEffort(value) {
        if ((appliedEffort === 'none') !== (value === 'none')) replayTurns = null;
        appliedEffort = value;
        effort.value = value;
    }

    function applyConnection(persist = false) {
        const isCustom = provider.value === '@custom';
        const capacity = contextLimit.valueAsNumber;
        const next = {provider:provider.value, endpoint:isCustom ? endpoint.value.trim() : '',
            model:model.value.trim(), effort:effort.value, contextLimit:validCount(capacity, 1) ? capacity : ''};
        const id = JSON.stringify([next.provider, next.model, next.endpoint]);
        if (id !== connectionId) {
            history = [];
            replayTurns = null;
            interruptedRuns = [];
            requestCharacters = 0;
            lastUsage = null;
            connectionId = id;
        }
        currentConnection = next;
        applyEffort(next.effort);
        configuredLimit = next.contextLimit || 0;
        configured = !!next.model && config.checkValidity() && (!credential.required || !!credential.value.trim());
        if (persist) {
            storage.savePreferences(next);
            if (isCustom) storage.saveCredential(next.endpoint, credential.value);
        }
        updateModelLabel();
        updateContext();
    }

    function showPanel(open, animate = true) {
        if (animate) document.body.classList.add('canvas-agent-motion');
        panel.inert = !open;
        toggle.inert = open;
        document.body.classList.toggle('canvas-agent-open', open);
        toggle.setAttribute('aria-expanded', String(open));
        requestAnimationFrame(() => window.dispatchEvent(new Event('resize')));
    }

    function showConfig(open) {
        config.inert = !open;
        configButton.setAttribute('aria-expanded', String(open));
        if (open) {
            showEffort(false);
            contextPopup.open = false;
            provider.focus({preventScroll:true});
        }
    }

    function showEffort(open) {
        effortPopup.hidden = !open;
        effortPopup.inert = !open;
        modelButton.setAttribute('aria-expanded', String(open));
        if (open) {
            contextPopup.open = false;
            effortOptions.find(button => button.dataset.effortOption === appliedEffort)?.focus({preventScroll:true});
        }
    }

    function updateProviderFields() {
        const saved = providers.get(provider.value);
        const isCustom = provider.value === '@custom';
        find('[data-endpoint]').hidden = !isCustom;
        endpoint.disabled = !isCustom;
        endpoint.required = isCustom;
        credential.required = !saved?.has_key;
        credential.placeholder = saved?.has_key ? '已配置密钥，可留空' : isCustom ? '当前标签页保留' : '仅本页使用';
        const options = (saved?.chat_models || []).map(name => new Option(name, name));
        find('datalist').replaceChildren(...options);
    }

    function selectProvider() {
        updateProviderFields();
        credential.value = provider.value === '@custom' ? storage.loadCredential(endpoint.value) : '';
        model.value = providers.get(provider.value)?.chat_models?.[0] || '';
        contextLimit.value = '';
        configured = false;
    }

    function restoreConnection() {
        if (!savedConnection) return;
        if (savedConnection.provider !== '@custom') {
            provider.add(new Option(savedConnection.provider, savedConnection.provider));
        }
        provider.value = savedConnection.provider;
        if (savedConnection.endpoint) endpoint.value = savedConnection.endpoint;
        selectProvider();
        model.value = savedConnection.model;
        effort.value = savedConnection.effort;
        contextLimit.value = savedConnection.contextLimit;
        applyConnection();
    }

    async function loadProviders() {
        try {
            const response = await fetch('/api/providers');
            if (!response.ok) return;
            const data = await response.json();
            for (const entry of data.providers || []) {
                if (entry.enabled === false || !['openai','apimart','volcengine'].includes(entry.protocol || 'openai')) continue;
                providers.set(entry.id, entry);
                const option = [...provider.options].find(item => item.value === entry.id);
                if (option) option.textContent = entry.name || entry.id;
                else provider.add(new Option(entry.name || entry.id, entry.id));
            }
            if (provider.value !== '@custom') updateProviderFields();
            if (!chosenProvider && savedConnection && provider.value === savedConnection.provider && provider.value !== '@custom') {
                if (providers.has(provider.value)) applyConnection();
                else status.textContent = '原平台当前未启用，请在连接设置中检查。';
                return;
            }
            const preferred = [...providers.values()].filter(p => p.has_key && p.chat_models?.length)
                .sort((a,b) => Number(!!b.primary) - Number(!!a.primary))[0];
            if (!chosenProvider && !savedConnection && !configured && preferred) {
                provider.value = preferred.id;
                selectProvider();
                applyConnection();
            }
        } catch { /* Manual connections also work without a saved platform. */ }
    }

    function messageLine(kind, content) {
        const line = document.createElement('div');
        line.className = 'ca-message ca-' + kind;
        if ((kind === 'assistant' || kind === 'progress') && window.CanvasAgentMarkdown) window.CanvasAgentMarkdown.render(line, content);
        else line.textContent = content;
        return line;
    }

    function addMessage(kind, content, after = null) {
        emptyLog.remove();
        const line = messageLine(kind, content);
        const follow = kind === 'user' || nearLatest();
        line.classList.add('ca-message-enter');
        if (after?.parentNode === log) after.after(line);
        else log.append(line);
        if (follow) scrollToLatest();
        else updateLatestButton();
        return line;
    }

    function nearLatest() {
        return log.scrollHeight - log.scrollTop - log.clientHeight <= 48;
    }

    function updateLatestButton() {
        latestButton.hidden = nearLatest();
    }

    function scrollToLatest(behavior = 'instant') {
        log.scrollTo({top:log.scrollHeight, behavior});
        updateLatestButton();
    }

    log.addEventListener('scroll', updateLatestButton, {passive:true});
    log.addEventListener('toggle', updateLatestButton, true);
    reducedMotion.addEventListener('change', event => { if (event.matches) sessionMotion?.cancel(); });
    latestButton.onclick = () => {
        // Keep focus in the conversation when the button disappears at the bottom.
        log.focus({preventScroll:true});
        scrollToLatest(reducedMotion.matches ? 'instant' : 'smooth');
    };
    log.tabIndex = 0;

    const toolLabels = {
        inspect_canvas:'读取画布', list_connections:'查询连线', create_node:'创建节点', build_graph:'搭建工作流', delegate_task:'委派子助手',
        update_node:'修改节点', update_nodes:'批量修改节点', arrange_nodes:'整理节点', connect_nodes:'连接节点',
        disconnect_nodes:'断开连线', delete_node:'移除节点', duplicate_node:'复制节点', run_node:'运行节点',
        undo:'撤销编辑', list_assets:'查询素材库', list_workflows:'查询工作流', list_models:'查询模型', save_asset:'保存素材',
        list_node_controls:'查看节点控件', use_node_control:'操作节点控件'
    };

    async function localJson(path, options = {}) {
        const response = await fetch(path, options);
        if (!response.ok) {
            const data = await response.json().catch(() => null);
            const error = new Error(typeof data?.detail === 'string' ? data.detail : '请求失败 HTTP ' + response.status);
            error.status = response.status;
            throw error;
        }
        const data = await response.json();
        return data;
    }

    function updateRecoveryActions() {
        const path = conversationPath(conversationCanvas);
        resumeButton.hidden = !pausedTurns.has(path);
        retrySaveButton.hidden = ![...unsavedTurns.values()].some(turn => turn.path === path);
        retrySaveButton.disabled = !!active || retryingSaves;
    }

    function setPausedTurn(path, turn) {
        if (turn) pausedTurns.set(path, turn);
        else pausedTurns.delete(path);
        updateRecoveryActions();
    }

    function rememberInterrupted(input, actions) {
        if (actions.length) {
            interruptedRuns = [...interruptedRuns, {instruction:textStart(input, 1200), actions:actions.slice(-30)}].slice(-4);
        }
    }

    function sessionsPath(id) {
        return '/api/canvases/' + encodeURIComponent(id) + '/assistant-sessions';
    }

    function conversationPath(id, session = sessionId) {
        return sessionsPath(id) + '/' + encodeURIComponent(session);
    }

    function conversationJson(path, options = {}) {
        return localJson(path, {...options, signal:AbortSignal.timeout(15000)});
    }

    function rememberedSession(id) {
        try { return localStorage.getItem('canvas-assistant-session/' + id) || 'default'; }
        catch { return 'default'; }
    }

    function showSummary(summary) {
        sessionSummary = summary;
        find('[data-checkpoint]').hidden = !summary;
        find('[data-checkpoint]').open = false;
        find('[data-summary-text]').textContent = summary?.text || '';
        compactButton.disabled = !!active || sessionTurnCount <= (summary?.turn_count || 0);
    }

    function transcript(turns) {
        const fragment = document.createDocumentFragment();
        for (const turn of turns) {
            fragment.append(messageLine('user', turn.user));
            const last = turn.entries.at(-1);
            const answer = last?.role === 'assistant' ? last : null;
            const steps = (answer ? turn.entries.slice(0, -1) : turn.entries)
                .map(entry => entry.role === 'assistant' ? {...entry, role:'progress'} : entry);
            if (steps.length) {
                const activity = window.CanvasAgentActivity.create(messageLine);
                activity.element.dataset.turnId = turn.id;
                activity.update(steps, false);
                fragment.append(activity.element);
            }
            if (answer) fragment.append(messageLine('assistant', answer.content));
        }
        return fragment;
    }

    function updateEarlier(turns, hasMore) {
        earlierCursor = hasMore ? turns[0]?.id || '' : '';
        earlierButton.hidden = !earlierCursor;
    }

    function textStart(value, length) {
        return value.slice(0, length).replace(/[\uD800-\uDBFF]$/, '');
    }

    function textEnd(value, length) {
        return value.slice(-length).replace(/^[\uDC00-\uDFFF]/, '');
    }

    earlierButton.onclick = async () => {
        if (!earlierCursor || earlierButton.disabled) return;
        const request = conversationLoad;
        earlierButton.disabled = true;
        try {
            const {turns, has_more:hasMore} = await conversationJson(conversationPath(conversationCanvas) + '?before=' + encodeURIComponent(earlierCursor));
            if (conversationLoad !== request) return;
            const scroll = log.scrollTop;
            const height = log.scrollHeight;
            earlierButton.after(transcript(turns));
            updateEarlier(turns, hasMore);
            log.scrollTop = scroll + log.scrollHeight - height;
            updateLatestButton();
        } catch {
            if (conversationLoad === request) status.textContent = '读取更早消息失败，请重试。';
        } finally {
            if (conversationLoad === request) earlierButton.disabled = false;
        }
    };

    function openConversation(id, requested) {
        const target = requested || (id === conversationCanvas ? sessionId : rememberedSession(id));
        const switching = id !== conversationCanvas || target !== sessionId;
        if (switching) {
            active?.abort();
            if (conversationCanvas) drafts.set(conversationPath(conversationCanvas), prompt.value);
            conversationCanvas = id;
            sessionId = target;
            updateRecoveryActions();
            prompt.value = drafts.get(conversationPath(id)) || '';
            sessionTurnCount = 0;
            showSummary(null);
            conversationLoad = null;
            restoredHistory = [];
            updateEarlier([], false);
            earlierButton.disabled = false;
            history = [];
            replayTurns = null;
            interruptedRuns = [];
            lastUsage = null;
            requestCharacters = 0;
            sessionMotion?.cancel();
            log.replaceChildren(...(id ? [] : [emptyLog]));
            updateLatestButton();
            status.textContent = '';
            updateContext();
        }
        if (!id) return Promise.resolve(false);
        if (conversationLoad) return conversationLoad;
        const loadingText = '正在读取对话…';
        status.textContent = loadingText;
        const loading = conversationJson(sessionsPath(id)).then(async ({sessions}) => {
            if (conversationLoad !== loading) return false;
            const selected = sessions.find(item => item.id === target) || sessions.find(item => !item.unavailable) || sessions[0];
            sessionId = selected.id;
            updateRecoveryActions();
            sessionTurnCount = selected.turn_count;
            sessionSelect.replaceChildren(...sessions.map(item => new Option(item.title, item.id)));
            sessionSelect.value = sessionId;
            try { localStorage.setItem('canvas-assistant-session/' + id, sessionId); } catch { /* Storage is optional. */ }
            if (selected.unavailable) {
                conversationLoad = null;
                if (status.textContent === loadingText) status.textContent = '这条会话的记录无法读取。可以切换会话或新建会话。';
                return false;
            }
            const {turns, has_more:hasMore, summary, context_start:start, recent_context:recentContext} =
                await conversationJson(conversationPath(id));
            if (conversationLoad !== loading) return false;
            showSummary(summary);
            if (turns.length) log.replaceChildren(earlierButton, transcript(turns));
            else log.replaceChildren(emptyLog);
            updateEarlier(turns, hasMore);
            scrollToLatest();
            if (switching && !panel.inert && !reducedMotion.matches) {
                sessionMotion = log.animate([{opacity:.45, translate:'0 4px'}, {opacity:1, translate:'0 0'}],
                    {duration:180, easing:'cubic-bezier(.16,1,.3,1)'});
            }
            restoredHistory = recentContext || turns.slice(start).slice(-8).map(turn => ({
                id:turn.id,
                user:textStart(turn.user, 2500),
                result:textEnd(turn.entries.map(entry => entry.content + (entry.count > 1 ? ' ×' + entry.count : '')).join('\n'), 4500)
            }));
            if (status.textContent === loadingText) status.textContent = pausedTurns.get(conversationPath(id))?.notice || '';
            return true;
        }).catch(() => {
            if (conversationLoad === loading) {
                conversationLoad = null;
                if (status.textContent === loadingText) status.textContent = '读取对话失败，发送时会重试。';
            }
            return false;
        });
        conversationLoad = loading;
        return loading;
    }

    function beginSavedTurn(canvasId, user) {
        const path = conversationPath(canvasId);
        const id = Array.from(crypto.getRandomValues(new Uint8Array(16)), byte => byte.toString(16).padStart(2, '0')).join('');
        const turn = {id, user, entries:[], revision:0};
        let savedRevision = -1;
        let writing = null;
        let characters = user.length;
        let limitReached = false;
        async function save() {
            if (!writing) {
                writing = (async () => {
                    while (savedRevision !== turn.revision) {
                        const revision = turn.revision;
                        const body = JSON.stringify(turn);
                        await conversationJson(path, {method:'PUT',
                            headers:{'Content-Type':'application/json'}, body, keepalive:new Blob([body]).size < 60000});
                        savedRevision = revision;
                    }
                    return true;
                })().catch(() => false).finally(() => { writing = null; });
            }
            const saved = await writing;
            if (!saved || savedRevision === turn.revision) return saved;
            // An entry can arrive between the last revision check and clearing the write promise.
            return save();
        }
        return {
            save,
            id,
            path,
            entries:turn.entries,
            record(role, content, terminal = role === 'assistant') {
                if (terminal) {
                    const marker = '…（记录已节选）';
                    if (content.length > 60000) content = textStart(content, 60000 - marker.length) + marker;
                    // Make room for the final answer, even after an unusually long tool run.
                    while (turn.entries.length >= 128 || characters + content.length > 100000) {
                        const index = turn.entries.findIndex(entry => entry.role === 'progress');
                        const [removed] = turn.entries.splice(index < 0 ? 0 : index, 1);
                        characters -= removed.content.length;
                    }
                    turn.entries.push({role, content});
                    characters += content.length;
                    turn.revision++;
                    void save();
                    return;
                }
                const repeated = role === 'tool' && turn.entries.find(entry => entry.role === role && entry.content === content);
                if (repeated) {
                    repeated.count = (repeated.count || 1) + 1;
                    turn.revision++;
                    void save();
                    return;
                }
                if (limitReached) return;
                const marker = '…（本轮超出保存上限）';
                const remaining = Math.max(0, 100000 - characters - marker.length);
                if (turn.entries.length === 127 || content.length > Math.min(60000, remaining)) {
                    limitReached = true;
                    content = textStart(content, Math.min(60000 - marker.length, remaining)) + marker;
                }
                characters += content.length;
                turn.entries.push({role, content});
                turn.revision++;
                void save();
            }
        };
    }

    async function execute(name, args, id, signal) {
        if (!Object.hasOwn(toolLabels, name)) throw new Error('编辑器没有此工具');
        if (!args || Array.isArray(args) || typeof args !== 'object') throw new Error('工具参数格式错误');
        if (Object.hasOwn(args, 'canvasId') && args.canvasId !== id) throw new Error('工具只能操作当前画布');
        if (name === 'list_models') {
            const {providers} = await localJson('/api/providers', {signal});
            return window.CanvasAgentCatalog.models(providers, args);
        }
        if (name === 'list_workflows') {
            const {workflows} = await localJson('/api/workflows', {signal});
            return window.CanvasAgentCatalog.workflows(workflows, args);
        }
        if (name === 'list_assets') {
            const {library} = await localJson('/api/asset-library', {signal});
            return window.CanvasAgentCatalog.assets(library, args);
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
        const sendButton = find('.ca-send');
        const moveFocus = busy && [sendButton,resumeButton].includes(document.activeElement);
        stop.hidden = !busy;
        sendButton.hidden = busy;
        for (const control of config.elements) control.disabled = busy;
        endpoint.disabled = busy || provider.value !== '@custom';
        find('[data-model]').disabled = busy;
        find('[data-config]').disabled = busy;
        prompt.readOnly = busy;
        sessionSelect.disabled = busy;
        newSessionButton.disabled = busy;
        compactButton.disabled = busy || sessionTurnCount <= (sessionSummary?.turn_count || 0);
        resumeButton.disabled = busy;
        retrySaveButton.disabled = busy || retryingSaves;
        if (busy) showEffort(false);
        if (moveFocus) stop.focus({preventScroll:true});
    }

    function modelRequest(fields) {
        const body = {provider:provider.value, model:model.value.trim(), ...fields};
        if (provider.value === '@custom') body.base_url = endpoint.value.trim();
        if (appliedEffort) body.reasoning_effort = appliedEffort;
        const headers = {'Content-Type':'application/json'};
        if (credential.value.trim()) headers['X-Canvas-Model-Key'] = credential.value.trim();
        return {method:'POST', headers, body:JSON.stringify(body)};
    }

    async function sessionAction(action) {
        if (active) return;
        const id = window.CanvasAgentEditor?.canvasId();
        if (!id) return;
        if (action === 'compact' && (!configured || !config.checkValidity())) {
            showConfig(true);
            status.textContent = '请选择用于压缩会话的模型连接。';
            return;
        }
        const loading = action === 'compact' ? openConversation(id) : null;
        const controller = new AbortController();
        active = controller;
        setBusy(true);
        contextPopup.open = false;
        try {
            if (action === 'new') {
                const {session} = await localJson(sessionsPath(id), {method:'POST', signal:controller.signal});
                if (window.CanvasAgentEditor?.canvasId() === id && !controller.signal.aborted) {
                    await openConversation(id, session.id);
                }
            } else {
                if (!await waitForTool(loading, controller.signal) || controller.signal.aborted) return;
                status.textContent = '正在压缩会话…';
                const {summary, changed} = await localJson(conversationPath(id) + '/compact', {
                    ...modelRequest({}), signal:controller.signal
                });
                if (conversationLoad !== loading || controller.signal.aborted) return;
                if (summary) {
                    // Reload the boundary too: another tab may have appended turns during compaction.
                    conversationLoad = null;
                    history = [];
                    replayTurns = null;
                    interruptedRuns = [];
                    lastUsage = null;
                    requestCharacters = 0;
                    updateContext();
                    if (!await openConversation(id)) return;
                }
                if (conversationCanvas === id) status.textContent = changed
                    ? '已压缩 ' + summary.turn_count + ' 轮对话，可在上下文用量中查看摘要。' : '当前没有需要压缩的新消息。';
            }
        } catch (error) {
            if (window.CanvasAgentEditor?.canvasId() === id && !controller.signal.aborted) status.textContent = error.message;
        } finally {
            if (active === controller) { active = null; setBusy(false); }
        }
    }

    sessionSelect.onchange = () => { if (!active) void openConversation(conversationCanvas, sessionSelect.value); };
    newSessionButton.onclick = () => void sessionAction('new');
    compactButton.onclick = () => void sessionAction('compact');

    function waitForTool(operation, signal) {
        // A generation already submitted to its provider may finish after the user stops the chat.
        return new Promise((resolve, reject) => {
            const cancel = () => reject(new DOMException('已停止', 'AbortError'));
            signal.addEventListener('abort', cancel, {once:true});
            operation.then(resolve, reject).finally(() => signal.removeEventListener('abort', cancel));
            if (signal.aborted) cancel();
        });
    }

    function toolReceipt(name, label, result) {
        let detail = '';
        if (name === 'build_graph') detail = '新增 ' + result.created + ' 个节点、' + result.connected + ' 条连线';
        else if (name === 'delegate_task') detail = '调用 ' + result.tool_calls + ' 次子工具' +
            (result.failed_tools ? '，其中 ' + result.failed_tools + ' 次失败' : '');
        else if (Number.isInteger(result?.updated)) detail = result.updated + ' 个节点';
        else if (result?.run) detail = ({completed:'已完成', pending:'已提交，仍在处理',
            needs_query:'已提交，需查询结果', invoked:'已触发'})[result.run] || '';
        else if (result?.status === 'dispatched') detail = '已触发';
        return '✓  ' + label + (detail ? ' · ' + detail : '');
    }

    function nativeArrangementScope(input) {
        // Only standalone requests for the editor's standard layout bypass the model.
        const text = input.replace(/[。.!！]+$/u, '').trim();
        const target = /^(?:请帮我|帮我|请)?\s*(?:按连线)?(?:自动)?(?:整理|排版)(?:一下)?\s*(.*)$/u.exec(text)?.[1];
        if (/^\/arrange\s+all$/i.test(text) || /^(?:(?:整个|整张|当前)画布(?:上的?(?:所有|全部)?节点)?|(?:所有|全部)节点)$/u.test(target)) return 'all';
        if (/^\/arrange\s+selected$/i.test(text) || /^(?:我)?选中的?节点$/u.test(target)) return 'selected';
        if (/^\/arrange$/i.test(text) || /^(?:现有|已有|当前)?节点$/u.test(target) || (target === '' && text.endsWith('自动排版'))) return 'auto';
        return null;
    }

    async function send(resume = null) {
        const input = resume?.input || prompt.value.trim();
        if (!input || active) return;
        if (input === '/new' || input === '/compact') {
            prompt.value = '';
            return sessionAction(input === '/new' ? 'new' : 'compact');
        }
        const arrangement = nativeArrangementScope(input);
        const editor = window.CanvasAgentEditor;
        let state;
        try { state = editor?.canvasId ? {id:editor.canvasId()} : editor?.describe(); }
        catch (error) { status.textContent = error.message; return; }
        if (!state?.id) { status.textContent = '请先打开一个画布。'; return; }
        if (!arrangement && (!configured || !config.checkValidity())) {
            chosenProvider = true;
            showConfig(true);
            config.reportValidity();
            status.textContent = '请先选择模型连接。指令已保留。';
            return;
        }
        if (resume && resume.connection !== connectionId) {
            status.textContent = '请切回原来的模型连接再继续。也可以发送一条新指令。';
            return;
        }
        const loading = openConversation(state.id);
        const isCurrent = () => conversationLoad === loading;
        const controller = new AbortController();
        active = controller;
        setBusy(true);
        showConfig(false);
        const trace = resume?.trace || [];
        const completedActions = resume?.completedActions || [];
        const latest = () => {
            if (controller.signal.aborted) throw new DOMException('已停止', 'AbortError');
            if ((editor.canvasId ? editor.canvasId() : editor.describe().id) !== state.id) {
                throw new Error('当前画布已切换，指令已停止。');
            }
        };
        const instruction = {role:'user', content:input};
        const rounds = resume?.rounds || [];
        const protocol = window.CanvasAgentProtocol;
        const subtask = window.CanvasAgentSubtask;
        const maxSteps = 24;
        let savedTurn = resume?.savedTurn, activity = resume?.activity;
        let outcome = '';
        let completed = false;
        let delegated = resume?.delegated || 0;
        let reduced = !!resume;
        let paused = false;
        const successfulActions = resume?.successfulActions || new Map();
        const actionSummary = (receipt, result) => {
            const nodeId = result?.node?.id || result?.output_node_id || result?.id;
            const ids = result?.node_ids || (nodeId ? [nodeId] : []);
            return receipt + (ids.length ? ' ' + ids.join(', ') : '');
        };
        const isMutation = name => name !== 'inspect_canvas' && name !== 'delegate_task' && !name.startsWith('list_');
        function runTool(name, args) {
            if (name !== 'delegate_task') return execute(name, args, state.id, controller.signal);
            if (++delegated > 4) throw Error('本轮已委派 4 个子任务，请使用直接画布工具完成余下操作。');
            savedTurn.record('progress', '子任务 · ' + textStart(String(args?.task || ''), 800));
            updateActivity(true, toolLabels.delegate_task);
            return subtask.run({
                mode:args?.mode, task:args?.task, instruction:input, latest,
                overview:options => editor.overview ? editor.overview(options) : editor.describe(),
                ask:fields => localJson('/api/canvas-agent/turn', {...modelRequest(fields), signal:controller.signal}),
                execute:(child, params) => waitForTool(execute(child, params, state.id, controller.signal), controller.signal),
                notify:(child, result, phase) => {
                    const label = '子助手 / ' + (toolLabels[child] || '未知工具');
                    if (phase === 'pending') return updateActivity(true, label);
                    const receipt = phase === 'done' ? toolReceipt(child, label, result)
                        : phase === 'stopped' ? '已停止等待 · ' + label : '×  ' + label + ' · ' + (result?.error || '工具失败');
                    const summary = actionSummary(receipt, result);
                    trace.push(summary);
                    if (phase === 'done' && isMutation(child)) completedActions.push(textStart(summary, 450));
                    savedTurn.record('tool', receipt);
                    updateActivity(true);
                }
            });
        }
        function updateActivity(running, pending = '') {
            if (!activity || !isCurrent()) return;
            const followLatest = nearLatest();
            activity.update(savedTurn.entries.filter(entry => entry.role !== 'assistant'), running, pending);
            if (followLatest) scrollToLatest();
            else updateLatestButton();
        }
        function finishAnswer(content) {
            outcome = content;
            completed = true;
            if (isCurrent()) {
                addMessage('assistant', content, resume ? activity.element : null);
                status.textContent = '';
            }
            savedTurn.record('assistant', content);
        }
        try {
            if (!await waitForTool(loading, controller.signal)) return;
            latest();
            const path = conversationPath(state.id);
            if (resume && pausedTurns.get(path) !== resume) return;
            if (resume) {
                if (!log.contains(activity.element)) {
                    log.querySelector(`[data-turn-id="${savedTurn.id}"]`)?.replaceWith(activity.element);
                    if (!log.contains(activity.element)) log.append(activity.element);
                }
            } else {
                savedTurn = beginSavedTurn(state.id, input);
                if (!await savedTurn.save()) {
                    savedTurn = null;
                    if (isCurrent()) status.textContent = '无法保存对话，指令已保留。请重试。';
                    return;
                }
                latest();
                const previous = pausedTurns.get(path);
                if (previous) rememberInterrupted(previous.input, previous.completedActions);
                if (!sessionTurnCount && sessionSelect.selectedOptions.length) {
                    sessionSelect.selectedOptions[0].textContent = input.replace(/\s+/g, ' ').slice(0,48);
                }
                sessionTurnCount++;
                prompt.value = '';
                addMessage('user', input);
                activity = window.CanvasAgentActivity.create(messageLine);
                activity.element.dataset.turnId = savedTurn.id;
                log.append(activity.element);
            }
            setPausedTurn(path, null);
            status.textContent = '';
            if (arrangement) {
                const name = 'arrange_nodes';
                const scope = arrangement === 'auto'
                    ? (editor.overview({includeTypes:false}).selected_count ? 'selected' : 'all')
                    : arrangement;
                updateActivity(true, toolLabels[name]);
                const result = await execute(name, {scope}, state.id, controller.signal);
                const receipt = toolReceipt(name, toolLabels[name], result);
                trace.push(actionSummary(receipt, result));
                savedTurn.record('tool', receipt);
                finishAnswer('已按连线整理' + (scope === 'all' ? '整张画布，' : '选中的区域，') + '共 ' + result.updated +
                    ' 个节点或分组。可以撤销一次还原。');
                rounds.push([{role:'assistant', content:outcome}]);
                return;
            }
            updateActivity(true);
            const earlier = replayTurns?.length ? replayTurns
                : Array.from({length:history.length / 2}, (_, index) => history.slice(index * 2, index * 2 + 2));
            for (let round = resume?.round || 0; round < maxSteps; round++) {
                updateActivity(true);
                latest();
                const context = editor.overview ? editor.overview({includeTypes:round === 0}) : editor.describe();
                if (sessionSummary) context.conversation_summary = sessionSummary.text;
                const prior = restoredHistory.filter(turn => turn.id !== savedTurn.id);
                if (prior.length) context.previous_conversation = {
                    note:'当前画布的历史对话，仅供参考。只执行最后一条新指令。',
                    turns:prior.map(({user,result}) => ({user,result}))
                };
                if (interruptedRuns.length) context.interrupted_runs = {
                    note:'以下操作已在较早中断的指令中成功执行或触发。续办前请核对，避免重复。',
                    turns:interruptedRuns
                };
                const stepsLeft = maxSteps - round - 1;
                const progress = {
                    note:'较早的工具结果已汇总。依据当前画布与以下记录继续，避免重复成功的操作。',
                    totals:savedTurn.entries.filter(entry => entry.role === 'tool')
                        .map(entry => [textStart(entry.content, 90), entry.count || 1]),
                    completed_actions:completedActions.slice(-30),
                    recent:trace.slice(-45).map(entry => textStart(entry, 240))
                };
                let request, reply;
                let recoveringStep = !!resume && round === resume.round;
                while (!reply) {
                    latest();
                    const buildRequest = reduced ? protocol.recoveryRequest : protocol.request;
                    request = buildRequest(context, instruction, earlier, rounds, progress, stepsLeft);
                    const options = modelRequest({...request, finish_only:!stepsLeft});
                    try {
                        reply = await localJson('/api/canvas-agent/turn', {...options, signal:controller.signal});
                        requestCharacters = options.body.length;
                    } catch (error) {
                        latest();
                        if (error.status !== 504) throw error;
                        if (reduced) {
                            paused = true;
                            const notice = error.message + ' 已暂停，可从当前步骤继续。';
                            setPausedTurn(path, {input, notice, connection:connectionId,
                                round, savedTurn, activity, trace, completedActions, rounds, delegated, successfulActions});
                            savedTurn.record('progress', error.message + ' 任务暂停，可从当前步骤继续。');
                            status.textContent = notice;
                            return;
                        }
                        reduced = true;
                        recoveringStep = true;
                        savedTurn.record('progress', '模型请求超时，正在用较短的上下文重试。');
                        status.textContent = '模型请求超时，正在重试同一步…';
                        updateActivity(true);
                    }
                }
                const {message, usage} = reply;
                latest();
                status.textContent = '';
                lastUsage = usage ?? null;
                updateContext();
                const calls = message.tool_calls || [];
                if (!calls.length) {
                    rounds.push([message]);
                    finishAnswer(message.content);
                    return;
                }
                if (!stepsLeft) throw new Error('本轮操作已保存。模型未在最后一步给出总结，可继续发送指令。');
                const resultLimit = protocol.resultBudget(request.context, instruction, message, progress);
                if (message.content) {
                    savedTurn.record('progress', message.content);
                    updateActivity(true);
                }
                status.textContent = '';
                const exchange = [message];
                const earlierActions = recoveringStep ? new Map(successfulActions) : null;
                for (const call of calls) {
                    latest();
                    const name = call.function.name;
                    const label = toolLabels[name] || '未知工具';
                    updateActivity(true, label);
                    let result;
                    let receipt;
                    try {
                        const args = JSON.parse(call.function.arguments);
                        const key = subtask.recoveryKey(name,args);
                        const existing = subtask.reusedResult(earlierActions,key,call.id);
                        if (existing) {
                            savedTurn.record('progress', '已沿用上次的「' + label + '」回执，画布没有重复执行。');
                            exchange.push({role:'tool', tool_call_id:call.id, content:protocol.toolContent(existing, calls.length, resultLimit, name)});
                            continue;
                        }
                        result = await waitForTool(
                            runTool(name, args),
                            controller.signal
                        );
                        if (result?.ok === false || result?.error) throw new Error(result.error || '工具未完成');
                        if (name === 'delegate_task' && result.result) {
                            savedTurn.record('progress', '子助手回报\n\n' + textStart(result.result, 4000));
                        }
                        receipt = toolReceipt(name, label, result);
                        if (key) {
                            const compact = JSON.parse(protocol.toolContent(result, 1, 2000, name));
                            subtask.rememberApplied(successfulActions,key,call.id,compact);
                        }
                    } catch (error) {
                        if (controller.signal.aborted) {
                            receipt = '已停止等待 · ' + label;
                            trace.push(receipt);
                            savedTurn.record('tool', receipt);
                            throw error;
                        }
                        result = {error:error.message || '工具失败',
                            ...(error.completedActions?.length ? {completed_actions:error.completedActions} : {})};
                        receipt = '×  ' + label + ' · ' + result.error;
                    }
                    const summary = actionSummary(receipt, result);
                    trace.push(summary);
                    if (receipt.startsWith('✓') && isMutation(name)) {
                        completedActions.push(textStart(summary, 450));
                    }
                    savedTurn.record('tool', receipt);
                    updateActivity(true);
                    latest();
                    exchange.push({role:'tool', tool_call_id:call.id, content:protocol.toolContent(result, calls.length, resultLimit, name)});
                }
                rounds.push(exchange);
            }
            throw new Error('已达到单条指令的操作轮数，请发下一条指令继续。');
        } catch (error) {
            outcome = controller.signal.aborted ? '已停止后续操作。' : (error.message || '连接失败');
            savedTurn?.record('tool', outcome, true);
            if (isCurrent()) {
                status.textContent = outcome;
                if (!resume && !trace.length && !controller.signal.aborted) prompt.value = input;
            }
        } finally {
            updateActivity(false);
            if (savedTurn) {
                const saved = await savedTurn.save();
                if (saved) unsavedTurns.delete(savedTurn.id);
                else {
                    unsavedTurns.set(savedTurn.id, savedTurn);
                    if (isCurrent()) status.textContent = '对话保存未完成，可以重试保存记录。';
                }
                updateRecoveryActions();
            }
            if (isCurrent() && completed && appliedEffort !== 'none') {
                const turn = [instruction, ...rounds.flat()];
                if (replayTurns || turn.some(message => typeof message.reasoning_content === 'string')) {
                    replayTurns ??= [];
                    replayTurns.push(turn);
                    // Trim whole turns so a tool response never loses its corresponding call.
                    while (replayTurns.length > 8 || replayTurns.flat().length > 120 || JSON.stringify(replayTurns).length > 300000) {
                        replayTurns.shift();
                    }
                }
            }
            if (isCurrent() && !paused && (trace.length || outcome)) {
                history.push({role:'user', content:input}, {role:'assistant', content:textEnd([...trace, outcome].filter(Boolean).join('\n'), 8000)});
                history = history.slice(-16);
            }
            if (isCurrent() && !paused && !completed) rememberInterrupted(input, completedActions);
            if (active === controller) {
                active = null;
                const returnFocus = document.activeElement === stop;
                setBusy(false);
                if (!panel.inert && returnFocus) (paused && isCurrent() ? resumeButton : prompt).focus({preventScroll:true});
            }
        }
    }

    function closePanel() {
        showEffort(false);
        contextPopup.open = false;
        showPanel(false);
        toggle.focus({preventScroll:true});
    }

    toggle.onclick = () => {
        showPanel(true);
        const firstControl = !config.inert ? provider : find('[data-close]');
        firstControl.focus({preventScroll:true});
    };
    find('[data-close]').onclick = closePanel;
    configButton.onclick = () => showConfig(config.inert);
    modelButton.onclick = () => {
        if (currentConnection?.model) showEffort(effortPopup.hidden);
        else showConfig(true);
    };
    find('[data-open-connection]').onclick = () => showConfig(true);
    for (const button of effortOptions) {
        button.onclick = () => {
            if (active || !currentConnection) return;
            applyEffort(button.dataset.effortOption);
            currentConnection.effort = appliedEffort;
            storage.savePreferences(currentConnection);
            updateModelLabel();
            showEffort(false);
            modelButton.focus({preventScroll:true});
        };
    }
    contextPopup.addEventListener('toggle', () => {
        find('.ca-context-popover').inert = !contextPopup.open;
        if (contextPopup.open) showEffort(false);
    });
    document.addEventListener('pointerdown', event => {
        if (!contextPopup.contains(event.target)) contextPopup.open = false;
        if (!effortPopup.contains(event.target) && !modelButton.contains(event.target)) showEffort(false);
    }, {capture:true});
    provider.onchange = () => { chosenProvider = true; selectProvider(); };
    endpoint.addEventListener('change', () => {
        credential.value = storage.loadCredential(endpoint.value);
        contextLimit.value = '';
        configured = false;
    });
    model.addEventListener('input', () => { contextLimit.value = ''; });
    config.oninput = () => { chosenProvider = true; configured = false; };
    config.onsubmit = e => {
        e.preventDefault();
        if (!model.value.trim() || (credential.required && !credential.value.trim())) return;
        applyConnection(true);
        showConfig(false);
        status.textContent = '';
        prompt.focus();
    };
    stop.onclick = () => { active?.abort(); status.textContent = '已停止后续操作。'; };
    resumeButton.onclick = () => {
        const turn = pausedTurns.get(conversationPath(conversationCanvas));
        if (turn) void send(turn);
    };
    retrySaveButton.onclick = async () => {
        if (active || retryingSaves) return;
        const path = conversationPath(conversationCanvas);
        const turns = [...unsavedTurns.values()].filter(turn => turn.path === path);
        if (!turns.length) return;
        retryingSaves = true;
        updateRecoveryActions();
        try {
            const saved = await Promise.all(turns.map(turn => turn.save()));
            turns.forEach((turn, i) => { if (saved[i]) unsavedTurns.delete(turn.id); });
            if (!active && conversationPath(conversationCanvas) === path) {
                status.textContent = saved.every(Boolean) ? (pausedTurns.get(path)?.notice || '对话记录已保存。')
                    : '对话记录仍未保存，请在连接恢复后再试。';
            }
        } finally {
            retryingSaves = false;
            updateRecoveryActions();
        }
    };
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
                e.preventDefault();
                if (!effortPopup.hidden) { showEffort(false); modelButton.focus({preventScroll:true}); }
                else if (contextPopup.open) { contextPopup.open = false; contextTrigger.focus({preventScroll:true}); }
                else if (!config.inert) { showConfig(false); prompt.focus({preventScroll:true}); }
                else closePanel();
            }
        });
    }
    const shell = document.getElementById('shell');
    shell?.addEventListener('transitionend', event => {
        if (event.target === shell && event.propertyName === 'width') window.dispatchEvent(new Event('resize'));
    });
    new ResizeObserver(updateLatestButton).observe(log);
    window.addEventListener('pagehide', () => active?.abort());
    window.addEventListener('canvas-agent-canvas-change', event => void openConversation(event.detail.id));
    selectProvider();
    restoreConnection();
    updateModelLabel();
    updateContext();
    showPanel(window.innerWidth >= 1150, false);
    void openConversation(document.documentElement.dataset.canvasAgentCanvasId || '');
    void loadProviders();
})();

/* A single disclosure groups the visible progress and tool receipts for one assistant turn. */
(() => {
    'use strict';

    function parseReceipt(content) {
        const match = /^(✓|×|…|已停止等待\s*·)\s*([\s\S]+)$/.exec(content);
        if (!match) {
            const state = /^已停止/.test(content) ? 'stopped' : 'failed';
            return {name:'', state, reason:content};
        }
        const [, prefix, text] = match;
        const state = prefix === '✓' ? 'done' : prefix === '×' ? 'failed' : prefix === '…' ? 'pending' : 'stopped';
        const separator = text.indexOf(' · ');
        return {
            name:(separator < 0 ? text : text.slice(0, separator)).trim(),
            state,
            reason:separator < 0 ? '' : text.slice(separator + 3).trim()
        };
    }

    function collect(entries, pendingLabel) {
        const rows = new Map();
        let calls = 0, failures = 0, stopped = false, progressIndex = 0;

        function record(name, state, reason, count) {
            const key = name ? 'tool:' + name : 'notice:' + state;
            let group = rows.get(key);
            if (!group) {
                group = {name:name || (state === 'stopped' ? '操作已停止' : '执行异常'),
                    done:0, failed:0, stopped:0, pending:0, reasons:new Map()};
                rows.set(key, group);
            }
            group[state] += count;
            if (name) calls += count;
            if (state === 'failed') failures += count;
            if (state === 'stopped') stopped = true;
            if (reason) group.reasons.set(reason, (group.reasons.get(reason) || 0) + count);
        }

        for (const entry of entries) {
            if (typeof entry?.content !== 'string') continue;
            const content = entry.content.trim();
            if (!content) continue;
            if (entry.role === 'progress') {
                rows.set('progress:' + progressIndex++, {content});
            } else if (entry.role === 'tool') {
                const {name, state, reason} = parseReceipt(content);
                const count = Number.isSafeInteger(entry.count) && entry.count > 0 ? entry.count : 1;
                record(name, state, reason, count);
            }
        }
        if (pendingLabel) {
            const group = rows.get('tool:' + pendingLabel);
            if (!group?.pending) record(pendingLabel, 'pending', '', 1);
        }
        return {rows, calls, failures, stopped};
    }

    function setText(node, value) {
        if (node.textContent !== value) node.textContent = value;
    }

    function child(parent, tag, name) {
        const node = document.createElement(tag);
        node.className = name;
        parent.append(node);
        return node;
    }

    function renderTool(node, group) {
        const state = group.pending ? 'pending' : group.failed ? 'failed' : group.stopped ? 'stopped' : 'done';
        const labels = {done:'成功', failed:'失败', stopped:'已停止', pending:'进行中'};
        const symbols = {done:'✓', failed:'×', stopped:'–', pending:'…'};
        const total = group.done + group.failed + group.stopped + group.pending;
        const status = Object.entries(labels).filter(([kind]) => group[kind])
            .map(([kind, label]) => total === 1 ? label : group[kind] + ' 次' + label).join(' · ');
        if (!node.firstChild) {
            const row = child(node, 'div', 'ca-activity-row');
            const icon = child(row, 'span', 'ca-activity-symbol');
            icon.setAttribute('aria-hidden', 'true');
            child(row, 'span', 'ca-activity-label').textContent = group.name;
            child(row, 'span', 'ca-activity-result');
            child(node, 'div', 'ca-activity-reasons');
        }
        node.dataset.state = state;
        const [icon, , outcome] = node.firstChild.children;
        setText(icon, symbols[state]);
        setText(outcome, status);
        const reasons = Array.from(group.reasons, ([text, count]) => count === 1 ? text : text + '（' + count + ' 次）').join('\n');
        setText(node.lastChild, reasons);
        node.lastChild.hidden = !reasons;
    }

    function create(messageLine) {
        const element = document.createElement('details');
        element.className = 'ca-activity';
        element.hidden = true;
        const summary = child(element, 'summary', 'ca-activity-summary');
        const title = child(summary, 'span', 'ca-activity-title');
        const counts = child(summary, 'span', 'ca-activity-count');
        const body = child(element, 'div', 'ca-activity-body');
        const rendered = new Map();
        let lastRunning;

        function update(entries, running, pendingLabel = '') {
            const data = collect(entries, running ? pendingLabel.trim() : '');
            element.hidden = !running && !data.rows.size;
            element.toggleAttribute('data-running', running);
            if (running !== lastRunning) element.open = running;
            lastRunning = running;
            setText(title, running ? (pendingLabel ? '正在执行' : '模型正在处理') : data.stopped ? '执行已停止' : '执行过程');
            const stats = [];
            if (data.calls) stats.push(data.calls + ' 次工具调用');
            if (data.failures) stats.push(data.failures + ' 次异常');
            setText(counts, stats.join(' · '));

            // Leave unchanged rows in place so a new receipt does not reannounce the whole turn.
            let cursor = body.firstChild;
            for (const [key, group] of data.rows) {
                let node = rendered.get(key);
                if (!node) {
                    node = group.content === undefined ? document.createElement('div') : messageLine('progress', group.content);
                    rendered.set(key, node);
                }
                if (group.content === undefined) renderTool(node, group);
                if (node !== cursor) body.insertBefore(node, cursor);
                cursor = node.nextSibling;
            }
            for (const [key, node] of rendered) {
                if (!data.rows.has(key)) {
                    node.remove();
                    rendered.delete(key);
                }
            }
        }

        return {element, update};
    }

    window.CanvasAgentActivity = {create};
})();

/* Markdown used by the canvas assistant. Model text is never parsed as HTML. */
(() => {
    'use strict';

    const heading = /^ {0,3}(#{1,6})[ \t]+(.+)$/;
    const fence = /^ {0,3}(`{3,}|~{3,})(.*)$/;
    const listItem = /^([ \t]*)([-+*]|\d{1,9}[.)])[ \t]+(.*)$/;
    const divider = /^ {0,3}(?:(?:-[ \t]*){3,}|(?:\*[ \t]*){3,}|(?:_[ \t]*){3,})$/;
    const inlineTokens = /\\[\\`*_[\]()!|~#]|`+|!?\[([^\[\]\n]*)\]\((<[^<>\n]+>|(?:[^()\s]|\([^()\s]*\))+)\)|\*{1,3}|_{1,3}|~~/g;

    function element(parent, tag, className) {
        const node = parent.ownerDocument.createElement(tag);
        if (className) node.className = className;
        parent.append(node);
        return node;
    }

    function linkTarget(raw) {
        try {
            const url = new URL(raw.startsWith('<') ? raw.slice(1, -1) : raw);
            return ['http:', 'https:', 'mailto:'].includes(url.protocol) ? url.href : '';
        } catch {
            return '';
        }
    }

    function inline(parent, source) {
        const tokens = [...source.matchAll(inlineTokens)];
        const closers = new Map();
        const nextTick = new Map();
        for (let i = tokens.length - 1; i >= 0; i--) {
            const marker = tokens[i][0];
            if (marker[0] !== '`') continue;
            if (nextTick.has(marker)) closers.set(i, nextTick.get(marker));
            nextTick.set(marker, i);
        }

        const stack = [{node:parent}];
        let last = 0;
        for (let i = 0; i < tokens.length; i++) {
            const token = tokens[i], marker = token[0], top = stack.at(-1);
            if (token.index > last) top.node.append(source.slice(last, token.index));
            last = token.index + marker.length;
            if (marker.startsWith('\\')) {
                top.node.append(marker.slice(1));
            } else if (marker[0] === '`') {
                if (closers.has(i)) {
                    i = closers.get(i);
                    const end = tokens[i];
                    element(top.node, 'code').textContent = source.slice(last, end.index);
                    last = end.index + end[0].length;
                } else top.node.append(marker);
            } else if (token[1] !== undefined) {
                const href = linkTarget(token[2]);
                if (href) {
                    const link = element(top.node, 'a');
                    link.href = href;
                    link.rel = 'noopener noreferrer';
                    link.target = '_blank';
                    // Image notation becomes a deliberate link, never an image request.
                    if (token[1]) inline(link, token[1]);
                    else link.textContent = href;
                } else top.node.append(marker);
            } else if (marker[0] === '_' && /\w/.test(source[token.index - 1] || '') && /\w/.test(source[last] || '')) {
                top.node.append(marker);
            } else if (top.marker === marker && /\S/.test(source[token.index - 1] || '')) {
                stack.pop();
                const tag = marker === '~~' ? 'del' : marker.length === 1 ? 'em' : 'strong';
                let wrapper = element(stack.at(-1).node, tag);
                if (marker.length === 3) wrapper = element(wrapper, 'em');
                wrapper.append(top.node);
            } else if (/\S/.test(source[last] || '') && stack.length < 12) {
                stack.push({marker, node:parent.ownerDocument.createDocumentFragment()});
            } else top.node.append(marker);
        }
        if (last < source.length) stack.at(-1).node.append(source.slice(last));
        while (stack.length > 1) {
            const unclosed = stack.pop();
            stack.at(-1).node.append(unclosed.marker, unclosed.node);
        }
    }

    function rowCells(line) {
        if (!line?.includes('|')) return null;
        const cells = [];
        let cell = '', pos = 0, codeWidth = 0;
        for (const match of line.matchAll(/\\.|`+|\|/g)) {
            cell += line.slice(pos, match.index);
            const token = match[0];
            if (token === '|' && !codeWidth) {
                cells.push(cell.trim());
                cell = '';
            } else {
                if (token[0] === '`') {
                    if (!codeWidth) codeWidth = token.length;
                    else if (codeWidth === token.length) codeWidth = 0;
                }
                cell += token === '\\|' ? '|' : token;
            }
            pos = match.index + token.length;
        }
        if (!cells.length) return null;
        cells.push((cell + line.slice(pos)).trim());
        if (!cells[0]) cells.shift();
        if (cells.at(-1) === '') cells.pop();
        return cells;
    }

    function tableHeader(lines, index) {
        if (!lines[index]?.includes('|') || !lines[index + 1]?.includes('-')) return null;
        const columns = rowCells(lines[index + 1]);
        if (!columns?.length || !columns.every(col => /^:?-+:?$/.test(col))) return null;
        const cells = rowCells(lines[index]);
        return cells?.length === columns.length ? {cells, columns} : null;
    }

    function table(parent, lines, index, header) {
        const grid = element(element(parent, 'div', 'ca-md-table-wrap'), 'table');
        function addRow(section, cells, tag) {
            const row = element(section, 'tr');
            // HTML lays out missing cells; a sparse row should not allocate an entire header's worth of DOM.
            for (let i = 0; i < cells.length && i < header.columns.length; i++) {
                const column = header.columns[i];
                const cell = element(row, tag);
                if (tag === 'th') cell.scope = 'col';
                if (column.endsWith(':')) cell.className = column.startsWith(':') ? 'ca-md-align-center' : 'ca-md-align-right';
                else if (column.startsWith(':')) cell.className = 'ca-md-align-left';
                inline(cell, cells[i]);
            }
        }
        addRow(element(grid, 'thead'), header.cells, 'th');
        const body = element(grid, 'tbody');
        index += 2;
        while (index < lines.length) {
            const cells = rowCells(lines[index]);
            if (!cells) break;
            addRow(body, cells, 'td');
            index++;
        }
        return index;
    }

    function list(parent, lines, index) {
        const levels = [];
        while (index < lines.length) {
            const item = lines[index].match(listItem);
            if (!item) {
                if (!lines[index].trim()) {
                    let next = index + 1;
                    while (next < lines.length && !lines[next].trim()) next++;
                    if (!listItem.test(lines[next] || '')) break;
                    index = next;
                    continue;
                }
                if (!/^\s/.test(lines[index]) || fence.test(lines[index]) || heading.test(lines[index])) break;
                levels.at(-1).item.append(' ');
                inline(levels.at(-1).item, lines[index++].trim());
                continue;
            }
            const indent = item[1].replace(/\t/g, '    ').length;
            const tag = /^\d/.test(item[2]) ? 'ol' : 'ul';
            while (levels.length && levels.at(-1).indent > indent) levels.pop();
            if (levels.at(-1)?.indent === indent && levels.at(-1).tag !== tag) levels.pop();
            if (!levels.length || levels.at(-1).indent < indent) {
                const container = element(levels.at(-1)?.item || parent, tag);
                if (tag === 'ol') container.start = parseInt(item[2], 10);
                levels.push({indent, tag, container});
            }
            const level = levels.at(-1);
            level.item = element(level.container, 'li');
            inline(level.item, item[3]);
            index++;
        }
        return index;
    }

    function render(parent, text) {
        const fragment = parent.ownerDocument.createDocumentFragment();
        const lines = String(text ?? '').replace(/\r\n?/g, '\n').split('\n');
        let para = null;
        for (let index = 0; index < lines.length;) {
            const line = lines[index], h = line.match(heading), f = line.match(fence);
            let header;
            if (!line.trim()) {
                index++;
            } else if (f) {
                const code = element(element(fragment, 'pre'), 'code');
                const first = ++index;
                while (index < lines.length) {
                    const end = lines[index].match(fence);
                    if (end && end[1][0] === f[1][0] && end[1].length >= f[1].length && !end[2].trim()) break;
                    index++;
                }
                code.textContent = lines.slice(first, index).join('\n');
                index++;
            } else if (h) {
                inline(element(fragment, 'h' + h[1].length), h[2].replace(/[ \t]+#+[ \t]*$/, ''));
                index++;
            } else if ((header = tableHeader(lines, index))) {
                index = table(fragment, lines, index, header);
            } else if (divider.test(line)) {
                element(fragment, 'hr');
                index++;
            } else if (listItem.test(line)) {
                index = list(fragment, lines, index);
            } else {
                if (!para) para = element(fragment, 'p');
                else element(para, 'br');
                inline(para, line);
                index++;
                continue;
            }
            para = null;
        }
        parent.classList.add('ca-markdown');
        parent.replaceChildren(fragment);
    }

    window.CanvasAgentMarkdown = {render};
})();

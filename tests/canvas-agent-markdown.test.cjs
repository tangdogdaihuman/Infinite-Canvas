const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');
const vm = require('node:vm');

const context = vm.createContext({window:{}, URL});
vm.runInContext(fs.readFileSync(path.join(__dirname, '../static/js/canvas-agent-markdown.js'), 'utf8'), context);

// Only the text-safe DOM operations used by the renderer are available here.
class Node {
    constructor(tag, doc) {
        this.tag = tag;
        this.ownerDocument = doc;
        this.children = [];
        this.classList = new Set();
    }
    append(...nodes) {
        for (const node of nodes) {
            if (node.tag === '#fragment') this.children.push(...node.children.splice(0));
            else this.children.push(node);
        }
    }
    replaceChildren(...nodes) { this.children.length = 0; this.append(...nodes); }
    set textContent(value) { this.replaceChildren(value); }
    get textContent() { return this.children.map(child => typeof child === 'string' ? child : child.textContent).join(''); }
    all(tag) {
        return this.children.flatMap(child => typeof child === 'string' ? [] : [
            ...(child.tag === tag ? [child] : []), ...child.all(tag)
        ]);
    }
}

function render(source) {
    const doc = {
        createDocumentFragment:() => new Node('#fragment', doc),
        createElement:tag => new Node(tag, doc)
    };
    const parent = doc.createElement('article');
    context.window.CanvasAgentMarkdown.render(parent, source);
    return parent;
}

test('formats Chinese paragraphs, headings, bold text and nested lists', () => {
    const box = render('## 画布方案\r\n\r\n第一段含**重点**。\n下一行\n\n3. 检查节点\n   - 读取 `node_id`\n   - 创建节点\n4. 完成');
    assert.ok(box.classList.has('ca-markdown'));
    assert.equal(box.all('h2')[0].textContent, '画布方案');
    assert.equal(box.all('p').length, 1);
    assert.equal(box.all('br').length, 1);
    assert.equal(box.all('strong')[0].textContent, '重点');
    assert.equal(box.all('ol')[0].start, 3);
    assert.equal(box.all('ul')[0].all('li').length, 2);
    assert.equal(box.all('code')[0].textContent, 'node_id');
});

test('parses aligned tables with escaped pipes, empty cells and inline code', () => {
    const box = render('| 名称 | 内容 | 备注 |\n|:---|:---:|---:|\n| **节点** | a\\|b | `x|y` |\n| 普通 | | 结束 |');
    assert.equal(box.all('table').length, 1);
    assert.deepEqual(box.all('th').map(node => node.className), ['ca-md-align-left','ca-md-align-center','ca-md-align-right']);
    assert.equal(box.all('th')[0].scope, 'col');
    assert.deepEqual(box.all('td').map(node => node.textContent), ['节点','a|b','x|y','普通','','结束']);
    assert.equal(box.all('strong')[0].textContent, '节点');
    assert.equal(box.all('code')[0].textContent, 'x|y');
});

test('keeps raw HTML, unclosed delimiters and unsupported link destinations literal', () => {
    const source = '<iframe src="/private"> [打开](javascript:alert(1)) ![图](data:text/plain,hello) **未关闭';
    const box = render(source);
    assert.equal(box.textContent, source);
    assert.equal(box.all('iframe').length, 0);
    assert.equal(box.all('a').length, 0);
    const links = render('[参考](https://example.com/wiki/A_(B)) ![图片](https://example.com/image.png)');
    assert.equal(links.all('img').length, 0);
    assert.deepEqual(links.all('a').map(a => a.textContent), ['参考','图片']);
    assert.equal(links.all('a')[0].href, 'https://example.com/wiki/A_(B)');
    assert.equal(links.all('a')[0].rel, 'noopener noreferrer');
});

test('fences preserve literal content, even when the closing fence is missing', () => {
    const src = '~~~js\nconst el = "<script>";\n**示例**\n~~\n~~~~';
    const box = render(src);
    assert.equal(box.all('pre')[0].textContent, 'const el = "<script>";\n**示例**\n~~');
    assert.equal(box.all('strong').length, 0);
    assert.equal(render('```\n一\n二').all('code')[0].textContent, '一\n二');
    const malformed = render('a | b\n---|bad\nc | d');
    assert.equal(malformed.all('table').length, 0);
    assert.equal(malformed.all('br').length, 2);
});

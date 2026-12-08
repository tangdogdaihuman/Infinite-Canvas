const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');
const vm = require('node:vm');

function nativeGraph(kind) {
    const prefix = kind === 'classic' ? '' : 'smart-';
    const nodes = [{id:'hub', type:prefix+'group', title:'wide graph', x:0, y:0, items:[]}];
    const links = [];
    const selected = new Set();
    for (let i = 0; i < 265; i++) {
        const id = 'leaf-' + i;
        nodes.push({id, type:prefix+'prompt', x:i, y:i, text:i === 244 ? 'A'.repeat(3000) + '🧭Needle' + 'B'.repeat(4900) : 'Leaf ' + i});
        if (i < 135) selected.add(id);
        if (i % 2 === 0) nodes[0].items.push(id);
        links.push(i < 100 ? {from:id,to:'hub'} : {from:'hub',to:id,kind:'input'});
    }
    const noop = () => {};
    const env = vm.createContext({
        window:{}, URL, location:{origin:'http://canvas.test'}, nodes, connections:links,
        canvas:{id:'c1',title:'large',connections:links}, selected, selectedNodeIds:() => [...selected],
        viewport:{x:0,y:0,scale:1}, shell:{clientWidth:1000,clientHeight:600},
        currentWorldViewRect:() => ({x:0,y:0,w:1000,h:600}),
        estimatedNodeRect:() => ({w:200,h:160}), nodeRect:() => ({width:200,height:160}),
        isSmartImageNode:n => !n.type || n.type === 'smart-image', isSmartRunnableNode:() => false,
        isSmartGroupNode:n => n.type === 'smart-group', canvasArrangeAtoms:noop, arrangeIdsByConnections:noop,
        smartArrangeAtoms:noop, arrangeSmartIdsByConnections:noop, pushUndo:noop, render:noop, saveCanvas:noop
    });
    for (const name of ['canvas-agent-bridge', 'canvas-agent-' + kind]) {
        vm.runInContext(fs.readFileSync(path.join(__dirname, '../static/js', name + '.js'), 'utf8'), env);
    }
    return {api:env.window.CanvasAgentEditor, nodes, links, selected, prefix};
}

for (const kind of ['classic','smart']) {
    test(kind + ' connection pages cover a 265-edge hub in both directions without node or schema duplication', async () => {
        const {api,links} = nativeGraph(kind);
        for (const [args,expected] of [
            [{}, links],
            [{node_id:'hub'}, links],
            [{node_id:'hub',direction:'incoming'}, links.filter(e => e.to === 'hub')],
            [{node_id:'hub',direction:'outgoing'}, links.filter(e => e.from === 'hub')]
        ]) {
            let offset = 0;
            const result = [];
            do {
                const page = await api.execute('list_connections', {...args,offset,limit:37});
                assert.equal(page.totalConnections,265);
                assert.equal(page.matchedConnections,expected.length);
                assert.equal(page.nodes,undefined);
                assert.equal(page.types,undefined);
                result.push(...page.connections.map(({from,to}) => [from,to]));
                offset = page.next_offset;
            } while (offset !== null);
            assert.deepEqual(result,expected.map(({from,to}) => [from,to]));
        }
        await assert.rejects(api.execute('list_connections',{direction:'incoming'}));
        await assert.rejects(api.execute('list_connections',{node_id:'removed'}));
    });

    test(kind + ' search finds text past the preview, filters selection and group, and reads every character', async () => {
        const {api,nodes,selected,prefix} = nativeGraph(kind);
        const query = await api.execute('inspect_canvas',{query:'needle',type:prefix+'prompt'});
        assert.equal(query.matchedNodes,1);
        assert.equal(query.nodes[0].id,'leaf-244');
        assert.equal(query.next_offset,null);
        assert.equal(query.connections,undefined);
        assert.equal((await api.execute('inspect_canvas',{query:'needle',selected_only:true})).matchedNodes,0);
        assert.equal((await api.execute('inspect_canvas',{selected_only:true})).matchedNodes,selected.size);
        const group = await api.execute('inspect_canvas',{group_id:'hub',offset:130,limit:5});
        assert.deepEqual(Array.from(group.nodes,n => n.id),['leaf-260','leaf-262','leaf-264']);
        assert.equal(group.next_offset,null);
        const detail = await api.execute('inspect_canvas',{id:'leaf-244'});
        assert.ok(detail.node.truncated_fields.includes('text'));
        let text = '', offset = 0;
        do {
            const chunk = await api.execute('inspect_canvas',{id:'leaf-244',field:'text',text_offset:offset});
            text += chunk.text;
            assert.equal(chunk.text_offset,offset);
            assert.ok(chunk.text.length <= 3000);
            offset = chunk.next_text_offset;
        } while (offset !== null);
        assert.equal(text,nodes.find(n => n.id === 'leaf-244').text);
        await assert.rejects(api.execute('inspect_canvas',{id:'hub',field:'internalSettings'}));
        await assert.rejects(api.execute('inspect_canvas',{field:'text'}));
    });

    test(kind + ' automatic context stays bounded for wide graphs and many selected nodes', () => {
        const {api,selected} = nativeGraph(kind);
        const initial = api.overview({includeTypes:true});
        assert.equal(initial.selected_count,selected.size);
        assert.ok(initial.selected.length < selected.size);
        assert.ok(initial.nodes.length <= 8);
        assert.equal(initial.totalConnections,265);
        assert.equal(initial.connections,undefined);
        assert.equal(typeof initial.types,'object');
        const followup = api.overview({includeTypes:false});
        assert.equal(followup.nodes,undefined);
        assert.equal(followup.types,undefined);
        assert.equal(followup.totalNodes,266);
        assert.ok(JSON.stringify(followup).length < 3000);
    });
}

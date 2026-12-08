(function(global){
    function equal(left, right){
        if(left === right) return true;
        if(!left || !right || typeof left !== 'object' || typeof right !== 'object') return false;
        if(Array.isArray(left) !== Array.isArray(right)) return false;
        const keys = Object.keys(left);
        return keys.length === Object.keys(right).length &&
            keys.every(key => Object.prototype.hasOwnProperty.call(right, key) && equal(left[key], right[key]));
    }

    function mergeFields(preferred, other, base = {}){
        const keys = new Set([...Object.keys(preferred), ...Object.keys(other)]);
        const entries = [];
        for(const key of keys){
            const hasPreferred = Object.prototype.hasOwnProperty.call(preferred, key);
            const hasOther = Object.prototype.hasOwnProperty.call(other, key);
            const hasBase = Object.prototype.hasOwnProperty.call(base, key);
            const keepOther = hasPreferred === hasBase && equal(preferred[key], base[key]);
            if(keepOther ? hasOther : hasPreferred){
                entries.push([key, keepOther ? other[key] : preferred[key]]);
            }
        }
        return Object.fromEntries(entries);
    }

    function mergeItems(base, local, remote, keyFor, resolveConflict = mergeFields, comparable = item => item){
        const index = items => new Map(items.filter(Boolean).map(item => [keyFor(item), item]));
        const previous = index(base);
        const here = index(local);
        const there = index(remote);
        const merged = [];

        for(const key of new Set([...here.keys(), ...there.keys()])){
            const baseItem = previous.get(key);
            const before = comparable(baseItem);
            const localItem = here.get(key);
            const remoteItem = there.get(key);
            const localValue = comparable(localItem);
            const remoteValue = comparable(remoteItem);
            let item;

            if(equal(localValue, remoteValue) || equal(remoteValue, before)) item = localItem;
            else if(equal(localValue, before)) item = remoteItem;
            else if(localItem && remoteItem) item = resolveConflict(localItem, remoteItem, baseItem);

            if(item) merged.push(item);
        }
        return merged;
    }

    function mergeLogs(base, local, remote){
        const keyFor = item => item.id || JSON.stringify(item);
        return mergeItems(base, local, remote, keyFor)
            .sort((a,b) => Number(b.createdAt || 0) - Number(a.createdAt || 0))
            .slice(0, 500);
    }

    function rebaseHistory(history, before, after, connectionKey){
        const nodesChanged = !equal(before.nodes, after.nodes);
        const connectionsChanged = !equal(before.connections, after.connections);
        if(!nodesChanged && !connectionsChanged) return;
        const preferNew = (previous, current, base) => mergeFields(current, previous, base);
        for(const state of history){
            if(nodesChanged){
                state.nodes = structuredClone(mergeItems(before.nodes, state.nodes, after.nodes, node => node.id, preferNew));
            }
            const nodeIds = new Set(state.nodes.map(node => node.id));
            const connections = connectionsChanged
                ? mergeItems(before.connections, state.connections, after.connections, connectionKey, preferNew)
                : state.connections;
            state.connections = structuredClone(connections.filter(connection => nodeIds.has(connection.from) && nodeIds.has(connection.to)));
        }
    }

    function arrangeAtoms(ids, nodes, membersOf){
        const known = new Set(nodes.map(node => node.id));
        const parent = new Map();
        for(const node of nodes){
            for(const memberId of membersOf(node)){
                if(memberId !== node.id && known.has(memberId) && !parent.has(memberId)) parent.set(memberId, node.id);
            }
        }
        const resolved = new Map();
        function atomFor(id){
            const path = new Map();
            let current = id;
            while(parent.has(current) && !resolved.has(current)){
                if(path.has(current)){
                    // Keep a stable representative when older group data contains a cycle.
                    current = [...path.keys()].slice(path.get(current)).sort()[0];
                    break;
                }
                path.set(current, path.size);
                current = parent.get(current);
            }
            const atom = resolved.get(current) ?? current;
            for(const memberId of path.keys()) resolved.set(memberId, atom);
            return atom;
        }
        return {ids:[...new Set(ids.filter(id => known.has(id)).map(atomFor))], atomFor};
    }

    function arrangeDepths(ids, links, atomFor){
        const depth = new Map(ids.map(id => [id, 0]));
        const incoming = new Map(ids.map(id => [id, 0]));
        const outgoing = new Map(ids.map(id => [id, new Set()]));
        for(const link of links){
            const from = atomFor(link.from), to = atomFor(link.to);
            const targets = outgoing.get(from);
            if(from === to || !targets || !incoming.has(to) || targets.has(to)) continue;
            targets.add(to);
            incoming.set(to, incoming.get(to) + 1);
        }
        const queue = ids.filter(id => incoming.get(id) === 0);
        for(let i = 0; i < queue.length; i++){
            const id = queue[i];
            for(const to of outgoing.get(id)){
                depth.set(to, Math.max(depth.get(to), depth.get(id) + 1));
                incoming.set(to, incoming.get(to) - 1);
                if(incoming.get(to) === 0) queue.push(to);
            }
        }
        // Connections in a cycle have no consistent left-to-right order.
        for(const id of ids){
            if(incoming.get(id) > 0) depth.set(id, 0);
        }
        return depth;
    }

    async function submitImageBatch(count, submit){
        const attempts = await Promise.allSettled(Array.from({length:count}, async () => {
            const task = await submit();
            if(!task?.task_id) throw new Error('服务未返回任务 ID');
            return task;
        }));
        const tasks = attempts.filter(result => result.status === 'fulfilled').map(result => result.value);
        if(!tasks.length) throw attempts[0].reason;
        const submissionIssue = tasks.length === count ? '' : `本批请求 ${count} 个，已收到 ${tasks.length} 个任务 ID；请先核对已受理的结果，再补跑缺少的数量。`;
        return {tasks, submissionIssue};
    }

    global.CanvasSync = {equal, mergeFields, mergeItems, mergeLogs, rebaseHistory, arrangeAtoms, arrangeDepths, submitImageBatch};
})(window);

/* Keep complete tool exchanges together when preparing a model request. */
(() => {
    'use strict';
    const MAX_MESSAGES = 150;
    const MAX_CHARS = 440000;
    const RETRY_TARGET = 36000;

    function pick(source, keys) {
        return Object.fromEntries(keys.filter(key => Object.hasOwn(source,key)).map(key => [key,source[key]]));
    }

    function smallerRead() {
        return JSON.stringify({truncated:true,error:'单条记录超出本次工具回传空间。请单独调用该查询，缩小范围后重试。'});
    }

    function fitPrefix(value, limit, encode) {
        let low = 1, high = value.length, best;
        while (low <= high) {
            const count = Math.floor((low+high)/2);
            const text = value.slice(0,count).replace(/[\uD800-\uDBFF]$/, '');
            const encoded = encode(text);
            if (encoded.length <= limit) {
                if (text) best = encoded;
                low = count+1;
            } else high = count-1;
        }
        return best;
    }

    function rowIdentity(row) {
        const identity = pick(row,['id','ref','type','from','to','kind','control','model','provider_id','library_id','category_id','accepts_media']);
        if (!Object.keys(identity).length && typeof row.name === 'string') return {name:row.name};
        return Object.keys(identity).length ? identity : row;
    }

    function fitPage(result, limit) {
        const page = {...pick(result,['id','kind','offset','total','matchedNodes','totalNodes','matchedConnections','totalConnections','category_offset','category_total']),truncated:true};
        const streams = [];
        for (const key of ['nodes','connections','controls','items','categories']) {
            if (!Array.isArray(result[key])) continue;
            const categories = key === 'categories';
            streams.push({key, rows:result[key], start:(categories ? result.category_offset : result.offset) || 0,
                cursor:categories ? 'next_category_offset' : 'next_offset'});
            page[key] = [];
        }
        function encode() {
            for (const {key,rows,start,cursor} of streams) {
                page[cursor] = page[key].length < rows.length ? start+page[key].length : result[cursor] ?? null;
            }
            return JSON.stringify(page);
        }
        // Reserve one identifiable row for every nonempty cursor before spending space on descriptions.
        for (const {key,rows} of streams) if (rows.length) page[key].push(rowIdentity(rows[0]));
        let best = encode();
        if (best.length > limit) return smallerRead();
        for (const {key,rows} of streams) {
            if (!rows.length) continue;
            const compact = page[key][0];
            page[key][0] = rows[0];
            const full = encode();
            if (full.length <= limit) best = full;
            else page[key][0] = compact;
        }
        let any = true;
        while (any) {
            any = false;
            for (const stream of streams) {
                const {key,rows} = stream;
                if (stream.full || page[key].length >= rows.length) continue;
                page[key].push(rows[page[key].length]);
                const full = encode();
                if (full.length <= limit) { best = full; any = true; }
                else { page[key].pop(); stream.full = true; }
            }
        }
        return best;
    }

    function fitReceipt(result, limit) {
        const receipt = {...pick(result,['ok','action','status','run','output_node_id','updated','created','connected','id','already_applied','matches']),truncated:true};
        if (Array.isArray(result.candidate_ids)) {
            receipt.candidate_ids = [];
            for (const id of result.candidate_ids) {
                receipt.candidate_ids.push(id);
                if (JSON.stringify(receipt).length > limit) { receipt.candidate_ids.pop(); break; }
            }
        }
        if (result.node) {
            receipt.node = pick(result.node,['id','type']);
            // Include small facts first. A large text field must not hide coordinates or the real node ID.
            const fields = Object.entries(result.node).sort((a,b) => JSON.stringify(a[1] ?? null).length - JSON.stringify(b[1] ?? null).length);
            for (const [key,value] of fields) {
                if (Object.hasOwn(receipt.node,key)) continue;
                receipt.node[key] = value;
                if (JSON.stringify(receipt).length > limit) delete receipt.node[key];
            }
        }
        if (Array.isArray(result.nodes)) {
            const mapping = JSON.stringify({...receipt,nodes:result.nodes.map(rowIdentity)});
            if (mapping.length <= limit) return mapping;
        }
        if (Array.isArray(result.node_ids)) {
            const ids = JSON.stringify({...receipt,node_ids:result.node_ids});
            if (ids.length <= limit) return ids;
            receipt.node_ids = [];
            receipt.omitted_ids = result.node_ids.length;
            for (const id of result.node_ids) {
                receipt.node_ids.push(id);
                receipt.omitted_ids--;
                if (JSON.stringify(receipt).length > limit) { receipt.node_ids.pop(); receipt.omitted_ids++; break; }
            }
        }
        const encoded = JSON.stringify(receipt);
        if (encoded.length <= limit) return encoded;
        if(!result.ok) return smallerRead();
        // Source details may be larger than the entire budget; retain the actual generation outcome.
        const outcome = {ok:true,truncated:true,...pick(result,['run','output_node_id'])};
        if(JSON.stringify(outcome).length <= limit && result.run) return JSON.stringify(outcome);
        return JSON.stringify({ok:true,truncated:true,...pick(result,['run']),note:'请重新读取画布核对操作结果。'});
    }

    function toolContent(result, callCount = 1, maxLength = 12000, name = '') {
        const limit = Math.max(200, Math.min(maxLength, 12000, Math.floor(120000 / callCount)));
        const text = JSON.stringify(result ?? {ok:true});
        if (text.length <= limit) return text;
        if (typeof result.text === 'string' && Number.isInteger(result.text_offset)) {
            return fitPrefix(result.text,limit,text => JSON.stringify({...result,truncated:true,text,next_text_offset:result.text_offset+text.length})) || smallerRead();
        }
        if (name === 'delegate_task' && typeof result.result === 'string') {
            const counts = pick(result,['ok','mode','tool_calls','failed_tools']);
            return fitPrefix(result.result,limit,text => JSON.stringify({...counts,truncated:true,result:text})) || JSON.stringify({...counts,truncated:true});
        }
        if (name === 'delegate_task' && Array.isArray(result.completed_actions) && typeof result.error === 'string') {
            const error = fitPrefix(result.error,Math.floor(limit/2),text => JSON.stringify({error:text}));
            const receipt = {error:error ? JSON.parse(error).error : '子任务失败',truncated:true,completed_actions:[],
                omitted_actions:result.completed_actions.length};
            for (const action of result.completed_actions.slice().reverse()) {
                receipt.completed_actions.unshift(action);
                receipt.omitted_actions--;
                if (JSON.stringify(receipt).length > limit) { receipt.completed_actions.shift(); receipt.omitted_actions++; }
            }
            return JSON.stringify(receipt);
        }
        if (result.error || result.ok === false) {
            const error = typeof result.error === 'string' ? result.error : '工具未完成';
            return fitPrefix(error,limit,text => JSON.stringify({ok:false,truncated:true,error:text})) ||
                JSON.stringify({ok:false,truncated:true,error:'工具未完成'});
        }
        if (Number.isInteger(result.offset) && ['nodes','connections','controls','items'].some(key => Array.isArray(result[key]))) return fitPage(result,limit);
        if (result.node || result.ok || name === 'save_asset') return fitReceipt(result,limit);
        return JSON.stringify({
            truncated:true,
            preview:text.slice(0, Math.floor((limit - 64) / 2)).replace(/[\uD800-\uDBFF]$/, '')
        });
    }

    function resultBudget(context, instruction, message, progress) {
        const calls = message.tool_calls || [];
        const slots = calls.map(call => ({role:'tool', tool_call_id:call.id, content:''}));
        const cost = JSON.stringify({context, instruction, message, slots, progress}).length + 24000;
        // Tool content is JSON inside the request. Reserve space for escaping and graph changes.
        const perCall = Math.floor((MAX_CHARS - cost) / Math.max(1, calls.length) / 2);
        if (calls.length + 2 > MAX_MESSAGES || perCall < 200) {
            throw Error('这批工具参数或推理状态太大，尚未执行。请分批处理后重试。');
        }
        return perCall;
    }

    function request(context, instruction, previousTurns, rounds, progress, stepsRemaining) {
        const run = {steps_remaining:stepsRemaining};
        const state = {...context, execution:run};
        const contextSize = JSON.stringify(state).length;
        const progressSize = JSON.stringify(progress).length + 80;
        let count = 1;
        let chars = contextSize + JSON.stringify(instruction).length + progressSize;
        if (chars > MAX_CHARS) throw Error('当前画布数据太大，请缩小检查范围后重试。');
        function latestGroups(groups) {
            let index = groups.length;
            while (index > 0) {
                const group = groups[index - 1];
                const size = JSON.stringify(group).length;
                if (count + group.length > MAX_MESSAGES || chars + size > MAX_CHARS) break;
                count += group.length;
                chars += size;
                index--;
            }
            return groups.slice(index);
        }
        const keptRounds = latestGroups(rounds);
        if (rounds.length && !keptRounds.length) {
            throw Error('画布数据增长后无法继续回传最近的工具结果。已执行的操作已保留，可分批继续。');
        }
        // Retain earlier conversation only after the current instruction and tool exchanges fit.
        const earlier = latestGroups(previousTurns);
        if (keptRounds.length < rounds.length) {
            run.earlier_tool_results = progress;
        }
        return {context:state, messages:[...earlier.flat(), instruction, ...keptRounds.flat()]};
    }

    function excerpt(text, limit) {
        if (typeof text !== 'string' || text.length <= limit) return text;
        return text.slice(0,limit-1).replace(/[\uD800-\uDBFF]$/, '') + '…';
    }

    function recoveryNode(node, detail=false) {
        const brief = pick(node,['id','ref','type','x','y','bounds','member_count','member_ids','running','runStatus']);
        for (const key of ['name','title','text','promptDraftText','outputText','runError']) {
            if (typeof node[key] === 'string' && node[key]) brief[key] = excerpt(node[key],100);
        }
        if (node.match) brief.match = {field:node.match.field, excerpt:excerpt(node.match.excerpt,100)};
        if (detail) {
            for (const [field,value] of Object.entries(node)) {
                if (Object.hasOwn(brief,field)) continue;
                if (typeof value === 'boolean' || typeof value === 'number') brief[field] = value;
                else if (typeof value === 'string') brief[field] = excerpt(value,150);
            }
            if (node.editableFields) brief.editableFields = node.editableFields;
        }
        return brief;
    }

    const isReadTool = name => name === 'inspect_canvas' || name.startsWith('list_');

    function recoveryFact(call, reply) {
        const name = call.function.name;
        let args = {}, data;
        try { args = JSON.parse(call.function.arguments) || {}; } catch { /* The receipt carries the validation error. */ }
        try { data = JSON.parse(reply.content); } catch { data = {preview:excerpt(reply.content,500)}; }
        if (!data || typeof data !== 'object') data = {value:data};
        // Keep identifiers and fields used for downstream decisions. Bulk write arguments may contain
        // tens of thousands of coordinates or prompt characters that were already applied.
        const params = pick(args,isReadTool(name)
            ? ['id','query','type','selected_only','group_id','field','text_offset','offset','limit','node_id','direction','library_id','category_id','category_offset','provider_id','kind']
            : ['id','from','to','type','scope','control','cascade','mode']);
        if (JSON.stringify(data).length <= 900) return {tool:name,params,result:data};
        const result = {...data,truncated:true};
        if (data.node) result.node = recoveryNode(data.node,true);
        if (Array.isArray(data.nodes)) result.nodes = data.nodes.map(n => recoveryNode(n));
        if (Array.isArray(data.items)) result.items = data.items.map(row => ({...rowIdentity(row),
            ...(row.name ? {name:excerpt(row.name,100)} : {})}));
        if (Array.isArray(data.controls)) result.controls = data.controls.map(row => ({
            ...rowIdentity(row),label:excerpt(row.label,100),...(row.value !== undefined ? {value:excerpt(row.value,100)} : {})}));
        if (Array.isArray(data.categories)) result.categories = data.categories.map(row => ({
            ...rowIdentity(row),category:excerpt(row.category,100)}));
        for (const key of ['text','preview','error','result']) {
            if (typeof result[key] === 'string') result[key] = excerpt(result[key], key === 'result' ? 1600 : 600);
        }
        if (Number.isInteger(data.text_offset) && typeof data.text === 'string' && data.text.length > 600) {
            result.text = data.text.slice(0,600).replace(/[\uD800-\uDBFF]$/, '');
            result.next_text_offset = data.text_offset + result.text.length;
        }
        if (!isReadTool(name) && Array.isArray(result.nodes) && Array.isArray(result.node_ids) &&
            result.nodes.length === result.node_ids.length && result.nodes.every((n,i) => n.id === result.node_ids[i])) {
            delete result.node_ids;
        }
        return {tool:name,params,result};
    }

    function observationsOf(group) {
        const assistant = group[0];
        const replies = new Map(group.slice(1).filter(reply => reply.role === 'tool').map(reply => [reply.tool_call_id,reply]));
        return (assistant?.tool_calls || []).filter(call => replies.has(call.id)).map(call => recoveryFact(call,replies.get(call.id)));
    }

    function recoveryRequest(context, instruction, previousTurns, rounds, progress, stepsRemaining) {
        const state = pick(context,['id','kind','title','selected','selected_count','viewport','totalNodes','totalConnections',
            'node_types','types','ports','commonFields','conversation_summary','interrupted_runs']);
        if (context.nodes) state.nodes = context.nodes.slice(0,8).map(n => recoveryNode(n));
        const past = [...(context.previous_conversation?.turns || [])];
        for (const group of previousTurns.slice(-2)) {
            const user = group.find(m => m.role === 'user');
            const answer = group.slice().reverse().find(m => m.role === 'assistant' && !m.tool_calls?.length);
            if (user) past.push({user:user.content,result:answer?.content || ''});
        }
        if (past.length) state.previous_conversation = {turns:past.slice(-2).map(t => ({
            user:excerpt(t.user,500), result:excerpt(t.result,900)
        }))};
        const recovery = {note:'超时后继续同一指令。以下是已返回的工具结果。请核对已完成操作，避免重复执行。需要详情时使用原查询条件。',
            actions:[],observations:[]};
        if (progress?.completed_actions?.length) recovery.completed_actions = progress.completed_actions;
        if (progress?.recent?.length) recovery.recent = progress.recent.slice(-6).map(line => excerpt(line,240));
        state.execution = {steps_remaining:stepsRemaining,recovery};

        // Preserve the last complete exchange verbatim whenever possible, including opaque provider
        // state. For a wide batch, only its tool result bodies are summarized; call IDs stay paired.
        const last = rounds.at(-1) || [];
        const calls = last[0]?.tool_calls || [];
        const complete = calls.length > 0 && last.length === calls.length+1 && calls.every((c,i) =>
            last[i+1].role === 'tool' && last[i+1].tool_call_id === c.id);
        let retained = [];
        if (complete && last.length < MAX_MESSAGES && JSON.stringify(last[0]).length <= RETRY_TARGET/2) {
            if (JSON.stringify(last).length <= RETRY_TARGET/2) retained = last;
            else {
                const compact = [last[0],...calls.map((call,i) => ({...last[i+1],
                    content:JSON.stringify(recoveryFact(call,last[i+1]).result)}))];
                if (JSON.stringify(compact).length <= RETRY_TARGET) retained = compact;
            }
        }
        const reads = new Map();
        function record(fact,replayed) {
            if (isReadTool(fact.tool)) {
                const key = JSON.stringify([fact.tool,Object.entries(fact.params).sort(([a],[b]) => a.localeCompare(b)),!!fact.result.error || fact.result.ok === false]);
                reads.delete(key);
                if (!replayed) reads.set(key,fact);
            } else if (!replayed) recovery.actions.push(fact);
        }
        for (let i=0;i<rounds.length;i++) {
            const replayed = retained.length > 0 && i === rounds.length-1;
            for (const fact of observationsOf(rounds[i])) record(fact,replayed);
        }
        const packet = {context:state,messages:[instruction,...retained]};
        let used = JSON.stringify(packet).length;
        // If the exact current assistant state cannot fit alongside nonrepeatable operations, keep its
        // actual receipts in context and start a fresh model exchange. Never splice opaque reasoning.
        if (used > MAX_CHARS-2000 && retained.length) {
            packet.messages = [instruction];
            for (const fact of observationsOf(last)) record(fact,false);
            used = JSON.stringify(packet).length;
        }
        if (used > MAX_CHARS-2000) throw Error('已执行操作的回执超出恢复空间。请重新核对当前画布后继续。');
        const kept = [];
        for (const fact of [...reads.values()].reverse()) {
            let entry = fact;
            let size = JSON.stringify(entry).length+1;
            if (used+size > RETRY_TARGET) {
                // The page can be reread from its original arguments. Its outgoing cursor described
                // the original page and must never be presented as delivering omitted row details.
                entry = {tool:fact.tool,params:fact.params,details_omitted:true,result:pick(fact.result,
                    ['id','node_id','field','offset','matchedNodes','matchedConnections','totalNodes','totalConnections','total','next_offset','next_text_offset','error'])};
                size = JSON.stringify(entry).length+1;
            }
            if (used+size > MAX_CHARS-1000) { recovery.omitted_queries = reads.size-kept.length; break; }
            kept.push(entry);
            used += size;
        }
        recovery.observations = kept.reverse();
        return packet;
    }

    window.CanvasAgentProtocol = {request, recoveryRequest, toolContent, resultBudget};
})();

/* A delegated task has its own tool exchanges and always targets the parent turn's canvas. */
(() => {
    'use strict';
    const READ_TOOLS = new Set(['inspect_canvas','list_connections','list_node_controls','list_assets','list_workflows','list_models']);
    const MAX_STEPS = 6;
    const MAX_CALLS = 24;

    function completedAction(tool,args={},result){
        const item = {tool};
        // Only include known identifiers, counters and execution states in failure reports.
        const id = value => typeof value === 'string' && /^[\p{L}\p{N}_.:-]{1,96}$/u.test(value) &&
            !/^(sk-|gh[pousr]_|github_pat_|bearer[_.:-])/i.test(value);
        const returned = Array.isArray(result?.node_ids) ? result.node_ids : [result?.node?.id || result?.id || args.id];
        const ids = [...new Set(returned.filter(id))];
        if(tool === 'save_asset'){
            if(id(result?.id)) item.asset_id = result.id;
        } else if(ids.length){
            item.node_ids = ids.slice(0,16);
            if(ids.length > 16) item.omitted_ids = ids.length - 16;
        }
        if(tool === 'connect_nodes' || tool === 'disconnect_nodes'){
            if(id(args.from)) item.from = args.from;
            if(id(args.to)) item.to = args.to;
        }
        if(id(result?.output_node_id)) item.output_node_id = result.output_node_id;
        if(['completed','pending','needs_query','invoked'].includes(result?.run)) item.run = result.run;
        if(['dispatched','saved'].includes(result?.status)) item.status = result.status;
        for(const key of ['updated','created','connected']){
            if(Number.isSafeInteger(result?.[key]) && result[key] >= 0) item[key] = result[key];
        }
        return item;
    }

    const REPLAY_SENSITIVE = new Set(['create_node','build_graph','duplicate_node','run_node','undo','save_asset']);
    function recoveryKey(name,args){
        if(!args || typeof args !== 'object' || Array.isArray(args)) return '';
        if(!REPLAY_SENSITIVE.has(name) && !(name === 'use_node_control' && !Object.hasOwn(args,'value'))) return '';
        // A provider can assign a fresh call ID and reorder fields when resending the same edit.
        if(name === 'run_node'){
            if(typeof args.id !== 'string' || (args.cascade !== undefined && typeof args.cascade !== 'boolean') ||
                Object.keys(args).some(key => key !== 'id' && key !== 'cascade')) return '';
            args = {id:args.id,cascade:args.cascade === true};
        }
        return name+' '+JSON.stringify(args,(_,v) => {
            if(!v || typeof v !== 'object' || Array.isArray(v)) return v;
            return Object.fromEntries(Object.keys(v).sort().map(key => [key,v[key]]));
        });
    }
    function rememberApplied(map,key,callId,receipt){
        if(key) map.set(key,[...(map.get(key) || []),{callId,receipt}]);
    }
    function reusedResult(map,key,callId){
        const matches = key && map?.get(key);
        if(!matches?.length) return null;
        const sameCall = matches.length === 1 ? matches : matches.filter(item => item.callId === callId);
        const exact = sameCall.length === 1 ? sameCall[0] : null;
        if(exact) return {...exact.receipt,already_applied:true};
        const candidates = sameCall.length ? sameCall : matches;
        const ids = candidates.flatMap(({receipt:r}) => [
            ...(r.node_ids || []), ...(r.nodes || []).map(node => node.id), r.node?.id,r.output_node_id,r.id
        ]).filter(Boolean);
        return {ok:true,already_applied:true,matches:candidates.length,candidate_ids:[...new Set(ids)],
            note:'之前有多次相同操作。请先核对已有结果再选择对应 ID。'};
    }

    async function run(options){
        const completedActions = [];
        try { return await runTask(options,completedActions); }
        catch(error){
            if(error && typeof error === 'object' && error.name !== 'AbortError' && (error.status === 504 || completedActions.length)){
                error.completedActions = completedActions.slice();
            }
            throw error;
        }
    }
    async function runTask({mode,task,overview,ask,execute,latest,notify,instruction},completedActions){
        if(mode !== 'explore' && mode !== 'edit') throw Error('子任务模式无效');
        if(typeof task !== 'string' || !task.trim() || task.length > 4000) throw Error('请提供 1 至 4000 个字符的子任务');
        const original = typeof instruction === 'string' ? instruction : instruction?.content;
        if(typeof original !== 'string' || !original.trim()) throw Error('子任务缺少用户本轮的原始指令');
        const request = {role:'user',content:'请在本轮用户指令授权的范围内完成委派任务。\n' +
            JSON.stringify({original_user_instruction:original,delegated_task:task.trim()})};
        const protocol = window.CanvasAgentProtocol;
        const rounds = [];
        const recent = [];
        const savedMutations = new Map();
        let retryUsed = false;
        let used = 0, failed = 0;
        for(let step = 0; step < MAX_STEPS; step++){
            latest();
            const finish = step === MAX_STEPS-1 || used >= MAX_CALLS;
            const snapshot = typeof overview === 'function' ? overview({includeTypes:step === 0}) : overview;
            const progress = {tool_calls:used, failed_tools:failed, recent:recent.slice(-8)};
            const remaining = finish ? 0 : MAX_STEPS-1-step;
            const recovery = () => protocol.recoveryRequest(snapshot,request,[],rounds,{...progress,completed_actions:completedActions},remaining);
            let state = retryUsed ? recovery() : protocol.request(snapshot,request,[],rounds,progress,remaining);
            let message, replayable = null;
            try {
                ({message} = await ask({mode,...state,finish_only:finish}));
            } catch(error){
                latest();
                if(error?.status !== 504 || retryUsed) throw error;
                retryUsed = true;
                replayable = new Map(savedMutations);
                state = recovery();
                try { ({message} = await ask({mode,...state,finish_only:finish})); }
                catch(retryError){
                    latest();
                    throw retryError;
                }
            }
            latest();
            const calls = message.tool_calls || [];
            if(!calls.length){
                if(typeof message.content !== 'string' || !message.content.trim()) throw Error('子助手没有返回总结');
                return {ok:true,mode,result:message.content,tool_calls:used,failed_tools:failed};
            }
            if(finish || calls.length > MAX_CALLS-used) throw Error('子助手超出调用预算，本批工具尚未执行');
            const limit = protocol.resultBudget(state.context,request,message,progress);
            const exchange = [message];
            for(const call of calls){
                latest();
                const name = call.function.name;
                used++;
                let result;
                try {
                    const args = JSON.parse(call.function.arguments);
                    if(!args || typeof args !== 'object' || Array.isArray(args)) throw Error('工具参数应为对象');
                    const mutation = mode === 'edit' && name !== 'delegate_task' && !READ_TOOLS.has(name);
                    const key = mutation ? recoveryKey(name,args) : '';
                    const previous = reusedResult(replayable,key,call.id);
                    if(previous){
                        exchange.push({role:'tool',tool_call_id:call.id,content:protocol.toolContent(previous,calls.length,limit,name)});
                        continue;
                    }
                    notify(name,null,'pending');
                    if(name === 'delegate_task') throw Error('子助手只能直接使用画布工具');
                    if(mode === 'explore' && !READ_TOOLS.has(name)) throw Error('检查模式仅允许读取画布和目录');
                    latest();
                    result = await execute(name,args);
                    if(result?.error || result?.ok === false) throw Error(result.error || '工具未完成');
                    if(mutation) completedActions.push(completedAction(name,args,result));
                    if(key) rememberApplied(savedMutations,key,call.id,JSON.parse(protocol.toolContent(result,1,12000,name)));
                } catch(error){
                    try { latest(); }
                    catch(stopped){
                        notify(name,{error:stopped.message},'stopped');
                        throw stopped;
                    }
                    if(error?.name === 'AbortError'){
                        notify(name,{error:error.message},'stopped');
                        throw error;
                    }
                    result = {error:error?.message || '工具失败'};
                    failed++;
                }
                notify(name,result,result?.error ? 'failed' : 'done');
                latest();
                recent.push((result?.error ? '× ' : '✓ ') + name);
                exchange.push({role:'tool',tool_call_id:call.id,content:protocol.toolContent(result,calls.length,limit,name)});
            }
            rounds.push(exchange);
        }
    }
    window.CanvasAgentSubtask = {run,recoveryKey,completedAction,rememberApplied,reusedResult};
})();

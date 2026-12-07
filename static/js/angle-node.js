/* Camera controls shared by both canvas editors. */
window.CanvasAngle = (() => {
    const defaults = {angleYaw:0, anglePitch:0, angleDistance:4, angleEngine:'local'};
    const controls = [
        ['angleYaw', '水平旋转', 'Yaw', -90, 90, 1, '°'],
        ['anglePitch', '俯仰角', 'Pitch', -90, 90, 1, '°'],
        ['angleDistance', '镜头距离', 'Distance', 0.1, 8, 0.1, '']
    ];
    const label = (zh, en) => window.StudioI18n?.lang?.() === 'en' ? en : zh;
    function value(node, field, min, max){
        const n = Number(node[field] ?? defaults[field]);
        return Number.isFinite(n) ? Math.min(max, Math.max(min, n)) : defaults[field];
    }
    function prompt(node, extra=''){
        const yaw = value(node, 'angleYaw', -90, 90);
        const pitch = value(node, 'anglePitch', -90, 90);
        const distance = value(node, 'angleDistance', 0.1, 8);
        const directions = [];
        if(yaw) directions.push(`向${yaw > 0 ? '右' : '左'}旋转${Math.abs(yaw)}度`);
        if(pitch) directions.push(`${pitch > 0 ? '俯视' : '仰视'}${Math.abs(pitch)}度`);
        if(distance !== 4) directions.push(distance > 4 ? '使用广角镜头' : '使用特写镜头');
        return [extra.trim(), `将相机${directions.join('，') || '保持原位'}`].filter(Boolean).join('\n');
    }
    function html(node){
        const cloud = node.angleEngine === 'cloud';
        return `<div class="angle-controls">
            <div class="angle-stage" aria-hidden="true"><div class="angle-preview-card"><img hidden alt=""><i data-lucide="box"></i></div></div>
            <div class="angle-fields">${controls.map(([key, zh, en, min, max, step, unit]) => {
                const n = value(node, key, min, max);
                return `<label><span>${label(zh,en)}</span><input type="range" data-angle-field="${key}" data-unit="${unit}" min="${min}" max="${max}" step="${step}" value="${n}"><output>${n}${unit}</output></label>`;
            }).join('')}</div>
            <label class="angle-engine"><span>${label('生成引擎','Engine')}</span><select aria-label="${label('生成引擎','Engine')}"><option value="local" ${cloud?'':'selected'}>ComfyUI · ${label('本地','Local')}</option><option value="cloud" ${cloud?'selected':''}>ModelScope · ${label('云端','Cloud')}</option></select></label>
            <div class="angle-source-row"><span class="angle-source"></span><button type="button" class="angle-result" hidden>${label('查看结果','View result')}</button></div>
            <button type="button" class="angle-run gen-btn" ${node.running?'disabled':''}><i data-lucide="aperture"></i>${node.running ? label('生成中…','Generating…') : label('生成新视角','Generate view')}</button>
        </div>`;
    }
    function preview(root, node){
        const yaw = value(node, 'angleYaw', -90, 90);
        const pitch = value(node, 'anglePitch', -90, 90);
        const dist = value(node, 'angleDistance', 0.1, 8);
        root.querySelector('.angle-preview-card').style.transform = `perspective(220px) rotateX(${pitch * 0.75}deg) rotateY(${-yaw * 0.75}deg) scale(${1 + (4 - dist) / 13})`;
    }
    function updateSource(root, ref){
        const card = root.querySelector('.angle-preview-card');
        if(!card) return;
        const image = card.querySelector('img');
        const url = ref?.url;
        if(url) image.src = url; else image.removeAttribute('src');
        image.hidden = !url;
        root.querySelector('.angle-source').textContent = ref
            ? `${label('输入','Input')} · ${ref.name || label('已连接图片','Connected image')}`
            : label('连接一个图片节点作为输入','Connect an image node as input');
    }
    function bind(root, node, {ref, viewResult, save, run, undo}){
        const panel = root.querySelector('.angle-controls');
        panel.onmousedown = e => e.stopPropagation();
        panel.onclick = e => e.stopPropagation();
        updateSource(root, ref);
        const resultButton = panel.querySelector('.angle-result');
        resultButton.hidden = !viewResult;
        resultButton.onclick = viewResult || null;
        preview(root, node);
        for(const input of panel.querySelectorAll('[data-angle-field]')){
            input.onpointerdown = () => undo?.();
            input.oninput = () => {
                node[input.dataset.angleField] = Number(input.value);
                input.nextElementSibling.value = input.value + input.dataset.unit;
                preview(root, node);
                save();
            };
        }
        panel.querySelector('select').onchange = e => {
            undo?.();
            node.angleEngine = e.target.value;
            save();
        };
        panel.querySelector('.angle-run').onclick = run;
    }
    async function generate(node, ref, text, {clientId, comfyName, runLocal, request}){
        if(!ref?.url) throw new Error(label('请先连接一张图片','Connect an input image first'));
        if(node.angleEngine !== 'cloud'){
            const image = await comfyName(ref);
            const result = await runLocal({workflow_json:'2511.json', prompt:text, type:'angle', client_id:clientId,
                params:{'31':{image},'11':{prompt:text},'14':{seed:Math.floor(Math.random() * 1e15)}}});
            if(result.error) throw new Error(result.error);
            if(result.images?.length) return result.images;
        } else {
            let path = '/api/angle/generate';
            let body = {model:'Qwen/Qwen-Image-Edit-2511', type:'angle', prompt:text, image_urls:[ref.url], client_id:clientId};
            while(true){
                const response = await request(path, {method:'POST', headers:{'Content-Type':'application/json'}, body:JSON.stringify(body)});
                const data = await response.json().catch(() => ({}));
                if(!response.ok) throw new Error(typeof data.detail === 'string' ? data.detail : `ModelScope · HTTP ${response.status}`);
                if(data.url) return [data.url];
                if(data.status !== 'timeout' || !data.task_id) break;
                path = '/api/angle/poll_status';
                body = {task_id:data.task_id, client_id:clientId};
            }
        }
        throw new Error(label('角度控制没有返回图片','Angle Control returned no image'));
    }
    return {defaults, label, prompt, html, bind, updateSource, generate};
})();

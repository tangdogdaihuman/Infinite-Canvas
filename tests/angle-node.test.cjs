const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const context = {window:{}};
vm.runInNewContext(fs.readFileSync(path.join(__dirname, '../static/js/angle-node.js'), 'utf8'), context);
const angle = context.window.CanvasAngle;
const ref = {url:'/assets/example.png'};

test('camera settings produce the local workflow inputs and preserve the connected prompt', async () => {
    const node = {angleYaw:-35, anglePitch:15, angleDistance:6};
    const prompt = angle.prompt(node, '保持人物身份');
    assert.equal(prompt, '保持人物身份\n将相机向左旋转35度，俯视15度，使用广角镜头');
    const result = await angle.generate(node, ref, prompt, {
        clientId:'browser',
        comfyName:async item => { assert.equal(item.url, ref.url); return 'uploaded.png'; },
        runLocal:async payload => {
            assert.equal(payload.workflow_json, '2511.json');
            assert.equal(payload.params['31'].image, 'uploaded.png');
            assert.equal(payload.params['11'].prompt, prompt);
            assert.ok(Number.isInteger(payload.params['14'].seed));
            return {images:['/assets/output.png']};
        }
    });
    assert.equal(result[0], '/assets/output.png');
});

test('a pending cloud task is polled without being submitted twice', async () => {
    const calls = [];
    const outputs = await angle.generate({angleEngine:'cloud'}, ref, '将相机保持原位', {
        clientId:'browser',
        request:async (route, options) => {
            calls.push([route, JSON.parse(options.body)]);
            const data = calls.length === 1 ? {status:'timeout', task_id:'job'} : {url:'/output/result.png'};
            return {ok:true, json:async () => data};
        }
    });
    assert.deepEqual(calls.map(call => call[0]), ['/api/angle/generate', '/api/angle/poll_status']);
    assert.deepEqual(calls[0][1].image_urls, [ref.url]);
    assert.equal(calls[1][1].task_id, 'job');
    assert.equal(outputs[0], '/output/result.png');
});

test('both engines require an input image before submission', async () => {
    for(const engine of ['local','cloud']){
        await assert.rejects(angle.generate({angleEngine:engine}, null, '', {}), /连接一张图片/);
    }
});

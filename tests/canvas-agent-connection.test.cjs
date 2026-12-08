const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');
const vm = require('node:vm');

const source = fs.readFileSync(path.join(__dirname, '../static/js/canvas-agent-connection.js'), 'utf8');
const settings = {
    provider:'@custom', endpoint:'https://example.test/v1', model:'studio-model',
    effort:'high', contextLimit:32000
};

function storage() {
    const items = new Map();
    return {
        items,
        getItem(key) { return items.get(key) ?? null; },
        setItem(key, value) { items.set(key, String(value)); },
        removeItem(key) { items.delete(key); }
    };
}

function load(window) {
    vm.runInNewContext(source, {window, URL});
    return window.CanvasAgentConnection;
}

test('preferences survive a new tab, while the custom credential stays in its original session', () => {
    const localStorage = storage(), sessionStorage = storage();
    const first = load({localStorage, sessionStorage});
    first.savePreferences({...settings, contextLimit:'32000', credential:'transient-value'});
    first.saveCredential(settings.endpoint, 'transient-value');
    const reloaded = load({localStorage, sessionStorage});
    assert.deepEqual({...reloaded.loadPreferences()}, settings);
    assert.equal(reloaded.loadCredential(settings.endpoint), 'transient-value');
    assert.equal(JSON.stringify([...localStorage.items]).includes('transient-value'), false);
    const fresh = load({localStorage, sessionStorage:storage()});
    assert.deepEqual({...fresh.loadPreferences()}, settings);
    assert.equal(fresh.loadCredential(settings.endpoint), '');
});

test('keys are matched and cleared by exact endpoint including scheme, host, port and path', () => {
    const connection = load({localStorage:storage(), sessionStorage:storage()});
    const otherEndpoints = [
        'http://example.test/v1', 'https://different.test/v1', 'https://example.test:8443/v1',
        'https://example.test/alternate', 'https://example.test/v1/', 'https://example.test:443/v1',
        'http://[::1]:8080/v1'
    ];
    connection.saveCredential(settings.endpoint, 'first-value');
    for (const other of otherEndpoints) {
        assert.equal(connection.loadCredential(other), '');
        connection.saveCredential(other, 'second-value');
    }
    connection.saveCredential(settings.endpoint, '');
    assert.equal(connection.loadCredential(settings.endpoint), '');
    for (const other of otherEndpoints) assert.equal(connection.loadCredential(other), 'second-value');
});

test('unsafe endpoints write nothing even when passed as preferences', () => {
    const localStorage = storage(), sessionStorage = storage();
    const connection = load({localStorage,sessionStorage});
    for (const endpoint of ['/v1', 'file:///folder', 'https://user:pass@example.test/v1',
        'https://@example.test/v1', 'https://example.test/v1?key=test', 'https://example.test/v1#token',
        'https://example.test/\n/v1', 'https://example.test\\path']) {
        connection.savePreferences({...settings,endpoint});
        connection.saveCredential(endpoint, 'sample');
        assert.equal(connection.loadCredential(endpoint), '');
    }
    assert.equal(localStorage.items.size, 0);
    assert.equal(sessionStorage.items.size, 0);
});

test('a saved provider may omit a custom endpoint and optional context limit', () => {
    const connection = load({localStorage:storage(), sessionStorage:storage()});
    connection.savePreferences({provider:'studio', model:'model-a', effort:'', contextLimit:''});
    assert.deepEqual({...connection.loadPreferences()}, {
        provider:'studio', endpoint:'', model:'model-a', effort:'', contextLimit:''
    });
});

test('corrupt or inaccessible storage leaves normal panel setup available', () => {
    const localStorage = storage();
    const connection = load({localStorage,sessionStorage:storage()});
    connection.savePreferences(settings);
    const [key] = localStorage.items.keys();
    for (const bad of ['{', 'null', '[]', JSON.stringify({...settings,endpoint:'https://u:p@example.test'})]) {
        localStorage.setItem(key, bad);
        assert.equal(connection.loadPreferences(), null);
    }
    const disabled = load({
        get localStorage() { throw new Error('Storage disabled'); },
        get sessionStorage() { throw new Error('Storage disabled'); }
    });
    disabled.savePreferences(settings);
    disabled.saveCredential(settings.endpoint, 'sample');
    assert.equal(disabled.loadPreferences(), null);
    assert.equal(disabled.loadCredential(settings.endpoint), '');
});

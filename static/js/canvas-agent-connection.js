/* Shared by both canvas editors. Preferences and API keys have separate lifetimes. */
(() => {
    'use strict';
    const preferencesKey = 'canvasAgent.connection.v1';
    const credentialPrefix = 'canvasAgent.sessionCredential.v1:';
    const efforts = new Set(['', 'none', 'low', 'medium', 'high', 'max']);

    function endpointId(value) {
        if (typeof value !== 'string') return '';
        const endpoint = value.trim();
        const authority = /^https?:\/\/([^/]+)/i.exec(endpoint);
        if (!authority || endpoint.length > 2048 || authority[1].includes('@') ||
            /[?#\\\s\u0000-\u001f\u007f]/.test(endpoint)) return '';
        try {
            const url = new URL(endpoint);
            return url.hostname && !url.username && !url.password ? endpoint : '';
        } catch {
            return '';
        }
    }

    function preferences(raw) {
        if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
        const provider = typeof raw.provider === 'string' ? raw.provider.trim() : '';
        const model = typeof raw.model === 'string' ? raw.model.trim() : '';
        if (!provider || provider.length > 128 || !model || model.length > 256) return null;
        const endpoint = endpointId(raw.endpoint);
        if (!endpoint && (raw.endpoint || provider === '@custom')) return null;
        const effort = raw.effort ?? '';
        if (!efforts.has(effort)) return null;
        const limit = raw.contextLimit ?? '';
        let contextLimit = '';
        if (limit !== '') {
            if (typeof limit !== 'number' && !(typeof limit === 'string' && /^\d+$/.test(limit))) return null;
            contextLimit = Number(limit);
            if (!Number.isSafeInteger(contextLimit) || contextLimit < 1) return null;
        }
        return {provider, endpoint, model, effort, contextLimit};
    }

    function loadPreferences() {
        try {
            return preferences(JSON.parse(window.localStorage.getItem(preferencesKey)));
        } catch {
            return null;
        }
    }
    function savePreferences(settings) {
        const saved = preferences(settings);
        if (!saved) return;
        try {
            window.localStorage.setItem(preferencesKey, JSON.stringify(saved));
        } catch { /* The form remains usable without storage. */ }
    }
    function loadCredential(endpoint) {
        const id = endpointId(endpoint);
        if (!id) return '';
        try {
            return window.sessionStorage.getItem(credentialPrefix + id) || '';
        } catch {
            return '';
        }
    }
    function saveCredential(endpoint, key) {
        const id = endpointId(endpoint);
        if (!id || typeof key !== 'string') return;
        try {
            if (key) window.sessionStorage.setItem(credentialPrefix + id, key);
            else window.sessionStorage.removeItem(credentialPrefix + id);
        } catch { /* Never fall back to persistent storage. */ }
    }

    window.CanvasAgentConnection = {loadPreferences, savePreferences, loadCredential, saveCredential};
})();

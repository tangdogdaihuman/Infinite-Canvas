/* Return bounded pages and stable IDs for the assistant's read-only catalogs. */
(() => {
    'use strict';
    const kinds = {image:'image_models', video:'video_models', chat:'chat_models'};

    function integer(value, fallback) {
        return Number.isSafeInteger(value) && value >= 0 ? value : fallback;
    }

    function page(items, args, offset = args.offset) {
        const start = integer(offset, 0);
        const size = Math.max(1, Math.min(40, integer(args.limit, 24)));
        const end = start + size;
        return {total:items.length, offset:start, next_offset:end < items.length ? end : null, items:items.slice(start, end)};
    }

    function includesQuery(parts, query) {
        return parts.join(' ').toLowerCase().includes(query);
    }

    function queryFor(args) {
        return typeof args.query === 'string' ? args.query.trim().toLowerCase() : '';
    }

    function models(providers, args) {
        const query = queryFor(args);
        const matches = [];
        for (const provider of providers) {
            if (provider.enabled === false || (args.provider_id && args.provider_id !== provider.id)) continue;
            for (const [kind, field] of Object.entries(kinds)) {
                if (args.kind && kind !== args.kind) continue;
                for (const model of provider[field] || []) {
                    if (includesQuery([provider.name, provider.id, model], query)) {
                        matches.push({provider_id:provider.id, provider:provider.name || provider.id, model, kind});
                    }
                }
            }
        }
        return page(matches, args);
    }

    function workflows(items, args) {
        const query = queryFor(args);
        return page(items.filter(item => includesQuery([item.name, item.title], query)), args);
    }

    function assets(library, args) {
        const query = queryFor(args);
        const categories = [];
        const matches = [];
        for (const lib of library.libraries || []) {
            if (args.library_id && lib.id !== args.library_id) continue;
            for (const cat of lib.categories || []) {
                if (args.category_id && cat.id !== args.category_id) continue;
                const location = {library_id:lib.id, category_id:cat.id, library:lib.name, category:cat.name};
                const categoryMatches = includesQuery([lib.name, cat.name], query);
                if (categoryMatches) categories.push({...location, accepts_media:cat.type === 'image'});
                for (const item of cat.items || []) {
                    if ((!args.kind || item.kind === args.kind) && (categoryMatches || includesQuery([item.name], query))) {
                        matches.push({...location, id:item.id, name:item.name, kind:item.kind, url:item.url});
                    }
                }
            }
        }
        const categoryPage = page(categories, args, args.category_offset ?? 0);
        return {...page(matches, args), categories:categoryPage.items,
            category_total:categoryPage.total, category_offset:categoryPage.offset, next_category_offset:categoryPage.next_offset};
    }

    window.CanvasAgentCatalog = {models, workflows, assets};
})();

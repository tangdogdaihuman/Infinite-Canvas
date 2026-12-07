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

    global.CanvasSync = {equal, mergeFields, mergeItems, mergeLogs};
})(window);

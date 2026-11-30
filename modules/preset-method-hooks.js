// One wrapper per native manager method, shared by the panel, actions and token
// preview. Removing consumers in any order must not leave inactive layers behind.
const managers = new WeakMap();
export function hookPresetMethod(manager, key, handler) {
    let methods = managers.get(manager);
    if (!methods) { methods = new Map(); managers.set(manager, methods); }
    let record = methods.get(key);
    if (!record || manager[key] !== record.wrapped) {
        const original = manager[key], handlers = new Map();
        const wrapped = function (...args) {
            if (this !== manager || !handlers.size) return original.apply(this, args);
            const layers = [...handlers.values()].reverse();
            const call = (index, values) => index === layers.length ? original.apply(manager, values)
                : layers[index]((...next) => call(index + 1, next), values);
            return call(0, args);
        };
        record = { original, wrapped, handlers };
        methods.set(key, record);
        manager[key] = wrapped;
    }
    const token = {};
    record.handlers.set(token, handler);
    return () => {
        record.handlers.delete(token);
        if (record.handlers.size) return;
        if (manager[key] === record.wrapped) manager[key] = record.original;
        if (methods.get(key) === record) methods.delete(key);
    };
}

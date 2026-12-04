/** Copy-on-write view of one immutable entity. Only a committed JSON copy escapes. */
function entityDraft(source, touch) {
  const seen = new WeakMap();
  function wrap(value) {
    if (!value || typeof value !== 'object') return value;
    if (seen.has(value)) return seen.get(value);
    const array = Array.isArray(value); let copy;
    const current = () => copy || value;
    const writable = () => { touch(); return copy ||= array ? [...value] : { ...value }; };
    const proxy = new Proxy(array ? [] : {}, {
      get(_target, key) { return wrap(Reflect.get(current(), key)); },
      set(_target, key, item) { Reflect.set(writable(), key, item); return true; },
      deleteProperty(_target, key) { return Reflect.deleteProperty(writable(), key); },
      has(_target, key) { return Reflect.has(current(), key); },
      ownKeys() { return Reflect.ownKeys(current()); },
      getOwnPropertyDescriptor(_target, key) {
        const descriptor = Reflect.getOwnPropertyDescriptor(current(), key);
        return descriptor ? { value: wrap(Reflect.get(current(), key)), enumerable: descriptor.enumerable, configurable: !(array && key === 'length'), writable: true } : undefined;
      },
    });
    seen.set(value, proxy); return proxy;
  }
  return wrap(source);
}
export function executionDraft(before, collections) {
  const touched = new Set(), records = new Map(), proxyRecords = new WeakMap(), states = new Map(), next = { ...before };
  const identity = (kind, id) => `${kind}:${id}`;
  const wrap = (kind, value, old) => {
    if (!value) return value;
    if (proxyRecords.has(value)) return value;
    const key = identity(kind, value.id), existing = records.get(key);
    if (existing?.source === value) return existing.proxy;
    const proxy = entityDraft(value, () => touched.add(key)), record = { kind, source: value, old, proxy };
    records.set(key, record); proxyRecords.set(proxy, record); return proxy;
  };
  const root = wrap('execution', before.execution, before.execution); next.execution = root;
  for (const [key, kind] of Object.entries(collections)) {
    const base = before[key], values = [...base], state = { kind, base, values, structural: false };
    state.proxy = new Proxy(values, {
      get(target, prop, receiver) {
        const value = Reflect.get(target, prop, receiver);
        if (typeof prop === 'string' && /^(0|[1-9]\d*)$/.test(prop)) return wrap(kind, value, value === base[Number(prop)] ? value : undefined);
        return value;
      },
      set(target, prop, value) {
        if (prop === 'length' ? value < target.length : Number(prop) < base.length) state.structural = true;
        return Reflect.set(target, prop, value);
      },
      deleteProperty(target, prop) { state.structural = true; return Reflect.deleteProperty(target, prop); },
    });
    states.set(key, state); next[key] = state.proxy;
  }
  const effective = (kind, value) => { const record = records.get(identity(kind, value.id)); return record && (record.source === value || record.proxy === value) ? record.proxy : value; };
  return { next, collect() {
    const changes = new Map();
    const add = (kind, old, value) => changes.set(identity(kind, (value || old).id), { kind, old, value });
    for (const key of touched) { const record = records.get(key); add(record.kind, record.old, record.proxy); }
    if (next.execution !== root) add('execution', before.execution, next.execution);
    for (const [key, state] of states) {
      if (state.structural || next[key] !== state.proxy) {
        const values = next[key] === state.proxy ? state.values : next[key], old = new Map(state.base.map(value => [value.id, value])), ids = new Set();
        for (const value of values) {
          ids.add(value.id); const record = proxyRecords.get(value), previous = old.get(value.id);
          if (previous !== (record?.source || value) || touched.has(identity(state.kind, value.id))) add(state.kind, previous, effective(state.kind, value));
        }
        for (const value of state.base) if (!ids.has(value.id)) add(state.kind, value, null);
      } else {
        for (let i = state.base.length; i < state.values.length; i++) { const value = state.values[i]; add(state.kind, undefined, effective(state.kind, value)); }
      }
    }
    return [...changes.values()];
  } };
}

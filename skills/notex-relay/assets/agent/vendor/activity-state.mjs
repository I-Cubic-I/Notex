// Status-only projection of the audited VS Code conversation stream. Transcript
// fields are never copied: snapshots and patch values are read through this
// fixed schema before they can become reducer state.
const MAX_ENTRIES = 10000;
const FORBIDDEN = new Set(['__proto__', 'prototype', 'constructor']);
const TURN_STATUSES = new Set(['inProgress', 'completed', 'failed', 'interrupted']);
const RUNTIME_TYPES = new Set(['active', 'idle', 'notLoaded', 'systemError']);
const WAITING_FLAGS = new Set(['waitingOnApproval', 'waitingOnUserInput']);
const own = (value, key) => Object.hasOwn(value, key);
const fail = () => { throw new Error('Invalid activity stream structure'); };
const object = (fields, required = [], nullable = false) => ({ kind: 'object', fields, required, nullable });
const array = item => ({ kind: 'array', item });
const scalar = read => ({ kind: 'scalar', read });
const shortString = value => typeof value === 'string' && value.length > 0 && value.length <= 512 ? value : fail();
const enumeration = allowed => value => allowed.has(value) ? value : fail();
const index = value => Number.isSafeInteger(value) && value >= 0 && value <= MAX_ENTRIES;
const plainObject = value => value !== null && typeof value === 'object' && !Array.isArray(value) &&
  [Object.prototype, null].includes(Object.getPrototypeOf(value));

const turnId = scalar(value => value === null ? null : shortString(value));
const turn = object({ turnId, status: scalar(enumeration(TURN_STATUSES)) }, ['status']);
const boundary = object({ status: scalar(value => shortString(value) === 'exhausted' ? 'exhausted' : 'other') }, ['status']);
const entry = object({ value: scalar(shortString) }, ['value']);
const island = object({ entries: array(entry), newerBoundary: boundary }, ['entries', 'newerBoundary']);
const history = object({ islands: array(island), entitiesByKey: { kind: 'record', item: turn } }, ['islands', 'entitiesByKey']);
const turnHistory = object({ kind: scalar(value => shortString(value) === 'canonical' ? 'canonical' : 'other'), history }, ['kind'], true);
const runtime = object({ type: scalar(enumeration(RUNTIME_TYPES)),
  activeFlags: array(scalar(value => WAITING_FLAGS.has(shortString(value)) ? value : 'other')) }, ['type'], true);
const stateSchema = object({ turns: array(turn), turnHistory, threadRuntimeStatus: runtime });
const arrayLength = scalar(value => index(value) ? value : fail());

function project(schema, value) {
  if (value === null && schema.nullable) return null;
  if (schema.kind === 'scalar') return schema.read(value);
  if (schema.kind === 'array') {
    if (!Array.isArray(value) || value.length > MAX_ENTRIES) fail();
    // Array.map would silently retain sparse holes, which are invalid turn slots.
    return Array.from(value, item => project(schema.item, item));
  }
  if (!plainObject(value)) fail();
  if (schema.kind === 'record') {
    const keys = Object.keys(value);
    if (keys.length > MAX_ENTRIES) fail();
    const result = Object.create(null);
    for (const key of keys) {
      if (FORBIDDEN.has(key)) fail();
      shortString(key);
      result[key] = project(schema.item, value[key]);
    }
    return result;
  }
  for (const key of schema.required) if (!own(value, key)) fail();
  const result = {};
  for (const [key, child] of Object.entries(schema.fields)) {
    if (own(value, key)) result[key] = project(child, value[key]);
  }
  return result;
}

function schemaFor(path) {
  let schema = stateSchema;
  for (let position = 0; position < path.length; position++) {
    const key = path[position];
    if (schema.kind === 'object') {
      if (!own(schema.fields, key)) return undefined; // Transcript-only subtree.
      schema = schema.fields[key];
    } else if (schema.kind === 'array') {
      if (key === 'length' && position === path.length - 1) return arrayLength;
      if (!index(key)) fail();
      schema = schema.item;
    } else if (schema.kind === 'record') {
      if (typeof key !== 'string') fail();
      schema = schema.item;
    } else fail();
  }
  return schema;
}

function patchSchema(patch) {
  if (!plainObject(patch) || !['add', 'remove', 'replace'].includes(patch.op) ||
      !Array.isArray(patch.path) || patch.path.length > 32) fail();
  const path = patch.path;
  for (const key of path) {
    if (typeof key === 'string') {
      if (FORBIDDEN.has(key) || key.length === 0 || key.length > 512) fail();
    } else if (!index(key)) fail();
  }
  return schemaFor(path);
}

function applyPatch(state, patch, schema) {
  const path = patch.path;
  let value;
  if (patch.op !== 'remove') {
    if (!own(patch, 'value')) fail();
    value = project(schema, patch.value);
  }
  if (path.length === 0) {
    if (patch.op === 'remove') fail();
    return value;
  }
  let parent = state;
  for (const key of path.slice(0, -1)) {
    if (parent === null || typeof parent !== 'object' || !own(parent, key)) fail();
    parent = parent[key];
  }
  if (parent === null || typeof parent !== 'object') fail();
  const key = path.at(-1);
  if (Array.isArray(parent)) {
    if (key === 'length') {
      if (patch.op !== 'replace' || value > parent.length) fail();
      parent.length = value;
    } else {
      if (!index(key) || key > parent.length || (patch.op !== 'add' && key === parent.length)) fail();
      if (patch.op === 'add') parent.splice(key, 0, value);
      else if (patch.op === 'remove') parent.splice(key, 1);
      else parent[key] = value;
      if (parent.length > MAX_ENTRIES) fail();
    }
  } else {
    if (typeof key !== 'string' || (patch.op !== 'add' && !own(parent, key))) fail();
    if (patch.op === 'remove') delete parent[key];
    else parent[key] = value;
  }
  return state;
}

function validateState(state) {
  const result = project(stateSchema, state);
  if (result.turnHistory?.kind === 'canonical') {
    if (!result.turnHistory.history) fail();
    const { islands, entitiesByKey } = result.turnHistory.history;
    for (const island of islands) {
      for (const entry of island.entries) if (!own(entitiesByKey, entry.value)) fail();
    }
  }
  return result;
}

function latestTurn(state) {
  if (state.turnHistory?.kind === 'canonical') {
    const { islands, entitiesByKey } = state.turnHistory.history;
    const tail = islands.at(-1);
    if (tail?.newerBoundary.status !== 'exhausted') return undefined;
    const key = tail.entries.at(-1)?.value;
    return key === undefined ? undefined : entitiesByKey[key];
  }
  return state.turns?.at(-1);
}

export class ActivityState {
  constructor() {
    this.state = null;
    this.revision = undefined;
    this.latestSeenRevision = undefined;
  }

  get current() {
    if (!this.state) return { known: false, working: false };
    const latest = latestTurn(this.state);
    const runtime = this.state.threadRuntimeStatus;
    const id = latest?.turnId ? { turnId: latest.turnId } : {};
    if (runtime?.type === 'active') {
      const waiting = runtime.activeFlags?.some(flag => WAITING_FLAGS.has(flag));
      // Runtime activity can arrive before the new turn is added to history.
      // Keep its generic status, but never attach the previous finished turn's
      // identity to work that has not yet received its own turn ID.
      const activeId = latest?.status === 'inProgress' ? id : {};
      return { known: true, working: true, ...activeId, ...(waiting ? { waiting: true } : {}) };
    }
    if (runtime?.type === 'idle') return { known: true, working: false, ...id };
    if (runtime) return { known: false, working: false };
    if (latest) return { known: true, working: latest.status === 'inProgress', ...id };
    if (this.state.turnHistory?.kind !== 'canonical' && this.state.turns?.length === 0) return { known: true, working: false };
    return { known: false, working: false };
  }

  accept(payload) {
    try {
      if (!plainObject(payload) || !['snapshot', 'patches'].includes(payload.type) ||
          !Number.isSafeInteger(payload.revision) || payload.revision < 0) fail();
      const revision = payload.revision;
      // Replayed older data cannot replace a newer known status. A snapshot at
      // the high-water revision may recover after a gap or malformed patch.
      if (this.latestSeenRevision !== undefined && revision < this.latestSeenRevision) return false;
      if (this.state && revision === this.revision) return false;
      this.latestSeenRevision = Math.max(this.latestSeenRevision ?? 0, revision);
      if (payload.type === 'snapshot') {
        this.state = validateState(payload.conversationState);
      } else {
        if (!this.state || !Number.isSafeInteger(payload.baseRevision) ||
            payload.baseRevision !== this.revision || revision !== payload.baseRevision + 1 ||
            !Array.isArray(payload.patches) || payload.patches.length > 100000) fail();
        const relevant = [];
        for (const patch of payload.patches) {
          const schema = patchSchema(patch);
          if (schema) relevant.push({ patch, schema });
        }
        // Most stream traffic is transcript text. Advance its revision without
        // traversing or cloning even the retained status history.
        if (relevant.length) {
          let candidate = project(stateSchema, this.state);
          for (const { patch, schema } of relevant) candidate = applyPatch(candidate, patch, schema);
          this.state = validateState(candidate);
        }
      }
      this.revision = revision;
      return true;
    } catch {
      this.state = null;
      this.revision = undefined;
      return false;
    }
  }
}

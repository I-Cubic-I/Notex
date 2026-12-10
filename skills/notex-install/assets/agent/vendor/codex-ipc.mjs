import { EventEmitter } from 'node:events';
import { randomUUID } from 'node:crypto';
import { createConnection } from 'node:net';
import { readdir, readFile } from 'node:fs/promises';
import { homedir } from 'node:os';
import path from 'node:path';
import { pendingUserInputs, inputFingerprint } from './user-input.mjs';

// Private VS Code protocol. Do not widen this list without inspecting and testing
// both extension.js and the webview turn-start implementation of the new build.
export const SUPPORTED_EXTENSION_VERSION = '26.1007.21434';
export const SUPPORTED_EXTENSION_VERSIONS = Object.freeze([
  '26.908.40401', '26.917.62051', SUPPORTED_EXTENSION_VERSION,
]);
export const DEFAULT_IPC_ENDPOINT = '\\\\.\\pipe\\codex-ipc';
export const DEFAULT_MAX_FRAME_BYTES = 8 * 1024 * 1024;
const REQUEST_VERSIONS = Object.freeze({ initialize: 0, 'thread-owner-discovery': 1, 'thread-follower-start-turn': 2,
  'thread-follower-update-thread-settings': 2, 'thread-follower-submit-user-input': 1 });
const BROADCAST_VERSIONS = Object.freeze({ 'client-status-changed': 0, 'ipc-connection-reset': 1,
  'thread-stream-state-changed': 11, 'thread-stream-following-status-requested': 1 });

export class CodexIpcError extends Error {
  constructor(code, message, { cause, outcomeUnknown = false } = {}) {
    super(message, { cause });
    this.name = 'CodexIpcError';
    this.code = code;
    this.outcomeUnknown = outcomeUnknown;
  }
}

function fault(code, message, options) { return new CodexIpcError(code, message, options); }
function nonempty(value, name) {
  if (typeof value !== 'string' || !value.trim() || value.length > 4096) throw fault('IPC_INVALID_ARGUMENT', `${name} must be a nonempty string of at most 4096 characters.`);
  return value;
}

export function encodeFrame(message, maxFrameBytes = DEFAULT_MAX_FRAME_BYTES) {
  const body = Buffer.from(JSON.stringify(message), 'utf8');
  if (!body.length || body.length > maxFrameBytes) throw fault('IPC_FRAME_SIZE', 'IPC frame exceeds the configured size limit.');
  const frame = Buffer.allocUnsafe(body.length + 4);
  frame.writeUInt32LE(body.length, 0);
  body.copy(frame, 4);
  return frame;
}

// Incremental bounded framing avoids buffering an attacker-controlled declared
// length and handles arbitrary header/body fragmentation and coalesced frames.
export class FrameDecoder {
  constructor({ maxFrameBytes = DEFAULT_MAX_FRAME_BYTES } = {}) {
    if (!Number.isSafeInteger(maxFrameBytes) || maxFrameBytes < 1 || maxFrameBytes > 256 * 1024 * 1024) throw new TypeError('Invalid frame limit.');
    this.maxFrameBytes = maxFrameBytes;
    this.header = Buffer.alloc(4);
    this.headerBytes = 0;
    this.body = null;
    this.bodyBytes = 0;
  }
  push(chunk) {
    if (!Buffer.isBuffer(chunk)) chunk = Buffer.from(chunk);
    const messages = [];
    let offset = 0;
    while (offset < chunk.length) {
      if (this.body === null) {
        const count = Math.min(4 - this.headerBytes, chunk.length - offset);
        chunk.copy(this.header, this.headerBytes, offset, offset + count);
        this.headerBytes += count;
        offset += count;
        if (this.headerBytes < 4) continue;
        const length = this.header.readUInt32LE(0);
        if (length === 0 || length > this.maxFrameBytes) throw fault('IPC_FRAME_SIZE', 'Received an invalid or oversized IPC frame.');
        this.body = Buffer.allocUnsafe(length);
        this.bodyBytes = 0;
      }
      const count = Math.min(this.body.length - this.bodyBytes, chunk.length - offset);
      chunk.copy(this.body, this.bodyBytes, offset, offset + count);
      this.bodyBytes += count;
      offset += count;
      if (this.bodyBytes === this.body.length) {
        let message;
        try { message = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(this.body)); }
        catch (cause) { throw fault('IPC_INVALID_FRAME', 'IPC frame is not valid UTF-8 JSON.', { cause }); }
        if (!message || typeof message !== 'object' || Array.isArray(message)) throw fault('IPC_INVALID_FRAME', 'IPC message must be an object.');
        messages.push(message);
        this.body = null;
        this.bodyBytes = 0;
        this.headerBytes = 0;
      }
    }
    return messages;
  }
}

export async function inspectInstalledCodex({ extensionPath, extensionsDir = path.join(homedir(), '.vscode', 'extensions') } = {}) {
  let registeredVersion;
  if (!extensionPath) {
    const entries = await readdir(extensionsDir, { withFileTypes: true });
    const candidates = entries.filter(entry => entry.isDirectory() && /^openai\.chatgpt-\d/.test(entry.name));
    // VS Code leaves old build directories behind after updating. Its registry,
    // not directory order or the highest supported version, selects the build.
    let registry;
    try { registry = JSON.parse(await readFile(path.join(extensionsDir, 'extensions.json'), 'utf8')); }
    catch (cause) {
      if (cause.code !== 'ENOENT') throw fault('IPC_EXTENSION_AMBIGUOUS', 'Cannot read the VS Code extension registry; set extensionPath explicitly.', { cause });
    }
    if (registry !== undefined) {
      if (!Array.isArray(registry)) throw fault('IPC_EXTENSION_AMBIGUOUS', 'Invalid VS Code extension registry; set extensionPath explicitly.');
      const registered = registry.filter(entry => typeof entry?.identifier?.id === 'string' && entry.identifier.id.toLowerCase() === 'openai.chatgpt');
      if (registered.length !== 1 || typeof registered[0].version !== 'string' || !candidates.some(entry => entry.name === registered[0].relativeLocation)) {
        throw fault('IPC_EXTENSION_AMBIGUOUS', 'Cannot identify one registered Codex build; set extensionPath explicitly.');
      }
      extensionPath = path.join(extensionsDir, registered[0].relativeLocation);
      registeredVersion = registered[0].version;
    } else {
      if (candidates.length !== 1) throw fault('IPC_EXTENSION_AMBIGUOUS', 'Set the active Codex extensionPath explicitly: there must be exactly one installed Codex build without a VS Code registry.');
      extensionPath = path.join(extensionsDir, candidates[0].name);
    }
  }
  const manifest = JSON.parse(await readFile(path.join(extensionPath, 'package.json'), 'utf8'));
  if (manifest.name !== 'chatgpt' || manifest.publisher !== 'openai') throw fault('IPC_EXTENSION_MISMATCH', 'The selected directory is not the OpenAI Codex extension.');
  if (registeredVersion !== undefined && registeredVersion !== manifest.version) throw fault('IPC_EXTENSION_MISMATCH', 'The Codex manifest version does not match the VS Code extension registry.');
  if (!SUPPORTED_EXTENSION_VERSIONS.includes(manifest.version)) {
    let source;
    try { source = await readFile(path.join(extensionPath, 'out', 'extension.js'), 'utf8'); }
    catch (cause) {
      if (cause.code !== 'ENOENT') throw fault('IPC_EXTENSION_MISMATCH', 'Cannot inspect the installed Codex transport.', { cause });
    }
    // Recent extensions coordinate their views inside the extension host and no
    // longer expose the named-pipe router. An allowlist update cannot restore it.
    const legacyMethods = ['codex-ipc', 'thread-owner-discovery', 'thread-follower-start-turn'];
    if (source && source.includes('registerAppHostSessionForWebview') && source.includes('startCodexProcess') &&
        legacyMethods.every(method => !source.includes(method))) {
      throw fault('IPC_TRANSPORT_UNAVAILABLE', `Codex extension ${manifest.version} no longer exposes the named-pipe transport used by this Notex adapter. Updating the version allowlist will not restore it; a replacement local bridge is required. No prompt was sent.`);
    }
    throw fault('IPC_VERSION_MISMATCH', `Codex extension ${manifest.version} has not been verified for this transport; audited builds: ${SUPPORTED_EXTENSION_VERSIONS.join(', ')}. Run a protocol compatibility review before changing the allowlist.`);
  }
  return { extensionPath, version: manifest.version, endpoint: DEFAULT_IPC_ENDPOINT };
}

export class CodexIpcClient extends EventEmitter {
  constructor({ extensionPath, endpoint = DEFAULT_IPC_ENDPOINT, timeoutMs = 5000, maxFrameBytes = DEFAULT_MAX_FRAME_BYTES,
    socketFactory = createConnection, inspectExtension = inspectInstalledCodex } = {}) {
    super();
    if (!Number.isInteger(timeoutMs) || timeoutMs < 1 || timeoutMs > 60000) throw new TypeError('timeoutMs must be between 1 and 60000.');
    if (endpoint !== DEFAULT_IPC_ENDPOINT) throw fault('IPC_INVALID_ENDPOINT', 'Only the local Windows Codex named pipe is supported.');
    this.options = { extensionPath, endpoint, timeoutMs, maxFrameBytes };
    this.socketFactory = socketFactory;
    this.inspectExtension = inspectExtension;
    this.pending = new Map();
    this.watched = new Set();
    this.followed = new Map();
    this.followAttempts = new Map();
    this.clientId = null;
    this.extensionVersion = null;
    this.socket = null;
    this.connectPromise = null;
    this.closed = false;
    this.decoder = new FrameDecoder({ maxFrameBytes });
    this.inflightConversations = new Set();
  }

  async connect() {
    if (this.closed) throw fault('IPC_CLOSED', 'This IPC client has been closed; create a new client to reconnect.');
    if (this.clientId) return { clientId: this.clientId, version: this.extensionVersion };
    if (this.connectPromise) return this.connectPromise;
    this.connectPromise = this.#connect();
    return this.connectPromise;
  }

  async #connect() {
    try {
      const info = await this.inspectExtension({ extensionPath: this.options.extensionPath });
      if (!SUPPORTED_EXTENSION_VERSIONS.includes(info.version)) throw fault('IPC_VERSION_MISMATCH', 'The active extension version has not been audited.');
      this.extensionVersion = info.version;
      if (this.closed) throw fault('IPC_CLOSED', 'IPC client closed during extension inspection.');
      await new Promise((resolve, reject) => {
        const timer = setTimeout(() => { reject(fault('IPC_CONNECT_TIMEOUT', 'Timed out connecting to the Codex pipe.')); this.close(); }, this.options.timeoutMs);
        let socket;
        try { socket = this.socketFactory({ path: this.options.endpoint }); }
        catch (error) { clearTimeout(timer); reject(error); return; }
        this.socket = socket;
        const finish = callback => value => { clearTimeout(timer); callback(value); };
        socket.once('connect', finish(resolve));
        socket.once('error', finish(reject));
        socket.once('close', finish(() => reject(fault('IPC_DISCONNECTED', 'Codex pipe closed while connecting.'))));
        socket.on('data', chunk => {
          try { for (const message of this.decoder.push(chunk)) this.#handle(message); }
          catch (error) { this.#fail(error); }
        });
        socket.on('error', error => this.#fail(fault('IPC_DISCONNECTED', 'Codex pipe connection failed.', { cause: error })));
        socket.on('close', () => this.#fail(fault('IPC_DISCONNECTED', 'Codex pipe disconnected.')));
      });
      const response = await this.#request('initialize', { clientType: 'notex-bridge' });
      this.clientId = nonempty(response.result?.clientId, 'clientId');
      return { clientId: this.clientId, version: info.version };
    } catch (error) { this.#fail(error); throw error; }
  }

  async discoverOwner({ conversationId, hostId = 'local' }) {
    nonempty(conversationId, 'conversationId');
    this.#assertLocal(hostId);
    await this.connect();
    try {
      const response = await this.#request('thread-owner-discovery', { hostId, conversationId });
      return { clientId: nonempty(response.handledByClientId, 'owner clientId'), hostId, conversationId,
        supportsUntrustedAppInput: response.result?.supportsUntrustedAppInput === true };
    } catch (error) {
      if (error.code === 'IPC_NO_OWNER') return null;
      throw error;
    }
  }

  async updateModel({ conversationId, hostId = 'local', model, effort, expectedModel, expectedEffort }) {
    if (!/^[a-zA-Z0-9][a-zA-Z0-9._-]{0,95}$/.test(model || '') ||
        !['none', 'minimal', 'low', 'medium', 'high', 'xhigh', 'max', 'ultra'].includes(effort) ||
        typeof expectedModel !== 'string' || !expectedModel ||
        !(expectedEffort === null || typeof expectedEffort === 'string')) {
      throw fault('IPC_INVALID_ARGUMENT', 'Invalid model settings or precondition.');
    }
    const owner = await this.discoverOwner({ conversationId, hostId });
    if (!owner) throw fault('IPC_NO_OWNER', 'The original conversation is not open.');
    const response = await this.#request('thread-follower-update-thread-settings', {
      conversationId, threadSettings: { model, effort },
      condition: { ifModelEquals: expectedModel, ifEffortEquals: expectedEffort },
    }, { targetClientId: owner.clientId, mutation: true });
    if (typeof response.result?.applied !== 'boolean') throw fault('IPC_OUTCOME_UNKNOWN', 'Model update outcome is unknown.', { outcomeUnknown: true });
    return { applied: response.result.applied };
  }

  async readUserInputs({ conversationId, hostId = 'local' }) {
    nonempty(conversationId, 'conversationId');
    this.#assertLocal(hostId);
    let timer, onState, onDisconnect;
    const snapshot = new Promise((resolve, reject) => {
      onState = params => {
        if (params.conversationId !== conversationId || params.hostId !== hostId || params.change?.type !== 'snapshot') return;
        const requests = pendingUserInputs(params.change.conversationState, conversationId);
        if (requests === null) reject(fault('IPC_INVALID_FRAME', 'Pending user questions are unavailable.'));
        else resolve(requests);
      };
      onDisconnect = error => reject(error);
      timer = setTimeout(() => reject(fault('IPC_TIMEOUT', 'Timed out reading pending user questions.')), this.options.timeoutMs);
      this.on('threadState', onState);
      this.on('disconnected', onDisconnect);
    });
    snapshot.catch(() => {});
    try {
      const owner = await this.followConversation({ conversationId, hostId });
      if (!owner) throw fault('IPC_NO_OWNER', 'The original conversation is not open.');
      return { requests: await snapshot, ownerClientId: owner.clientId };
    } finally {
      clearTimeout(timer);
      this.removeListener('threadState', onState);
      this.removeListener('disconnected', onDisconnect);
      await this.unfollowConversation({ conversationId, hostId }).catch(() => {});
    }
  }

  async submitUserInput({ conversationId, hostId = 'local', request, answers }) {
    if (!request || !Array.isArray(request.questions) || !Array.isArray(answers) || answers.length !== request.questions.length ||
        answers.some(answer => typeof answer !== 'string' || !answer.trim() || answer.length > 20000)) {
      throw fault('IPC_INVALID_ARGUMENT', 'Invalid user question answers.');
    }
    const fresh = await this.readUserInputs({ conversationId, hostId });
    const active = fresh.requests.find(value => inputFingerprint(value) === inputFingerprint(request));
    if (!active) throw fault('IPC_STALE_QUESTION', 'This question is no longer pending.');
    if (active.questions.some((q, i) => !q.allowFreeform && !q.options.some(o => o.label === answers[i]))) {
      throw fault('IPC_INVALID_ARGUMENT', 'The answer is not one of the offered choices.');
    }
    const response = await this.#request('thread-follower-submit-user-input', {
      conversationId, requestId: active.requestId,
      response: { answers: Object.fromEntries(active.questions.map((q, i) => [q.id, { answers: [answers[i]] }])) },
    }, { targetClientId: fresh.ownerClientId, mutation: true });
    if (response.result?.ok !== true) throw fault('IPC_OUTCOME_UNKNOWN', 'User input delivery outcome is unknown.', { outcomeUnknown: true });
    return { ok: true };
  }

  async startTurn({ conversationId, hostId = 'local', text, expectedTurnId }) {
    nonempty(conversationId, 'conversationId');
    this.#assertLocal(hostId);
    if (typeof text !== 'string' || !text.trim() || text.length > 100000) throw fault('IPC_INVALID_ARGUMENT', 'Follow-up text must contain between 1 and 100000 characters.');
    if (expectedTurnId != null) throw fault('IPC_UNSUPPORTED_PRECONDITION', 'The private start-turn protocol has no atomic expectedTurnId condition.');
    if (this.inflightConversations.has(conversationId)) throw fault('IPC_BUSY', 'A start-turn request is already pending for this conversation.');
    this.inflightConversations.add(conversationId);
    try {
      const owner = await this.discoverOwner({ conversationId, hostId });
      if (!owner) throw fault('IPC_NO_OWNER', 'The original Codex conversation is not owned by an open VS Code view.');
      const response = await this.#request('thread-follower-start-turn', {
        conversationId,
        turnStart: { request: { threadId: conversationId, input: [{ type: 'text', text, text_elements: [] }] }, context: { inheritThreadSettings: true } },
      }, { targetClientId: owner.clientId, mutation: true });
      return { ownerClientId: owner.clientId, result: response.result?.result, rawResult: response.result };
    } finally { this.inflightConversations.delete(conversationId); }
  }

  // Passive only: no follower claims, history requests, or subscriptions are
  // sent. The notification hook remains the authoritative completion source.
  watchConversation(conversationId) {
    nonempty(conversationId, 'conversationId');
    this.watched.add(conversationId);
    return () => this.watched.delete(conversationId);
  }

  // The owner sends snapshots and patches only to registered followers. A fresh
  // discovery pins every subscription to one owner; the bridge never claims ownership.
  async followConversation({ conversationId, hostId = 'local' }) {
    nonempty(conversationId, 'conversationId');
    this.#assertLocal(hostId);
    const attempt = {};
    this.followAttempts.set(conversationId, attempt);
    try {
      const owner = await this.discoverOwner({ conversationId, hostId });
      // Unsubscribe/reset during discovery must not resurrect a cancelled follow.
      if (this.followAttempts.get(conversationId) !== attempt) return null;
      if (!owner) {
        this.followed.delete(conversationId);
        throw fault('IPC_NO_OWNER', 'The original Codex conversation is not owned by an open VS Code view.');
      }
      const previous = this.followed.get(conversationId);
      if (previous && previous.clientId !== owner.clientId) this.#sendFollowing(conversationId, previous, false);
      // Register trust before writing, so an immediate owner snapshot is accepted.
      this.followed.set(conversationId, owner);
      this.#sendFollowing(conversationId, owner, true);
      return owner;
    } finally {
      if (this.followAttempts.get(conversationId) === attempt) this.followAttempts.delete(conversationId);
    }
  }

  async unfollowConversation({ conversationId, hostId = 'local' }) {
    nonempty(conversationId, 'conversationId');
    this.#assertLocal(hostId);
    this.followAttempts.delete(conversationId);
    const owner = this.followed.get(conversationId);
    this.followed.delete(conversationId);
    if (!owner) return false;
    this.#sendFollowing(conversationId, owner, false);
    return true;
  }

  #sendFollowing(conversationId, owner, following) {
    if (this.closed || !this.clientId || !this.socket?.writable) throw fault('IPC_DISCONNECTED', 'Codex pipe is not connected.');
    const frame = encodeFrame({ type: 'broadcast', method: 'thread-stream-following-changed', version: 1,
      sourceClientId: this.clientId, targetClientIds: [owner.clientId],
      params: { conversationId, hostId: owner.hostId, following } }, this.options.maxFrameBytes);
    try { this.socket.write(frame); }
    catch (cause) {
      const error = fault('IPC_DISCONNECTED', 'Failed to write the Codex stream subscription.', { cause });
      this.#fail(error);
      throw error;
    }
  }

  #assertLocal(hostId) {
    if (hostId !== 'local') throw fault('IPC_UNSUPPORTED_HOST', 'This audited adapter supports native Windows local VS Code conversations only.');
  }

  #request(method, params, { targetClientId, mutation = false } = {}) {
    if (!Object.hasOwn(REQUEST_VERSIONS, method)) return Promise.reject(fault('IPC_UNSUPPORTED_METHOD', 'Unsupported IPC method.'));
    if (this.closed || !this.socket?.writable) return Promise.reject(fault('IPC_DISCONNECTED', 'Codex pipe is not connected.'));
    const requestId = randomUUID();
    const frame = encodeFrame({ type: 'request', requestId, sourceClientId: this.clientId ?? 'initializing-client',
      version: REQUEST_VERSIONS[method], method, params, ...(targetClientId ? { targetClientId } : {}), timeoutMs: this.options.timeoutMs }, this.options.maxFrameBytes);
    return new Promise((resolve, reject) => {
      const pending = { method, targetClientId, mutation, resolve, reject, timer: null };
      pending.timer = setTimeout(() => {
        this.pending.delete(requestId);
        reject(fault(mutation ? 'IPC_OUTCOME_UNKNOWN' : 'IPC_TIMEOUT', mutation ? 'Follow-up delivery outcome is unknown; do not automatically retry.' : 'Codex IPC request timed out.', { outcomeUnknown: mutation }));
      }, this.options.timeoutMs);
      this.pending.set(requestId, pending);
      try { this.socket.write(frame); }
      catch (error) { this.#fail(fault('IPC_DISCONNECTED', 'Failed to write to the Codex pipe.', { cause: error })); }
    });
  }

  #handle(message) {
    if (message.type === 'client-discovery-request') {
      this.socket.write(encodeFrame({ type: 'client-discovery-response', requestId: message.requestId, response: { canHandle: false } }, this.options.maxFrameBytes));
      return;
    }
    if (message.type === 'request') {
      this.socket.write(encodeFrame({ type: 'response', requestId: message.requestId, resultType: 'error', error: 'no-handler-for-request' }, this.options.maxFrameBytes));
      return;
    }
    if (message.type === 'broadcast') {
      if (!Object.hasOwn(BROADCAST_VERSIONS, message.method)) return;
      if (message.targetClientIds != null && (!Array.isArray(message.targetClientIds) || !message.targetClientIds.includes(this.clientId))) return;
      const id = message.params?.conversationId;
      const owner = this.followed.get(id);
      if (message.method === 'thread-stream-state-changed') {
        if (owner) {
          if (message.sourceClientId !== owner.clientId || message.params?.hostId !== owner.hostId) return;
        } else if (!this.watched.has(id)) return;
      }
      if (message.method === 'thread-stream-following-status-requested' &&
          (!owner || message.sourceClientId !== owner.clientId || message.params?.hostId !== owner.hostId)) return;
      if ((message.version ?? 0) !== BROADCAST_VERSIONS[message.method]) throw fault('IPC_VERSION_MISMATCH', 'A known IPC event has an unsupported protocol version.');
      if (message.method === 'thread-stream-state-changed') this.emit('threadState', message.params);
      else if (message.method === 'thread-stream-following-status-requested') this.#sendFollowing(id, owner, true);
      else if (message.method === 'ipc-connection-reset') {
        this.followed.clear();
        this.followAttempts.clear();
        this.emit('streamReset', { reason: 'ipc-reset' });
      } else if (message.method === 'client-status-changed' && message.params?.status === 'disconnected' &&
                 message.params.clientId === message.sourceClientId) {
        for (const [conversationId, followedOwner] of this.followed) {
          if (followedOwner.clientId !== message.params.clientId) continue;
          this.followed.delete(conversationId);
          this.followAttempts.delete(conversationId);
          this.emit('streamReset', { conversationId, hostId: followedOwner.hostId, reason: 'owner-disconnected' });
        }
      }
      return;
    }
    if (message.type !== 'response') throw fault('IPC_INVALID_FRAME', 'Received an unsupported IPC message type.');
    const pending = this.pending.get(message.requestId);
    if (!pending) return; // Includes late responses after a timeout; never resend.
    if (message.resultType !== 'error' && (message.resultType !== 'success' || message.method !== pending.method || (pending.targetClientId && message.handledByClientId !== pending.targetClientId))) {
      throw fault('IPC_RESPONSE_MISMATCH', 'IPC response did not match the expected method or owner.');
    }
    this.pending.delete(message.requestId);
    clearTimeout(pending.timer);
    if (message.resultType === 'error') {
      const remote = typeof message.error === 'string' ? message.error : 'Unknown remote error';
      const unknown = pending.mutation && !['no-client-found', 'client-not-found', 'request-version-mismatch', 'no-handler-for-request'].includes(remote);
      const error = fault(unknown ? 'IPC_OUTCOME_UNKNOWN' : remote === 'no-client-found' ? 'IPC_NO_OWNER' : remote === 'request-version-mismatch' ? 'IPC_VERSION_MISMATCH' : 'IPC_REMOTE_ERROR', unknown ? 'Follow-up execution outcome is unknown; do not automatically retry.' : remote, { outcomeUnknown: unknown });
      pending.reject(error);
      if (remote === 'request-version-mismatch') this.#fail(error);
    } else pending.resolve(message);
  }

  #fail(error) {
    if (this.closed) return;
    this.closed = true;
    this.clientId = null;
    this.followed.clear();
    this.followAttempts.clear();
    for (const pending of this.pending.values()) {
      clearTimeout(pending.timer);
      pending.reject(pending.mutation ? fault('IPC_OUTCOME_UNKNOWN', 'Connection ended before follow-up confirmation; do not automatically retry.', { cause: error, outcomeUnknown: true }) : error);
    }
    this.pending.clear();
    this.socket?.destroy();
    this.emit('disconnected', error);
  }

  close() { this.#fail(fault('IPC_CLOSED', 'IPC client closed.')); }
}

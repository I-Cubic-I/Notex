import { EventEmitter } from 'node:events';

// Portable product adapter. The Windows runtime supplies the authenticated
// client and protocol primitives. It carries no Notex modules itself.
export function createNotexAdapter({connect, check, fault, identifier, optionalScopes}) {
  const notexScopes = Object.freeze(['observe', 'start', ...optionalScopes]);

  // The product persists its registration through save(). Unknown turns must be
  // revisited before pinning a once notification. Never pin another client's turn.
  async function registerNotex(local, {clientId, conversationId, mode}, save, options) {
    check(['watch','once','mute','off'].includes(mode) && typeof save === 'function');
    if (mode === 'off') {
      local.revoke(clientId, conversationId);
      await save({conversationId, mode});
      return;
    }
    if (mode === 'mute') {
      await save({conversationId, mode});
      return local.grant(clientId, conversationId, notexScopes);
    }
    return local.bind(clientId, conversationId, notexScopes, async ({state, origin}) => {
      const record = {conversationId, mode};
      if (state.runtime === 'active' && state.latestTurn?.status === 'inProgress') {
        if (origin === 'unknown') record.pendingTurnId = state.latestTurn.turnId;
        if (origin === 'editor' || origin === 'self') record.pinnedTurnId = state.latestTurn.turnId;
      }
      await save(record);
    }, options);
  }

  function snapshot(id, state) {
    const {runtime, latestTurn, activeFlags, ...metadata} = state;
    const threadRuntimeStatus = {type:runtime};
    if (runtime === 'active') threadRuntimeStatus.activeFlags = activeFlags;
    return {id, turns: latestTurn ? [latestTurn] : [], threadRuntimeStatus, requests:[], ...metadata};
  }

  function localId({conversationId, hostId = 'local'}) {
    check(hostId === 'local', 'IPC_UNSUPPORTED_HOST');
    return conversationId;
  }

  // Compatibility surface for Notex's agent. Operation IDs come from the
  // product's journal so reconnecting cannot silently create a second job.
  class NotexClient extends EventEmitter {
    #open;
    #connecting;
    #peer;
    #closed = false;
    #subscriptions = new Map();
    #revision = 0;

    constructor(credentials, {open = connect} = {}) {
      super();
      this.#open = () => open(credentials);
    }

    async #connection() {
      check(!this.#closed, 'IPC_CLOSED');
      if (this.#peer && !this.#peer.closed) return this.#peer;
      if (!this.#connecting) this.#connecting = this.#open().then(peer => {
        if (this.#closed) {
          peer.close();
          throw fault('IPC_CLOSED');
        }
        this.#peer = peer;
        for (const kind of ['status', 'reset']) peer.on(kind, event => {
          const sub = this.#subscriptions.get(event.conversationId);
          if (!sub || sub.peer !== peer || sub.token !== event.subscriptionId || sub.seq >= event.revision) return;
          sub.seq = event.revision;
          if (kind === 'reset') this.#reset(event.conversationId);
          else this.#publish(event.conversationId, event.state);
        });
        peer.once('disconnect', () => {
          if (this.#peer !== peer) return;
          this.#peer = undefined;
          for (const [id, sub] of this.#subscriptions) if (sub.peer === peer) this.#reset(id);
          if (!this.#closed) this.emit('disconnected', fault('IPC_DISCONNECTED'));
        });
        return peer;
      }).finally(() => { this.#connecting = undefined; });
      return this.#connecting;
    }

    #reset(conversationId) {
      this.#subscriptions.delete(conversationId);
      this.emit('streamReset', {conversationId, hostId:'local'});
    }

    #publish(conversationId, state) {
      this.emit('threadState', {conversationId, hostId:'local', change:{
        type:'snapshot', revision:++this.#revision, conversationState:snapshot(conversationId, state)
      }});
    }

    async connect() {
      const {info} = await this.#connection();
      return {clientId:'prodexy', version:info.brokerVersion, transport:'app-server-stdio',
        capabilities:info.capabilities, runningVersions:[info.brokerVersion], builds:[info.build]};
    }

    async #request(method, args, capability) {
      const peer = await this.#connection();
      if (capability) {
        check(peer.info.capabilities?.includes(capability),
          capability === 'controls-v1' ? 'IPC_COMMANDS_UNAVAILABLE' : 'IPC_QUESTIONS_UNAVAILABLE');
      }
      return peer.request(method, args);
    }

    async diagnose() {
      return this.#request('diagnose', {});
    }

    async discoverOwner(args) {
      const conversationId = localId(args);
      try {
        await this.#request('owner', {conversationId});
        return {clientId:'prodexy', hostId:'local', conversationId, supportsUntrustedAppInput:false};
      } catch (error) {
        if (error.code === 'IPC_NO_OWNER') return null;
        throw error;
      }
    }

    async followConversation(args) {
      const id = localId(args);
      const old = this.unfollowConversation(args);
      const sub = {};
      this.#subscriptions.set(id, sub);
      try {
        await old;
        const peer = sub.peer = await this.#connection();
        if (this.#subscriptions.get(id) !== sub) return null;
        const result = await peer.request('follow', {conversationId:id});
        if (this.#subscriptions.get(id) !== sub) {
          await peer.request('unfollow', {conversationId:id, subscriptionId:result.subscriptionId});
          return null;
        }
        sub.token = result.subscriptionId;
        sub.seq = result.revision;
        this.#publish(id, result.state);
        return {clientId:'prodexy', hostId:'local', conversationId:id};
      } catch (error) {
        if (this.#subscriptions.get(id) === sub) this.#subscriptions.delete(id);
        throw error;
      }
    }

    async unfollowConversation(args) {
      const conversationId = localId(args);
      const sub = this.#subscriptions.get(conversationId);
      this.#subscriptions.delete(conversationId);
      if (sub?.token) await sub.peer.request('unfollow', {conversationId, subscriptionId:sub.token});
      return !!sub;
    }

    async inspectConversation(args) {
      const conversationId = localId(args);
      const data = await this.#request('inspect', {conversationId, kind:args.kind}, 'controls-v1');
      return {...data, state:snapshot(conversationId, data.state)};
    }

    async startTurn(args) {
      const conversationId = localId(args);
      const {text, operationId, settings} = args;
      check(args.expectedTurnId == null, 'IPC_UNSUPPORTED_PRECONDITION');
      check(identifier(operationId));
      const result = await this.#request('start', {conversationId, text, operationId, settings},
        settings !== undefined ? 'controls-v1' : undefined);
      check(result.delivery === 'accepted' && result.turnId, 'IPC_OUTCOME_UNKNOWN');
      return {ownerClientId:'prodexy', result:{turn:{id:result.turnId}}};
    }

    async turnOrigin(args) {
      const {origin} = await this.#request('turnOrigin', {conversationId:localId(args), turnId:args.turnId});
      return origin;
    }

    async outcome(args) {
      return this.#request('outcome', {conversationId:localId(args), operationId:args.operationId});
    }

    async readUserInputs(args) {
      const conversationId = localId(args);
      const {requests} = await this.#request('inputs', {conversationId}, 'questions-v1');
      const allowed = new Set();
      for (const turnId of new Set(requests.map(r => r.turnId))) {
        const origin = await this.turnOrigin({conversationId, turnId});
        if (origin === 'other') continue;
        check(['editor','self'].includes(origin), 'IPC_ORIGIN_UNAVAILABLE');
        allowed.add(turnId);
      }
      return {requests:requests.filter(r => allowed.has(r.turnId))};
    }

    async submitUserInput(args) {
      const conversationId = localId(args);
      const {operationId, request, answers} = args;
      check(identifier(operationId));
      const peer = await this.#connection();
      check(peer.info.capabilities?.includes('questions-v1'), 'IPC_QUESTIONS_UNAVAILABLE');
      const origin = await this.turnOrigin({conversationId, turnId:request?.turnId});
      check(origin !== 'other', 'IPC_FORBIDDEN');
      check(['editor','self'].includes(origin), 'IPC_ORIGIN_UNAVAILABLE');
      const data = await this.#request('answer', {conversationId, operationId, request, answers}, 'questions-v1');
      check(data.delivery === 'accepted', 'IPC_OUTCOME_UNKNOWN');
      return data.turnId ? {ok:true, turnId:data.turnId} : {ok:true};
    }

    close() {
      this.#closed = true;
      this.#subscriptions.clear();
      this.#peer?.close();
    }
  }

  return { NotexClient, notexScopes, registerNotex };
}

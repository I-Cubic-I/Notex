import { CodexClient as CodexIpcClient } from './codex-client.mjs';
import { ActivityState } from './activity-state.mjs';
import { UserInputState } from './user-input.mjs';

// One read-only IPC connection for all registered conversations. ActivityState
// retains status only; UserInputState separately retains public pending questions.
export class ActivityMonitor {
  constructor({ clientFactory = () => new CodexIpcClient(), now = Date.now } = {}) {
    this.clientFactory = clientFactory;
    this.now = now;
    this.client = null;
    this.states = new Map();
    this.inputs = new Map();
    this.retryAt = new Map();
    this.refresh = new Set();
    this.snapshotDeadline = new Map();
    this.nextConnectAt = 0;
    this.stopped = false;
  }

  current(id) { return this.states.get(id)?.current || { known: false, working: false }; }
  questions(id) { return this.inputs.get(id)?.current || { known: false, requests: [] }; }

  async sync(targets) {
    if (this.stopped) return;
    const desired = new Map(targets.map(target => [target.id, target]));
    if (!desired.size) {
      this.client?.close();
      this.client = null;
      this.states.clear();
      this.inputs.clear();
      this.snapshotDeadline.clear();
      this.retryAt.clear();
      this.refresh.clear();
      return;
    }
    if (!this.client) {
      if (this.now() < this.nextConnectAt) return;
      const client = this.clientFactory();
      this.client = client;
      client.on('threadState', params => {
        if (this.stopped || this.client !== client) return;
        const state = this.states.get(params.conversationId);
        if (!state) return;
        const accepted = state.accept(params.change);
        const input = this.inputs.get(params.conversationId);
        input?.accept(params.change);
        if (!accepted && !state.current.known) this.refresh.add(params.conversationId);
        if (accepted && state.current.known) {
          this.refresh.delete(params.conversationId);
          this.snapshotDeadline.delete(params.conversationId);
        }
        if (input?.needsSnapshot) this.refresh.add(params.conversationId);
      });
      client.on('streamReset', ({ conversationId } = {}) => {
        if (this.stopped || this.client !== client) return;
        for (const id of conversationId ? [conversationId] : this.states.keys()) {
          if (this.states.has(id)) this.states.set(id, new ActivityState());
          if (this.inputs.has(id)) this.inputs.set(id, new UserInputState(id));
          this.refresh.add(id);
        }
      });
      client.on('disconnected', () => {
        if (this.client !== client) return;
        this.client = null;
        this.states.clear();
        this.inputs.clear();
        this.refresh.clear();
        this.retryAt.clear();
        this.snapshotDeadline.clear();
        this.nextConnectAt = this.now() + 5000;
      });
      try { await client.connect(); }
      catch {
        client.close();
        if (this.client === client) this.client = null;
        this.nextConnectAt = this.now() + 30000;
        return;
      }
    }
    const client = this.client;
    if (!client || this.stopped) return;
    for (const id of this.states.keys()) {
      if (desired.has(id)) continue;
      this.states.delete(id);
      this.inputs.delete(id);
      this.refresh.delete(id);
      this.retryAt.delete(id);
      this.snapshotDeadline.delete(id);
      await client.unfollowConversation({ conversationId: id }).catch(() => {});
    }
    for (const [id, target] of desired) {
      if (this.stopped || this.client !== client) break;
      if (this.snapshotDeadline.has(id) && this.snapshotDeadline.get(id) <= this.now()) this.refresh.add(id);
      if ((this.retryAt.get(id) || 0) > this.now()) continue;
      if (this.states.has(id) && !this.refresh.has(id)) continue;
      if (this.refresh.delete(id)) await client.unfollowConversation({ conversationId: id }).catch(() => {});
      if (this.stopped || this.client !== client) break;
      this.states.set(id, new ActivityState());
      this.inputs.set(id, new UserInputState(id));
      this.snapshotDeadline.set(id, this.now() + 10000);
      try {
        const owner = await client.followConversation({ conversationId: id, hostId: target.hostId || 'local' });
        if (this.stopped || this.client !== client) break;
        if (!owner) throw new Error('Activity subscription was cancelled');
        this.retryAt.set(id, this.now() + 5000);
      } catch {
        if (this.stopped || this.client !== client) break;
        this.states.delete(id);
        this.inputs.delete(id);
        this.snapshotDeadline.delete(id);
        this.retryAt.set(id, this.now() + 30000);
      }
    }
  }

  stop() {
    this.stopped = true;
    this.client?.close();
    this.client = null;
    this.states.clear();
    this.inputs.clear();
    this.snapshotDeadline.clear();
    this.retryAt.clear();
    this.refresh.clear();
  }
}

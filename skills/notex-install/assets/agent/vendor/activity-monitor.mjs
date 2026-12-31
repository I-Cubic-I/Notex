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
    this.targets = new Map();
    this.inputs = new Map();
    this.retryAt = new Map();
    this.refresh = new Set();
    this.snapshotDeadline = new Map();
    this.nextConnectAt = 0;
    this.stopped = false;
  }

  current(id) { return this.states.get(id)?.current || { known: false, working: false }; }
  completedTurns(id, registrationKey) {
    const target = this.targets.get(id);
    if (target?.registrationKey === registrationKey) return target?.completed;
  }
  hasCompletions() {
    for (const target of this.targets.values()) if (target.completed?.size) return true;
    return false;
  }
  questions(id) { return this.inputs.get(id)?.current || { known: false, requests: [] }; }

  async sync(targets) {
    if (this.stopped) return;
    const desired = new Map(targets.map(target => [target.id, target]));
    // A local grant can be replaced while the conversation stays open. Its
    // old subscription is no longer authorized, even if we never saw "off".
    for (const [id, target] of desired) {
      const prior = this.targets.get(id);
      if (prior && prior.registrationKey === target.registrationKey && prior.watch === target.watch) {
        desired.set(id, prior);
        continue;
      }
      desired.set(id, { ...target, completed: target.watch && target.registrationKey ? new Set() : undefined });
      if (prior) {
        this.retryAt.delete(id);
        if (this.states.has(id)) {
          this.states.delete(id);
          this.inputs.delete(id);
          this.refresh.add(id);
        }
      }
    }
    for (const id of this.targets.keys()) if (!desired.has(id)) this.retryAt.delete(id);
    this.targets = desired;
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
        const previous = state.state;
        const accepted = state.accept(params.change);
        // Prodexy publishes one validated latest-turn snapshot per change.
        // Ignore initial history, but retain every new completion until the
        // agent journals it, even if the next relay poll sees an idle editor.
        const completed = this.targets.get(params.conversationId)?.completed;
        if (accepted && previous && completed && params.change.type === 'snapshot') {
          const before = previous.turns?.at(-1);
          const latest = state.state.turns?.at(-1);
          if (latest?.status === 'completed' && latest.turnId &&
              (before?.turnId !== latest.turnId || before.status !== 'completed')) {
            completed.add(latest.turnId);
          }
        }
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
    this.targets.clear();
    this.client?.close();
    this.client = null;
    this.states.clear();
    this.inputs.clear();
    this.snapshotDeadline.clear();
    this.retryAt.clear();
    this.refresh.clear();
  }
}

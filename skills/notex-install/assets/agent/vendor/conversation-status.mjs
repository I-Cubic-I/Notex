import { CodexClient as CodexIpcClient } from './codex-client.mjs';
import { ActivityState } from './activity-state.mjs';
import { validThreadId } from './storage.mjs';

const unknownActivity = () => ({ known: false, working: false });
const metadataText = value => typeof value === 'string' && value.trim() && value.length <= 128 &&
  !/[\u0000-\u001f\u007f]/.test(value) ? value : undefined;

function contextUsage(state) {
  if (state.resumeState !== 'resumed') return undefined;
  const windowTokens = state.latestTokenUsageInfo?.modelContextWindow;
  const total = state.latestTokenUsageInfo?.last?.totalTokens;
  if (typeof windowTokens !== 'number' || !Number.isFinite(windowTokens) || windowTokens <= 0 ||
      typeof total !== 'number' || !Number.isFinite(total) || total < 0) return undefined;
  const usedTokens = Math.min(total, windowTokens);
  return { usedTokens, windowTokens, remainingTokens: windowTokens - usedTokens,
    usedPercent: Math.round(usedTokens / windowTokens * 1000) / 10 };
}

// Read one owner-authenticated stream snapshot without starting or resuming a
// turn. Copy only status/model/context metadata; never retain the conversation.
export async function readConversationStatus({ id, hostId = 'local',
  clientFactory = () => new CodexIpcClient(), timeoutMs = 10000, now = Date.now } = {}) {
  const checkedAt = () => {
    try { return new Date(now()).toISOString(); }
    catch { return new Date().toISOString(); }
  };
  const unavailable = reason => ({ available: false, checkedAt: checkedAt(), activity: unknownActivity(), reason });
  if (!validThreadId(id) || !Number.isInteger(timeoutMs) || timeoutMs < 1 || timeoutMs > 60000) return unavailable('invalid-request');
  if (hostId !== 'local') return unavailable('unsupported-host');

  return new Promise(resolve => {
    let client, timer, settled = false;
    const listeners = [];
    const finish = result => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      for (const [event, listener] of listeners) {
        try { client.removeListener(event, listener); } catch { /* Best-effort cleanup. */ }
      }
      // Both operations are attempted even after failed discovery or disconnect.
      // Closing immediately also cancels a pending follow on the real adapter.
      try { Promise.resolve(client?.unfollowConversation({ conversationId: id, hostId })).catch(() => {}); } catch { /* Closed connection. */ }
      try { Promise.resolve(client?.close()).catch(() => {}); } catch { /* Closed connection. */ }
      resolve(result);
    };
    const addListener = (event, listener) => { client.on(event, listener); listeners.push([event, listener]); };
    try {
      client = clientFactory();
      addListener('threadState', params => {
        if (settled || params?.conversationId !== id || params.hostId !== hostId || params.change?.type !== 'snapshot') return;
        try {
          const state = params.change.conversationState;
          if (!state || (state.id !== undefined && state.id !== id)) return finish(unavailable('invalid-snapshot'));
          const reducer = new ActivityState();
          if (!reducer.accept(params.change)) return finish(unavailable('invalid-snapshot'));
          const model = metadataText(state.latestModel);
          const reasoningEffort = metadataText(state.latestReasoningEffort);
          const context = contextUsage(state);
          finish({ available: true, checkedAt: checkedAt(), activity: reducer.current,
            ...(model ? { model } : {}), ...(reasoningEffort ? { reasoningEffort } : {}),
            ...(context ? { context } : {}) });
        } catch { finish(unavailable('invalid-snapshot')); }
      });
      addListener('disconnected', () => finish(unavailable('disconnected')));
      addListener('error', () => finish(unavailable('unavailable')));
      addListener('streamReset', params => {
        if (!params?.conversationId || (params.conversationId === id && (!params.hostId || params.hostId === hostId))) {
          finish(unavailable('disconnected'));
        }
      });
      timer = setTimeout(() => finish(unavailable('timeout')), timeoutMs);
      // Listener registration precedes follow so an immediate snapshot is safe.
      Promise.resolve().then(() => client.followConversation({ conversationId: id, hostId }))
        .then(owner => { if (!owner) finish(unavailable('unavailable')); })
        .catch(() => finish(unavailable('unavailable')));
    } catch { finish(unavailable('unavailable')); }
  });
}

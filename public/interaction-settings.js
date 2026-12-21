import { t, bindText, getLanguage, onLanguageChange } from './i18n.js';

// Module-shared confirmed allowQuestionsByDefault (global studio pref): a
// confirmed PATCH/refresh in one instance fans out to siblings synchronously
// so sendMessage defaults stay fresh. Siblings adopt only when no own save is
// in flight, preserving dirty drafts.
let sharedAllowQuestions = null;
let sharedAllowQuestionsRevision = -1;
const sharedAllowQuestionsListeners = new Set();
function revisionNumber(value) {
  return typeof value === 'number' && Number.isFinite(value) ? value : undefined;
}
function publishAllowQuestions(value, revision) {
  if (typeof value !== 'boolean') return false;
  const rev = revisionNumber(revision);
  // Server revision ordering (same class as computer prefs): a delayed GET or
  // a stale PATCH ack with an older revision must never roll back a newer
  // confirmed value. Reads without a revision keep the legacy merge path.
  if (rev !== undefined) {
    if (rev < sharedAllowQuestionsRevision) return false;
    if (rev > sharedAllowQuestionsRevision) sharedAllowQuestionsRevision = rev;
  }
  sharedAllowQuestions = value;
  for (const fn of [...sharedAllowQuestionsListeners]) {
    try {
      fn(value);
    } catch {}
  }
  return true;
}
// Global Studio policy for conversations an agent opens on its own
// (GET/PATCH /api/studio-preferences, field `agentSessionCreation`). Subagents
// and conversations you create yourself are never covered by it.
export const AGENT_SESSION_CREATION_MODES = ['allow', 'ask', 'deny'];
// Server default is 'allow': a missing or unknown value reads as allow.
export function normalizeAgentSessionCreation(value) {
  return AGENT_SESSION_CREATION_MODES.includes(value) ? value : 'allow';
}
export function createInteractionSettings({
  api,
  getContext,
  onStudioPreferences,
  getElement = null,
  domId = null,
  instanceId = '',
  isPrimary = true,
} = {}) {
  void domId;
  void instanceId;
  void isPrimary;
  const $ = (id) => (typeof getElement === 'function' ? getElement(id) : document.getElementById(id));
  const core = window.__PRIME_STUDIO_NOTIFICATIONS__ === true && window.__TAURI__?.core;
  let defaultBusy = false,
    notificationsBusy = false,
    sessionCreationBusy = false,
    confirmedSessionCreation = 'allow',
    evolutionBusy = false,
    confirmedEvolutionMode = 'normal',
    subagentPromptBusy = false,
    confirmedSubagentPromptMode = 'full',
    hotSessionsBusy = false,
    confirmedHotSessions = 5,
    liveMessageModeBusy = false,
    confirmedLiveMessageMode = 'steer',
    compactionThresholdBusy = false,
    confirmedCompactionThreshold = 80,
    compactionKeepTurnsBusy = false,
    confirmedCompactionKeepTurns = 2,
    compactionRetainedCapBusy = false,
    confirmedCompactionRetainedCap = 20000,
    preferences;
  const normalizeLiveMessageMode = (value) => (value === 'follow_up' ? 'follow_up' : 'steer');
  const normalizeEvolutionMode = (value) =>
    ['normal', 'standard', 'aggressive'].includes(value) ? value : 'normal';
  const normalizeSubagentPromptMode = (value) => (value === 'compact' ? 'compact' : 'full');
  const normalizeHotSessions = (value) => {
    const count = Number(value);
    return Number.isInteger(count) && count >= 3 && count <= 10 ? count : 5;
  };
  const normalizeCompactionThreshold = (value) =>
    [70, 80, 90].includes(Number(value)) ? Number(value) : 80;
  const normalizeCompactionKeepTurns = (value) => {
    const count = Number(value);
    return Number.isInteger(count) && count >= 0 && count <= 3 ? count : 2;
  };
  const normalizeCompactionRetainedCap = (value) => {
    const cap = Number(value);
    return [0, 10000, 20000, 30000].includes(cap) ? cap : 20000;
  };
  const error = (id, failed) => {
    $(id).hidden = !failed;
    bindText($(id), () => (failed ? t('interactionSettings.saveError') : ''));
  };
  function onSharedAllowQuestions(value) {
    if (defaultBusy || typeof value !== 'boolean') return;
    try {
      $('default-allow-questions').checked = value;
    } catch {}
  }
  sharedAllowQuestionsListeners.add(onSharedAllowQuestions);
  if (sharedAllowQuestions !== null) onSharedAllowQuestions(sharedAllowQuestions);
  // The agent-session policy lives in the same preferences snapshot: it is
  // read with the questions default and never overwrites an in-flight save.
  const sessionCreationControl = () => {
    try {
      return $('agent-session-creation');
    } catch {
      return null;
    }
  };
  function applyAgentSessionCreation(value) {
    if (sessionCreationBusy) return;
    confirmedSessionCreation = normalizeAgentSessionCreation(value);
    const control = sessionCreationControl();
    if (control) control.value = confirmedSessionCreation;
  }
  const evolutionControl = () => {
    try {
      return $('evolution-mode');
    } catch {
      return null;
    }
  };
  const subagentPromptControl = () => {
    try {
      return $('subagent-prompt-mode');
    } catch {
      return null;
    }
  };
  const hotSessionsControl = () => {
    try {
      return $('hot-sessions');
    } catch {
      return null;
    }
  };
  const hotSessionsValue = () => {
    try {
      return $('hot-sessions-value');
    } catch {
      return null;
    }
  };
  function renderHotSessions(value) {
    const control = hotSessionsControl();
    if (control) control.value = String(value);
    const output = hotSessionsValue();
    if (output) output.textContent = String(value);
  }
  function applyHotSessions(value) {
    if (hotSessionsBusy) return;
    confirmedHotSessions = normalizeHotSessions(value);
    renderHotSessions(confirmedHotSessions);
  }
  const compactionThresholdControl = () => {
    try {
      return $('compaction-threshold');
    } catch {
      return null;
    }
  };
  const compactionKeepTurnsControl = () => {
    try {
      return $('compaction-keep-turns');
    } catch {
      return null;
    }
  };
  const compactionRetainedCapControl = () => {
    try {
      return $('compaction-retained-cap');
    } catch {
      return null;
    }
  };
  function applyCompactionThreshold(value) {
    if (compactionThresholdBusy) return;
    confirmedCompactionThreshold = normalizeCompactionThreshold(value);
    const control = compactionThresholdControl();
    if (control) control.value = String(confirmedCompactionThreshold);
  }
  function applyCompactionKeepTurns(value) {
    if (compactionKeepTurnsBusy) return;
    confirmedCompactionKeepTurns = normalizeCompactionKeepTurns(value);
    const control = compactionKeepTurnsControl();
    if (control) control.value = String(confirmedCompactionKeepTurns);
  }
  function applyCompactionRetainedCap(value) {
    if (compactionRetainedCapBusy) return;
    confirmedCompactionRetainedCap = normalizeCompactionRetainedCap(value);
    const control = compactionRetainedCapControl();
    if (control) control.value = String(confirmedCompactionRetainedCap);
  }
  const liveModeButtons = () => {
    try {
      return [$('live-message-mode-steer'), $('live-message-mode-follow-up')].filter(Boolean);
    } catch {
      return [];
    }
  };
  function renderLiveMessageMode(value) {
    for (const button of liveModeButtons())
      button.setAttribute('aria-pressed', String(button.dataset.mode === value));
  }
  function applyLiveMessageMode(value) {
    if (liveMessageModeBusy) return;
    confirmedLiveMessageMode = normalizeLiveMessageMode(value);
    renderLiveMessageMode(confirmedLiveMessageMode);
  }
  function applyEvolutionMode(value) {
    if (evolutionBusy) return;
    confirmedEvolutionMode = normalizeEvolutionMode(value);
    const control = evolutionControl();
    if (control) control.value = confirmedEvolutionMode;
  }
  function applySubagentPromptMode(value) {
    if (subagentPromptBusy) return;
    confirmedSubagentPromptMode = normalizeSubagentPromptMode(value);
    const control = subagentPromptControl();
    if (control) control.value = confirmedSubagentPromptMode;
  }
  async function refreshDefault() {
    if (defaultBusy) return;
    defaultBusy = true;
    $('default-allow-questions').disabled = true;
    try {
      const result = await api('/api/studio-preferences');
      const incomingRev = revisionNumber(result?.revision);
      // Late GET safety: a stale read (older revision than the shared
      // confirmed snapshot) adopts the shared value instead of rolling back
      // this checkbox, and never notifies the parent with old data.
      if (
        incomingRev !== undefined &&
        incomingRev < sharedAllowQuestionsRevision &&
        sharedAllowQuestions !== null
      ) {
        try {
          $('default-allow-questions').checked = sharedAllowQuestions;
        } catch {}
        error('default-questions-error', false);
      } else {
        $('default-allow-questions').checked = result.allowQuestionsByDefault;
        publishAllowQuestions(result.allowQuestionsByDefault, incomingRev);
        applyAgentSessionCreation(result.agentSessionCreation);
        applyEvolutionMode(result.evolutionMode);
        applySubagentPromptMode(result.subagentPromptMode);
        applyHotSessions(result.hotSessions);
        applyLiveMessageMode(result.liveMessageMode);
        applyCompactionThreshold(result.compactionThresholdPercent);
        applyCompactionKeepTurns(result.compactionKeepRecentTurns);
        applyCompactionRetainedCap(result.compactionRetainedTokenCap);
        onStudioPreferences(result);
        error('default-questions-error', false);
        error('agent-session-creation-error', false);
        error('evolution-mode-error', false);
        error('subagent-prompt-mode-error', false);
        error('hot-sessions-error', false);
        error('live-message-mode-error', false);
        error('compaction-threshold-error', false);
        error('compaction-keep-turns-error', false);
        error('compaction-retained-cap-error', false);
      }
    } catch {
      error('default-questions-error', true);
    } finally {
      defaultBusy = false;
      $('default-allow-questions').disabled = getContext().readOnly;
      const control = sessionCreationControl();
      if (control && !sessionCreationBusy) control.disabled = getContext().readOnly;
      const evolution = evolutionControl();
      if (evolution && !evolutionBusy) evolution.disabled = getContext().readOnly;
      const subagentPrompt = subagentPromptControl();
      if (subagentPrompt && !subagentPromptBusy) subagentPrompt.disabled = getContext().readOnly;
      const hotSessions = hotSessionsControl();
      if (hotSessions && !hotSessionsBusy) hotSessions.disabled = getContext().readOnly;
      if (!liveMessageModeBusy)
        for (const button of liveModeButtons()) button.disabled = getContext().readOnly;
      const compactionThreshold = compactionThresholdControl();
      if (compactionThreshold && !compactionThresholdBusy)
        compactionThreshold.disabled = getContext().readOnly;
      const compactionKeepTurns = compactionKeepTurnsControl();
      if (compactionKeepTurns && !compactionKeepTurnsBusy)
        compactionKeepTurns.disabled = getContext().readOnly;
      const compactionRetainedCap = compactionRetainedCapControl();
      if (compactionRetainedCap && !compactionRetainedCapBusy)
        compactionRetainedCap.disabled = getContext().readOnly;
    }
  }
  $('default-allow-questions').onchange = async () => {
    if (defaultBusy || getContext().readOnly) return;
    defaultBusy = true;
    const control = $('default-allow-questions'),
      value = control.checked;
    control.disabled = true;
    try {
      const result = await api('/api/studio-preferences', {
        method: 'PATCH',
        body: { allowQuestionsByDefault: value },
      });
      const ackRev = revisionNumber(result?.revision);
      // Stale PATCH ack (older revision than the shared confirmed snapshot,
      // e.g. out-of-order completions): restore the shared value, never
      // publish and never notify the parent with old data.
      if (ackRev !== undefined && ackRev < sharedAllowQuestionsRevision && sharedAllowQuestions !== null) {
        control.checked = sharedAllowQuestions;
        error('default-questions-error', false);
      } else {
        onStudioPreferences(result);
        control.checked = result.allowQuestionsByDefault;
        publishAllowQuestions(result.allowQuestionsByDefault, ackRev);
        error('default-questions-error', false);
      }
    } catch {
      control.checked = !value;
      error('default-questions-error', true);
    } finally {
      defaultBusy = false;
      control.disabled = getContext().readOnly;
    }
  };
  const sessionCreationNode = sessionCreationControl();
  if (sessionCreationNode) {
    sessionCreationNode.value = confirmedSessionCreation;
    sessionCreationNode.onchange = async () => {
      const control = sessionCreationControl();
      if (!control || sessionCreationBusy || getContext().readOnly) return;
      const value = normalizeAgentSessionCreation(control.value),
        previous = confirmedSessionCreation;
      // An unknown value in the select can only come from tampering: write the
      // normalized value back so the form always matches what is sent.
      control.value = value;
      if (value === previous) return;
      sessionCreationBusy = true;
      control.disabled = true;
      try {
        const result = await api('/api/studio-preferences', {
          method: 'PATCH',
          body: { agentSessionCreation: value },
        });
        confirmedSessionCreation = normalizeAgentSessionCreation(result?.agentSessionCreation);
        control.value = confirmedSessionCreation;
        // The ack carries the whole snapshot: publishing its revision keeps the
        // questions default fresh and makes a late GET detectable as stale.
        publishAllowQuestions(result?.allowQuestionsByDefault, revisionNumber(result?.revision));
        onStudioPreferences(result);
        error('agent-session-creation-error', false);
      } catch {
        control.value = previous;
        error('agent-session-creation-error', true);
      } finally {
        sessionCreationBusy = false;
        control.disabled = getContext().readOnly;
      }
    };
  }
  const evolutionNode = evolutionControl();
  if (evolutionNode) {
    evolutionNode.value = confirmedEvolutionMode;
    evolutionNode.onchange = async () => {
      const control = evolutionControl();
      if (!control || evolutionBusy || getContext().readOnly) return;
      const value = normalizeEvolutionMode(control.value),
        previous = confirmedEvolutionMode;
      control.value = value;
      if (value === previous) return;
      evolutionBusy = true;
      control.disabled = true;
      try {
        const result = await api('/api/studio-preferences', {
          method: 'PATCH',
          body: { evolutionMode: value },
        });
        confirmedEvolutionMode = normalizeEvolutionMode(result?.evolutionMode);
        control.value = confirmedEvolutionMode;
        publishAllowQuestions(result?.allowQuestionsByDefault, revisionNumber(result?.revision));
        onStudioPreferences(result);
        error('evolution-mode-error', false);
      } catch {
        control.value = previous;
        error('evolution-mode-error', true);
      } finally {
        evolutionBusy = false;
        control.disabled = getContext().readOnly;
      }
    };
  }
  const subagentPromptNode = subagentPromptControl();
  if (subagentPromptNode) {
    subagentPromptNode.value = confirmedSubagentPromptMode;
    subagentPromptNode.onchange = async () => {
      const control = subagentPromptControl();
      if (!control || subagentPromptBusy || getContext().readOnly) return;
      const value = normalizeSubagentPromptMode(control.value),
        previous = confirmedSubagentPromptMode;
      control.value = value;
      if (value === previous) return;
      subagentPromptBusy = true;
      control.disabled = true;
      try {
        const result = await api('/api/studio-preferences', {
          method: 'PATCH',
          body: { subagentPromptMode: value },
        });
        confirmedSubagentPromptMode = normalizeSubagentPromptMode(result?.subagentPromptMode);
        control.value = confirmedSubagentPromptMode;
        publishAllowQuestions(result?.allowQuestionsByDefault, revisionNumber(result?.revision));
        onStudioPreferences(result);
        error('subagent-prompt-mode-error', false);
      } catch {
        control.value = previous;
        error('subagent-prompt-mode-error', true);
      } finally {
        subagentPromptBusy = false;
        control.disabled = getContext().readOnly;
      }
    };
  }
  const hotSessionsNode = hotSessionsControl();
  if (hotSessionsNode) {
    renderHotSessions(confirmedHotSessions);
    hotSessionsNode.oninput = () => {
      const output = hotSessionsValue();
      if (output) output.textContent = String(normalizeHotSessions(hotSessionsNode.value));
    };
    hotSessionsNode.onchange = async () => {
      const control = hotSessionsControl();
      if (!control || hotSessionsBusy || getContext().readOnly) return;
      const value = normalizeHotSessions(control.value);
      const previous = confirmedHotSessions;
      renderHotSessions(value);
      if (value === previous) return;
      hotSessionsBusy = true;
      control.disabled = true;
      try {
        const result = await api('/api/studio-preferences', {
          method: 'PATCH',
          body: { hotSessions: value },
        });
        confirmedHotSessions = normalizeHotSessions(result?.hotSessions);
        renderHotSessions(confirmedHotSessions);
        publishAllowQuestions(result?.allowQuestionsByDefault, revisionNumber(result?.revision));
        onStudioPreferences(result);
        error('hot-sessions-error', false);
      } catch {
        confirmedHotSessions = previous;
        renderHotSessions(previous);
        error('hot-sessions-error', true);
      } finally {
        hotSessionsBusy = false;
        control.disabled = getContext().readOnly;
      }
    };
  }
  const compactionThresholdNode = compactionThresholdControl();
  if (compactionThresholdNode) {
    compactionThresholdNode.value = String(confirmedCompactionThreshold);
    compactionThresholdNode.onchange = async () => {
      const control = compactionThresholdControl();
      if (!control || compactionThresholdBusy || getContext().readOnly) return;
      const value = normalizeCompactionThreshold(control.value),
        previous = confirmedCompactionThreshold;
      control.value = String(value);
      if (value === previous) return;
      compactionThresholdBusy = true;
      control.disabled = true;
      try {
        const result = await api('/api/studio-preferences', {
          method: 'PATCH',
          body: { compactionThresholdPercent: value },
        });
        confirmedCompactionThreshold = normalizeCompactionThreshold(
          result?.compactionThresholdPercent,
        );
        control.value = String(confirmedCompactionThreshold);
        publishAllowQuestions(result?.allowQuestionsByDefault, revisionNumber(result?.revision));
        onStudioPreferences(result);
        error('compaction-threshold-error', false);
      } catch {
        control.value = String(previous);
        error('compaction-threshold-error', true);
      } finally {
        compactionThresholdBusy = false;
        control.disabled = getContext().readOnly;
      }
    };
  }
  const compactionKeepTurnsNode = compactionKeepTurnsControl();
  if (compactionKeepTurnsNode) {
    compactionKeepTurnsNode.value = String(confirmedCompactionKeepTurns);
    compactionKeepTurnsNode.onchange = async () => {
      const control = compactionKeepTurnsControl();
      if (!control || compactionKeepTurnsBusy || getContext().readOnly) return;
      const value = normalizeCompactionKeepTurns(control.value),
        previous = confirmedCompactionKeepTurns;
      control.value = String(value);
      if (value === previous) return;
      compactionKeepTurnsBusy = true;
      control.disabled = true;
      try {
        const result = await api('/api/studio-preferences', {
          method: 'PATCH',
          body: { compactionKeepRecentTurns: value },
        });
        confirmedCompactionKeepTurns = normalizeCompactionKeepTurns(
          result?.compactionKeepRecentTurns,
        );
        control.value = String(confirmedCompactionKeepTurns);
        publishAllowQuestions(result?.allowQuestionsByDefault, revisionNumber(result?.revision));
        onStudioPreferences(result);
        error('compaction-keep-turns-error', false);
      } catch {
        control.value = String(previous);
        error('compaction-keep-turns-error', true);
      } finally {
        compactionKeepTurnsBusy = false;
        control.disabled = getContext().readOnly;
      }
    };
  }
  const compactionRetainedCapNode = compactionRetainedCapControl();
  if (compactionRetainedCapNode) {
    compactionRetainedCapNode.value = String(confirmedCompactionRetainedCap);
    compactionRetainedCapNode.onchange = async () => {
      const control = compactionRetainedCapControl();
      if (!control || compactionRetainedCapBusy || getContext().readOnly) return;
      const value = normalizeCompactionRetainedCap(control.value),
        previous = confirmedCompactionRetainedCap;
      control.value = String(value);
      if (value === previous) return;
      compactionRetainedCapBusy = true;
      control.disabled = true;
      try {
        const result = await api('/api/studio-preferences', {
          method: 'PATCH',
          body: { compactionRetainedTokenCap: value },
        });
        confirmedCompactionRetainedCap = normalizeCompactionRetainedCap(
          result?.compactionRetainedTokenCap,
        );
        control.value = String(confirmedCompactionRetainedCap);
        publishAllowQuestions(result?.allowQuestionsByDefault, revisionNumber(result?.revision));
        onStudioPreferences(result);
        error('compaction-retained-cap-error', false);
      } catch {
        control.value = String(previous);
        error('compaction-retained-cap-error', true);
      } finally {
        compactionRetainedCapBusy = false;
        control.disabled = getContext().readOnly;
      }
    };
  }
  renderLiveMessageMode(confirmedLiveMessageMode);
  for (const button of liveModeButtons()) {
    button.onclick = async () => {
      if (liveMessageModeBusy || getContext().readOnly) return;
      const value = normalizeLiveMessageMode(button.dataset.mode),
        previous = confirmedLiveMessageMode;
      if (value === previous) return;
      liveMessageModeBusy = true;
      confirmedLiveMessageMode = value;
      renderLiveMessageMode(value);
      for (const item of liveModeButtons()) item.disabled = true;
      try {
        const result = await api('/api/studio-preferences', {
          method: 'PATCH',
          body: { liveMessageMode: value },
        });
        confirmedLiveMessageMode = normalizeLiveMessageMode(result?.liveMessageMode);
        renderLiveMessageMode(confirmedLiveMessageMode);
        publishAllowQuestions(result?.allowQuestionsByDefault, revisionNumber(result?.revision));
        onStudioPreferences(result);
        error('live-message-mode-error', false);
      } catch {
        confirmedLiveMessageMode = previous;
        renderLiveMessageMode(previous);
        error('live-message-mode-error', true);
      } finally {
        liveMessageModeBusy = false;
        for (const item of liveModeButtons()) item.disabled = getContext().readOnly;
      }
    };
  }
  const native = () => !!core && !getContext().remote;
  function renderNotifications() {
    for (const [id, key] of [
      ['notify-questions', 'questions'],
      ['notify-turn-complete', 'turnComplete'],
    ]) {
      $(id).checked = preferences?.[key] !== false;
      $(id).disabled = notificationsBusy || !preferences;
    }
  }
  async function refreshNotifications() {
    $('notification-options').hidden = !native();
    $('notifications-desktop-note').hidden = native();
    if (!native() || notificationsBusy) return;
    notificationsBusy = true;
    renderNotifications();
    try {
      preferences = await core.invoke('desktop_notification_preferences');
      error('notifications-error', false);
    } catch {
      error('notifications-error', true);
    } finally {
      notificationsBusy = false;
      renderNotifications();
    }
  }
  for (const [id, key] of [
    ['notify-questions', 'questions'],
    ['notify-turn-complete', 'turnComplete'],
  ]) {
    $(id).onchange = async () => {
      if (!native() || notificationsBusy) return;
      notificationsBusy = true;
      const value = $(id).checked,
        previous = preferences;
      preferences = { ...preferences, [key]: value };
      renderNotifications();
      try {
        preferences = await core.invoke('desktop_notification_preferences', { patch: { [key]: value } });
        error('notifications-error', false);
      } catch {
        preferences = previous;
        error('notifications-error', true);
      } finally {
        notificationsBusy = false;
        renderNotifications();
      }
    };
  }
  const syncLanguage = () => {
    if (native())
      void core
        .invoke('desktop_notification_preferences', {
          patch: { language: getLanguage() },
        })
        .catch(() => {});
  };
  const offLanguage = onLanguageChange(syncLanguage);
  syncLanguage();
  const root = () =>
    typeof getElement === 'function'
      ? getElement('settings-dialog')
      : document.getElementById('settings-dialog');
  return {
    refreshDefault,
    refreshNotifications,
    get root() {
      return root();
    },
    dispose: () => {
      try {
        sharedAllowQuestionsListeners.delete(onSharedAllowQuestions);
      } catch {}
      try {
        offLanguage?.();
      } catch {}
    },
  };
}

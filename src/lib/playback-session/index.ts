export type {
  ApplySameSourceRecoverHandlers,
  PlaybackSessionEffectSink,
} from './adapter-effects';
export {
  applySameSourceRecoverAction,
  executePlaybackSessionEffects,
  executeSaveProgressEffects,
} from './adapter-effects';
export type {
  PlaybackIntentAuthorityMode,
  ResolveAdapterAutomaticEffectAllowedInput,
  ResolveAutomaticEffectGateInput,
} from './authority';
export {
  getPlaybackIntentAuthorityMode,
  isPlaybackIntentSessionAuthorityEnabled,
  resolveAdapterAutomaticEffectAllowed,
  resolveAutomaticEffectGate,
} from './authority';
export { allowsAutomaticEffect, getAutomaticEffectGate } from './intent';
export {
  badPointScopeKey,
  isConfirmedBadPointFault,
  isRecoveryInFlightBlockingAdSkip,
  isResumePendingBlockingAdSkip,
  isSingleSegmentRecoverableFault,
  RECOVERY_R0_SOFT_OBSERVE_MS,
  RECOVERY_R1_MAX_ATTEMPTS,
  RECOVERY_R2_MAX_ATTEMPTS,
} from './recovery';
export type { PlaybackRecoveryAuthorityMode } from './recovery-authority';
export {
  getPlaybackRecoveryAuthorityMode,
  isPlaybackRecoverySessionAuthorityEnabled,
} from './recovery-authority';
export {
  createInitialPlaybackSessionState,
  DEFAULT_SEEK_SETTLED_AD_SKIP_GUARD_MS,
  reducePlaybackSession,
} from './reducer';
export type {
  StartupBudgetEvent,
  StartupBudgetState,
  StartupResumeProgress,
} from './startup-budget';
export {
  getStartupSourceTimeoutMs,
  isStartupWorkAllowed,
  STARTUP_BUDGET_MS,
  STARTUP_SOURCE_TIMEOUT_MS,
} from './startup-budget';
export type {
  AutomaticEffectKind,
  BadPointScope,
  PlaybackIntent,
  PlaybackIntentGateResult,
  PlaybackRecoveryStage,
  PlaybackSessionEffect,
  PlaybackSessionEvent,
  PlaybackSessionResult,
  PlaybackSessionSourceScore,
  PlaybackSessionState,
  RecoveryInFlightKind,
  RecoveryRuntimeEvidence,
  SameSourceRecoverAction,
  VideoSnapshot,
} from './types';

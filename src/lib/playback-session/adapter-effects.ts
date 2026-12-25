import type { PlaybackSessionEffect, SameSourceRecoverAction } from './types';

export interface ApplySameSourceRecoverHandlers {
  nudgePlayback: (targetTime: number | null) => void;
  restartLoad: () => void;
  recoverMedia: () => void;
  resumePlayback: (targetTime: number | null) => void;
  escapeBadPoint: (targetTime: number) => void;
}

/** Thin adapter: map Session sameSourceRecover action → runtime handlers. */
export function applySameSourceRecoverAction(
  action: SameSourceRecoverAction,
  targetTime: number | null,
  handlers: ApplySameSourceRecoverHandlers
): void {
  switch (action) {
    case 'nudge-playback':
      handlers.nudgePlayback(targetTime);
      return;
    case 'restart-load':
      handlers.restartLoad();
      return;
    case 'recover-media':
      handlers.recoverMedia();
      return;
    case 'resume-playback':
      handlers.resumePlayback(targetTime);
      return;
    case 'escape-bad-point':
      if (targetTime != null) {
        handlers.escapeBadPoint(targetTime);
      }
      return;
  }
}

export interface PlaybackSessionEffectSink {
  onProbeRecoverySources?: (
    effect: Extract<PlaybackSessionEffect, { type: 'probeRecoverySources' }>
  ) => void;
  onStartupBudgetExhausted?: (
    effect: Extract<PlaybackSessionEffect, { type: 'startupBudgetExhausted' }>
  ) => void;
  onStartupSourceTimeout?: (
    effect: Extract<PlaybackSessionEffect, { type: 'startupSourceTimeout' }>
  ) => void;
  onSwitchSource: (
    effect: Extract<PlaybackSessionEffect, { type: 'switchSource' }>
  ) => void;
  onSameSourceRecover: (
    effect: Extract<PlaybackSessionEffect, { type: 'sameSourceRecover' }>
  ) => void;
  onApplyRecoveryResume: (
    effect: Extract<PlaybackSessionEffect, { type: 'applyRecoveryResume' }>
  ) => void;
  onSkipAdWindow?: (
    effect: Extract<PlaybackSessionEffect, { type: 'skipAdWindow' }>
  ) => void;
  onShowAdSkipUndo?: (
    effect: Extract<PlaybackSessionEffect, { type: 'showAdSkipUndo' }>
  ) => void;
  onShowAutoSourceSwitchUndo?: (
    effect: Extract<PlaybackSessionEffect, { type: 'showAutoSourceSwitchUndo' }>
  ) => void;
  onRestoreAutoSourceSwitch?: (
    effect: Extract<PlaybackSessionEffect, { type: 'restoreAutoSourceSwitch' }>
  ) => void;
  onShowInPlayerFailure?: (
    effect: Extract<PlaybackSessionEffect, { type: 'showInPlayerFailure' }>
  ) => void;
  onRestoreAdSkipWindow?: (
    effect: Extract<PlaybackSessionEffect, { type: 'restoreAdSkipWindow' }>
  ) => void;
  onCancelAdSkip?: (
    effect: Extract<PlaybackSessionEffect, { type: 'cancelAdSkip' }>
  ) => void;
  onSaveProgress?: (
    effect: Extract<PlaybackSessionEffect, { type: 'saveProgress' }>
  ) => void;
  onEmitDebugEvent?: (
    effect: Extract<PlaybackSessionEffect, { type: 'emitDebugEvent' }>
  ) => void;
}

/** Thin adapter: execute Session effects without re-deciding recovery policy. */
export function executePlaybackSessionEffects(
  effects: readonly PlaybackSessionEffect[],
  sink: PlaybackSessionEffectSink
): void {
  for (const effect of effects) {
    switch (effect.type) {
      case 'startupBudgetExhausted':
        sink.onStartupBudgetExhausted?.(effect);
        break;
      case 'startupSourceTimeout':
        sink.onStartupSourceTimeout?.(effect);
        break;
      case 'switchSource':
        sink.onSwitchSource(effect);
        break;
      case 'sameSourceRecover':
        sink.onSameSourceRecover(effect);
        break;
      case 'applyRecoveryResume':
        sink.onApplyRecoveryResume(effect);
        break;
      case 'skipAdWindow':
        sink.onSkipAdWindow?.(effect);
        break;
      case 'showAdSkipUndo':
        sink.onShowAdSkipUndo?.(effect);
        break;
      case 'showAutoSourceSwitchUndo':
        sink.onShowAutoSourceSwitchUndo?.(effect);
        break;
      case 'restoreAutoSourceSwitch':
        sink.onRestoreAutoSourceSwitch?.(effect);
        break;
      case 'probeRecoverySources':
        sink.onProbeRecoverySources?.(effect);
        break;
      case 'showInPlayerFailure':
        sink.onShowInPlayerFailure?.(effect);
        break;
      case 'restoreAdSkipWindow':
        sink.onRestoreAdSkipWindow?.(effect);
        break;
      case 'cancelAdSkip':
        sink.onCancelAdSkip?.(effect);
        break;
      case 'saveProgress':
        sink.onSaveProgress?.(effect);
        break;
      case 'emitDebugEvent':
        sink.onEmitDebugEvent?.(effect);
        break;
      default:
        break;
    }
  }
}

export async function executeSaveProgressEffects(
  effects: readonly PlaybackSessionEffect[],
  onSaveProgress: (
    effect: Extract<PlaybackSessionEffect, { type: 'saveProgress' }>
  ) => Promise<void> | void
): Promise<void> {
  for (const effect of effects) {
    if (effect.type !== 'saveProgress') {
      continue;
    }
    await onSaveProgress(effect);
  }
}

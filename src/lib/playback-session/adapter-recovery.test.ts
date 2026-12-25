import type { PlaybackSessionEffect } from '@/lib/playback-session';
import {
  applySameSourceRecoverAction,
  executePlaybackSessionEffects,
  executeSaveProgressEffects,
} from '@/lib/playback-session/adapter-effects';

describe('Playback Session recovery adapter mapping', () => {
  it('maps sameSourceRecover actions without inventing escalation', () => {
    const calls: string[] = [];
    applySameSourceRecoverAction('escape-bad-point', 120, {
      nudgePlayback: () => calls.push('nudge'),
      restartLoad: () => calls.push('restart'),
      recoverMedia: () => calls.push('recover'),
      resumePlayback: () => calls.push('resume'),
      escapeBadPoint: (t) => calls.push(`escape:${t}`),
    });
    expect(calls).toEqual(['escape:120']);
  });

  it('routes Session effects to sink handlers only', () => {
    const seen: string[] = [];
    const effects: PlaybackSessionEffect[] = [
      {
        type: 'applyRecoveryResume',
        resumeTime: 42,
      },
      {
        type: 'sameSourceRecover',
        stage: 'R1',
        action: 'nudge-playback',
        targetTime: 10,
        reason: 'test',
      },
      {
        type: 'showAdSkipUndo',
        windowKey: 'rule-1:10.000-20.000',
        restoreTimeSeconds: 10,
        dismissAfterMs: 5000,
      },
      {
        type: 'showAutoSourceSwitchUndo',
        previousSourceKey: 'current-1',
        currentSourceKey: 'direct-5',
        dismissAfterMs: 12_000,
      },
      {
        type: 'showInPlayerFailure',
        reason: 'recovery-exhausted',
        actions: ['retry', 'switch-source', 'leave'],
      },
      {
        type: 'restoreAdSkipWindow',
        targetTime: 10,
        windowKey: 'rule-1:10.000-20.000',
      },
      {
        type: 'saveProgress',
        reason: 'episode-change',
        episodeIndex: 1,
      },
    ];

    executePlaybackSessionEffects(effects, {
      onSwitchSource: () => seen.push('switch'),
      onSameSourceRecover: (effect) => seen.push(effect.action),
      onApplyRecoveryResume: (effect) =>
        seen.push(`resume:${effect.resumeTime}`),
      onShowAdSkipUndo: (effect) => seen.push(`undo-toast:${effect.windowKey}`),
      onShowAutoSourceSwitchUndo: (effect) =>
        seen.push(`auto-switch-undo:${effect.previousSourceKey}`),
      onShowInPlayerFailure: (effect) => seen.push(`failure:${effect.reason}`),
      onRestoreAdSkipWindow: (effect) =>
        seen.push(`restore:${effect.targetTime}`),
      onSaveProgress: (effect) =>
        seen.push(`save:${effect.reason}:${effect.episodeIndex}`),
    });

    expect(seen).toEqual([
      'resume:42',
      'nudge-playback',
      'undo-toast:rule-1:10.000-20.000',
      'auto-switch-undo:current-1',
      'failure:recovery-exhausted',
      'restore:10',
      'save:episode-change:1',
    ]);
  });

  it('executes saveProgress effects sequentially via executeSaveProgressEffects', async () => {
    const saved: string[] = [];
    await executeSaveProgressEffects(
      [
        { type: 'applyRecoveryResume', resumeTime: 10 },
        {
          type: 'saveProgress',
          reason: 'episode-ended',
          episodeIndex: 2,
          completed: true,
        },
      ],
      async (effect) => {
        saved.push(
          `${effect.reason}:${effect.episodeIndex}:${effect.completed}`
        );
      }
    );
    expect(saved).toEqual(['episode-ended:2:true']);
  });
});

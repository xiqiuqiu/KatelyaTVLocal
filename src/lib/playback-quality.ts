import { z } from 'zod';

export const PLAYBACK_QUALITY_MAX_BODY_BYTES = 16 * 1024;
export const PLAYBACK_QUALITY_MAX_SEQ = 16;

const duration = z.number().finite().min(0).max(86_400_000);
const nullableDuration = duration.nullable();
const nullableKey = z.string().trim().min(1).max(512).nullable();

export const playbackQualityRecordSchema = z
  .object({
    sessionId: z.string().regex(/^[\w-]{1,80}$/),
    roundId: z.number().int().min(1).max(100),
    rootRoundId: z.number().int().min(1).max(100),
    rowKind: z.enum(['round', 'source']),
    testSession: z.boolean().optional(),
    attemptId: z.number().int().min(0).max(1000),
    seq: z.number().int().min(1).max(PLAYBACK_QUALITY_MAX_SEQ),
    status: z.enum(['pending', 'terminal']),
    outcome: z
      .enum([
        'frame-ready',
        'source-timeout',
        'network-error',
        'media-error',
        'cancelled',
        'budget-exhausted',
        'failed',
        'abandoned',
        'user-intervened',
      ])
      .nullable(),
    contentKey: nullableKey,
    episodeIndex: z.number().int().min(0).max(100_000),
    sourceKey: nullableKey,
    platform: z.enum(['apple-hlsjs', 'android-hlsjs', 'desktop-hlsjs']),
    runtime: z.literal('hlsjs'),
    entryKind: z.enum(['click', 'direct', 'episode']),
    roundReason: z.enum(['initial', 'continue', 'manual-source', 'episode']),
    sourceReason: z.enum(['initial', 'auto', 'manual']).nullable(),
    releaseId: z.string().trim().min(1).max(128),
    policyVersion: z.string().trim().min(1).max(80),
    elapsedMs: duration,
    activeWaitMs: duration,
    clickToFrameMs: nullableDuration,
    pageToFrameMs: nullableDuration,
    sourceToFrameMs: nullableDuration,
    frameEvidence: z.enum(['rvfc', 'playhead']).nullable(),
    hadHidden: z.boolean(),
    autoplayBlocked: z.boolean(),
    promptChoice: z.enum(['continue', 'manual', 'leave']).nullable(),
    nextRoundId: z.number().int().min(1).max(100).nullable(),
  })
  .strict()
  .superRefine((record, context) => {
    const invalid =
      record.rootRoundId > record.roundId ||
      (record.rowKind === 'round'
        ? record.attemptId !== 0
        : record.attemptId === 0 ||
          !record.sourceKey ||
          !record.sourceReason) ||
      (record.status === 'pending') !== (record.outcome === null) ||
      record.activeWaitMs > record.elapsedMs ||
      (record.outcome === 'frame-ready' &&
        (!record.frameEvidence || record.pageToFrameMs === null)) ||
      (record.outcome !== 'frame-ready' && record.frameEvidence !== null) ||
      (record.promptChoice !== null &&
        (record.rowKind !== 'round' ||
          record.outcome !== 'budget-exhausted')) ||
      (record.nextRoundId !== null &&
        (record.nextRoundId <= record.roundId || !record.promptChoice));
    if (invalid)
      context.addIssue({
        code: z.ZodIssueCode.custom,
        message: 'Inconsistent playback quality record',
      });
  });

export const playbackQoeAttributionSchema = z.enum([
  'single',
  'source_fault',
  'network_suspect',
]);

export type PlaybackQoeAttribution = z.infer<
  typeof playbackQoeAttributionSchema
>;

export const playbackQoeRecordSchema = z
  .object({
    rowKind: z.literal('qoe'),
    sessionId: z.string().regex(/^[\w-]{1,80}$/),
    testSession: z.boolean(),
    visit: z.number().int().min(1).max(1000),
    seq: z.number().int().min(1).max(10000),
    uninterrupted: z.boolean().nullable(),
    recovered: z.number().int().min(0).max(10000),
    failed: z.number().int().min(0).max(10000),
    sourceKey: nullableKey.optional(),
    attribution: playbackQoeAttributionSchema.nullable().optional(),
  })
  .strict()
  .refine(
    (record) =>
      record.uninterrupted !== null || record.recovered + record.failed > 0
  );

export type PlaybackQoeRecord = z.infer<typeof playbackQoeRecordSchema>;
const bannerVisitSchema = z
  .object({
    rowKind: z.literal('banner'),
    sessionId: z.string().uuid(),
    startedAt: z.number().int().positive().max(8640000000000000),
    testSession: z.boolean(),
    seq: z.union([z.literal(1), z.literal(2), z.literal(3)]),
  })
  .strict();
export type BannerVisit = z.infer<typeof bannerVisitSchema>;
export type PlaybackQualitySample =
  | PlaybackQualityRecord
  | PlaybackQoeRecord
  | BannerVisit;

export const playbackQualityPayloadSchema = z
  .object({
    schemaVersion: z.literal(1),
    records: z
      .array(
        z.union([
          playbackQualityRecordSchema,
          playbackQoeRecordSchema,
          bannerVisitSchema,
        ])
      )
      .min(1)
      .max(4),
  })
  .strict();

export type PlaybackQualityRecord = z.infer<typeof playbackQualityRecordSchema>;

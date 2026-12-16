import { selectDistinctHostBoost } from '@/lib/playback-failover/host-diversity';
import { shouldAcceptPlaybackAttemptSuccess } from '@/lib/playback-failover/late-success';
import {
  BACKUP_PROBE_IDLE_INTERVAL_MS,
  BACKUP_PROBE_STEADY_DELAY_MS,
  backupProbeIntervalMs,
  browserProbeSustainsPlayback,
  planBackupProbeWarmup,
  shouldAbortBackupProbe,
} from '@/lib/playback-failover/probe-warmup';
import {
  type SourceExperienceMap,
  isSourceExperienceCooling,
  noteSourceExperienceFailure,
  noteSourceExperienceHealthy,
  overlayCooledSourceStatus,
} from '@/lib/playback-failover/session-experience';
import {
  type PlaybackStarvationState,
  createPlaybackStarvationState,
  samplePlaybackStarvation,
} from '@/lib/playback-starvation';
import {
  createProgressiveSourceProbeFailureStatus,
  selectProgressiveSourceProbeCandidates,
  shouldStartProgressiveSourceProbe,
} from '@/lib/progressive-source-probe';
import {
  selectInitialSourceCandidate,
  selectRecoveryCandidate,
} from '@/lib/source-availability';
import { clearAttemptedLedgersOnEpisodeChange } from '@/lib/source-availability/attempted-ledgers';
import { formatSourceSpeedKbps } from '@/lib/source-preference-video-info';
import {
  type SourceSelectionScore,
  buildSourceSelectionScores,
} from '@/lib/source-selection';
import type { SearchResult, SourceStatus, SourceVideoInfo } from '@/lib/types';

const TICK_MS = 100;
const SEGMENT_SECONDS = 4;
const SEGMENT_BYTES = 1024 * 1024;
const PROBE_BYTES = 256 * 1024;
const SWITCH_TIMEOUT_MS = 10_000;
const MAX_UNVERIFIED = 2;
const RESTORE_PLAY_MS = 2_000;
const STABLE_WINDOW_MS = 30_000;

export interface Policy {
  id: string;
  /** Waiting clears the ten-second quiet clock and aborts the probe. */
  resetClockOnWait: boolean;
  urgentWarmup: boolean;
  positionProbe: boolean;
  realtimeGate: boolean;
  sessionExperience: boolean;
  closeHostDiversity: boolean;
  rejectLateSuccess: boolean;
}

export const POLICIES: Policy[] = [
  {
    id: 'baseline',
    resetClockOnWait: true,
    urgentWarmup: false,
    positionProbe: false,
    realtimeGate: false,
    sessionExperience: false,
    closeHostDiversity: false,
    rejectLateSuccess: false,
  },
  {
    id: 'clock',
    resetClockOnWait: false,
    urgentWarmup: false,
    positionProbe: false,
    realtimeGate: false,
    sessionExperience: false,
    closeHostDiversity: false,
    rejectLateSuccess: false,
  },
  {
    id: 'urgent',
    resetClockOnWait: false,
    urgentWarmup: true,
    positionProbe: false,
    realtimeGate: false,
    sessionExperience: false,
    closeHostDiversity: false,
    rejectLateSuccess: false,
  },
  {
    id: 'resume-probe',
    resetClockOnWait: true,
    urgentWarmup: false,
    positionProbe: true,
    realtimeGate: true,
    sessionExperience: false,
    closeHostDiversity: false,
    rejectLateSuccess: false,
  },
  {
    id: 'late-only',
    resetClockOnWait: true,
    urgentWarmup: false,
    positionProbe: false,
    realtimeGate: false,
    sessionExperience: false,
    closeHostDiversity: false,
    rejectLateSuccess: true,
  },
  {
    id: 'position',
    resetClockOnWait: false,
    urgentWarmup: true,
    positionProbe: true,
    realtimeGate: true,
    sessionExperience: false,
    closeHostDiversity: false,
    rejectLateSuccess: false,
  },
  {
    id: 'experience',
    resetClockOnWait: true,
    urgentWarmup: false,
    positionProbe: false,
    realtimeGate: false,
    sessionExperience: true,
    closeHostDiversity: false,
    rejectLateSuccess: false,
  },
  {
    id: 'diversity',
    resetClockOnWait: true,
    urgentWarmup: false,
    positionProbe: false,
    realtimeGate: false,
    sessionExperience: false,
    closeHostDiversity: true,
    rejectLateSuccess: false,
  },
  {
    id: 'position+experience',
    resetClockOnWait: false,
    urgentWarmup: true,
    positionProbe: true,
    realtimeGate: true,
    sessionExperience: true,
    closeHostDiversity: false,
    rejectLateSuccess: true,
  },
  {
    id: 'experience+diversity',
    resetClockOnWait: true,
    urgentWarmup: false,
    positionProbe: false,
    realtimeGate: false,
    sessionExperience: true,
    closeHostDiversity: true,
    rejectLateSuccess: false,
  },
  {
    id: 'all',
    resetClockOnWait: false,
    urgentWarmup: true,
    positionProbe: true,
    realtimeGate: true,
    sessionExperience: true,
    closeHostDiversity: true,
    rejectLateSuccess: true,
  },
];

export interface SegmentPlan {
  delayMs: number;
  fail?: boolean;
}

export interface LineSpec {
  key: string;
  host: string;
  rankScore: number;
  bitrateBps: number;
  /** First segment can disagree with the rest. Index 0 is the playlist head. */
  segment: (index: number) => SegmentPlan;
}

export interface Scenario {
  id: string;
  durationMs: number;
  maxBufferSeconds: number;
  lines: LineSpec[];
  episodeChangesMs?: number[];
  /** Re-open the title from scores, the way the next play starts after feedback. */
  restartFromScores?: boolean;
  userActions?: boolean;
}

interface Job {
  kind: 'media' | 'probe' | 'switch' | 'ghost';
  lineKey: string;
  segmentIndex: number;
  remainingMs: number;
  elapsedMs: number;
  bytes: number;
  fail: boolean;
  /** Speed label applied if a late ghost is accepted. */
  inflatedSpeed: boolean;
}

export interface RecoverySample {
  ms: number;
  restored: boolean;
  stable30: boolean | null;
}

export interface RunMetrics {
  policy: string;
  scenario: string;
  seed: number;
  firstFrameMs: number | null;
  unwatchableMs: number;
  unwatchableAfterFirstFrameMs: number;
  rebufferCount: number;
  switchCount: number;
  falseSwitchCount: number;
  consecutiveFailureMax: number;
  probeBytes: number;
  probeCount: number;
  recovery: RecoverySample[];
}

export interface AggregateMetrics {
  policy: string;
  scenario: string;
  runs: number;
  firstFrameP50: number | null;
  unwatchableP50: number;
  unwatchableP95: number;
  recoveryP50: number | null;
  recoveryP95: number | null;
  stable30Rate: number | null;
  rebufferP50: number;
  consecutiveFailureMaxP95: number;
  probeBytesP50: number;
  falseSwitches: number;
}

function mulberry32(seed: number): () => number {
  let state = seed >>> 0;
  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = Math.imul(state ^ (state >>> 15), 1 | state);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function percentile(values: number[], p: number): number | null {
  if (values.length === 0) return null;
  const sorted = [...values].sort((a, b) => a - b);
  const index = Math.min(
    sorted.length - 1,
    Math.max(0, Math.ceil((p / 100) * sorted.length) - 1)
  );
  return sorted[index];
}

function lineToSource(line: LineSpec): SearchResult {
  return {
    id: line.key,
    source: line.key,
    title: line.key,
    year: '2026',
    poster: '',
    episodes: [`https://${line.host}/ep.m3u8`],
    source_name: line.key,
  };
}

function sourceKey(line: LineSpec): string {
  return `${line.key}-${line.key}`;
}

function segmentIndexFor(playhead: number): number {
  return Math.max(0, Math.floor(playhead / SEGMENT_SECONDS));
}

function startJob(
  kind: Job['kind'],
  line: LineSpec,
  segmentIndex: number,
  bytes: number,
  rng: () => number,
  inflatedSpeed: boolean
): Job {
  const plan = line.segment(segmentIndex);
  const jitter = 0.9 + rng() * 0.2;
  const fraction = plan.fail ? 1 : bytes / SEGMENT_BYTES;
  return {
    kind,
    lineKey: line.key,
    segmentIndex,
    remainingMs: Math.max(TICK_MS, plan.delayMs * fraction * jitter),
    elapsedMs: 0,
    bytes: plan.fail ? 0 : bytes,
    fail: Boolean(plan.fail),
    inflatedSpeed,
  };
}

function measuredFromJob(
  line: LineSpec,
  elapsedMs: number,
  bytes: number
): SourceVideoInfo {
  const speedKbps = (bytes * 8) / Math.max(1, elapsedMs);
  return {
    quality: '720p',
    loadSpeed: formatSourceSpeedKbps(speedKbps) || '速度未测得',
    pingTime: Math.min(elapsedMs, 400),
    speedSource: 'browser',
    playbackBitrateBps: line.bitrateBps,
    speedUpdatedAt: elapsedMs,
  };
}

function directStatus(line: LineSpec, measured: SourceVideoInfo): SourceStatus {
  return {
    kind: 'direct',
    reason: '测速或播放通过',
    playbackMode: 'direct',
    domain: line.host,
    measured,
    rankScore: line.rankScore,
    fromMemory: true,
    localConfidence: 'medium',
  };
}

interface World {
  now: number;
  playhead: number;
  buffer: number;
  lineKey: string;
  mode: 'playing' | 'rebuffer' | 'switching' | 'paused' | 'hidden';
  media: Job | null;
  probe: Job | null;
  ghost: Job | null;
  nextProbeAt: number;
  stableStartedAt: number;
  recentRebuffers: number[];
  starvation: PlaybackStarvationState;
  experiences: SourceExperienceMap;
  attempted: Set<string>;
  probeAttempted: Set<string>;
  statuses: Map<string, SourceStatus>;
  measured: Map<string, SourceVideoInfo>;
  unverified: number;
  consecutive: number;
  maxConsecutive: number;
  sawFrame: boolean;
  firstFrameMs: number | null;
  unwatchableMs: number;
  unwatchableAfterMs: number;
  rebufferCount: number;
  switchCount: number;
  falseSwitchCount: number;
  probeBytes: number;
  probeCount: number;
  recovery: RecoverySample[];
  pending: {
    decisionAt: number;
    stableMs: number;
    watchUntil: number;
    rebufferInWindow: boolean;
  } | null;
  rejectedAttempts: Set<number>;
  attemptSerial: number;
  activeAttempt: number;
  episodeChanges: number[];
  manualSwitchAt: number | null;
  pauseUntil: number;
  hiddenUntil: number;
  seekAt: number | null;
}

function rebuildScores(
  scenario: Scenario,
  world: World,
  policy: Policy
): Map<string, SourceSelectionScore> {
  const sources = scenario.lines.map(lineToSource);
  const statuses = new Map<string, SourceStatus>();
  scenario.lines.forEach((line) => {
    const key = sourceKey(line);
    let status = world.statuses.get(key);
    if (
      policy.sessionExperience &&
      isSourceExperienceCooling(world.experiences, key, world.now)
    ) {
      status = overlayCooledSourceStatus(status, true);
    }
    if (status) statuses.set(key, status);
  });
  const built = buildSourceSelectionScores({
    sources,
    statuses,
    measured: world.measured,
    currentEpisodeIndex: 0,
    getSourceKey: (source) => `${source.source}-${source.id}`,
  });
  if (policy.closeHostDiversity) {
    nudgeCloseHosts(scenario, world, built);
  }
  return built;
}

function nudgeCloseHosts(
  scenario: Scenario,
  world: World,
  scores: Map<string, SourceSelectionScore>
): void {
  const boost = selectDistinctHostBoost(
    scenario.lines
      .filter(
        (line) =>
          line.key !== world.lineKey && !world.attempted.has(sourceKey(line))
      )
      .map((line) => ({
        key: sourceKey(line),
        host: line.host,
        score: scores.get(sourceKey(line))?.score ?? 0,
      }))
  );
  if (!boost) return;
  const current = scores.get(boost.key);
  if (!current) return;
  scores.set(boost.key, { ...current, score: boost.score });
}

function pickRecovery(
  scenario: Scenario,
  world: World,
  policy: Policy,
  hardFailure: boolean
) {
  const sources = scenario.lines.map(lineToSource);
  const scores = rebuildScores(scenario, world, policy);
  const statuses = new Map<string, SourceStatus>();
  scenario.lines.forEach((line) => {
    const key = sourceKey(line);
    let status = world.statuses.get(key);
    if (
      policy.sessionExperience &&
      isSourceExperienceCooling(world.experiences, key, world.now)
    ) {
      status = overlayCooledSourceStatus(status, true);
    }
    if (status) statuses.set(key, status);
  });
  return selectRecoveryCandidate({
    sources,
    currentSourceKey: sourceKey(
      scenario.lines.find((line) => line.key === world.lineKey) as LineSpec
    ),
    currentEpisodeIndex: 0,
    statuses,
    measured: world.measured,
    sourceSelectionScores: scores,
    attemptedSourceKeys: world.attempted,
    allowUnverifiedFallback: hardFailure && world.unverified < MAX_UNVERIFIED,
  });
}

function findLine(scenario: Scenario, key: string): LineSpec {
  const line = scenario.lines.find((item) => item.key === key);
  if (!line) throw new Error(`missing line ${key}`);
  return line;
}

function beginSwitch(
  scenario: Scenario,
  world: World,
  policy: Policy,
  rng: () => number,
  hardFailure: boolean,
  userScenario: boolean
): void {
  if (policy.sessionExperience) {
    noteSourceExperienceFailure(
      world.experiences,
      sourceKey(findLine(scenario, world.lineKey)),
      world.now
    );
  }
  const selected = pickRecovery(scenario, world, policy, hardFailure);
  world.pending = world.pending ?? {
    decisionAt: world.now,
    stableMs: 0,
    watchUntil: 0,
    rebufferInWindow: false,
  };
  if (!world.pending.decisionAt) world.pending.decisionAt = world.now;
  if (!selected) {
    world.consecutive += 1;
    world.maxConsecutive = Math.max(world.maxConsecutive, world.consecutive);
    world.mode = 'rebuffer';
    return;
  }
  const next = scenario.lines.find(
    (line) => sourceKey(line) === selected.sourceKey
  );
  if (!next) return;
  if (userScenario) world.falseSwitchCount += 1;
  world.switchCount += 1;
  world.attempted.add(sourceKey(findLine(scenario, world.lineKey)));
  world.attempted.add(selected.sourceKey);
  if (!selected.autoRecovery.eligible) world.unverified += 1;
  world.probe = null;
  world.mode = 'switching';
  world.activeAttempt += 1;
  const head = next.segment(0);
  world.media = startJob(
    'switch',
    next,
    policy.positionProbe
      ? segmentIndexFor(world.playhead)
      : segmentIndexFor(world.playhead),
    SEGMENT_BYTES,
    rng,
    false
  );
  world.media.inflatedSpeed = !head.fail && head.delayMs <= 400;
  world.lineKey = next.key;
}

function completeSwitch(world: World, line: LineSpec, job: Job): void {
  if (job.fail) return;
  const info = measuredFromJob(line, job.elapsedMs, job.bytes || SEGMENT_BYTES);
  world.statuses.set(sourceKey(line), directStatus(line, info));
  world.measured.set(sourceKey(line), info);
  world.buffer = SEGMENT_SECONDS;
  world.mode = 'playing';
  world.consecutive = 0;
  world.stableStartedAt = world.now;
  if (!world.sawFrame) {
    world.sawFrame = true;
    world.firstFrameMs = world.now;
  }
}

function acceptProbe(
  policy: Policy,
  line: LineSpec,
  job: Job,
  world: World
): void {
  const info = measuredFromJob(line, job.elapsedMs, Math.max(job.bytes, 1));
  const sustains = !policy.realtimeGate || browserProbeSustainsPlayback(info);
  if (job.fail || !sustains) {
    const failed = createProgressiveSourceProbeFailureStatus({
      domain: line.host,
      reason: job.fail ? 'probe failed' : 'throughput below bitrate',
    });
    failed.rankScore = line.rankScore;
    world.statuses.set(sourceKey(line), failed);
    return;
  }
  world.statuses.set(sourceKey(line), directStatus(line, info));
  world.measured.set(sourceKey(line), info);
}

function acceptLateGhost(policy: Policy, line: LineSpec, world: World): void {
  const accepted = shouldAcceptPlaybackAttemptSuccess({
    attemptId: world.activeAttempt,
    rejectedAttemptIds: policy.rejectLateSuccess
      ? world.rejectedAttempts
      : new Set<number>(),
  });
  if (!accepted) return;
  const head = line.segment(0);
  const elapsed = head.fail ? 800 : Math.max(50, head.delayMs);
  const info = measuredFromJob(line, elapsed, PROBE_BYTES);
  world.statuses.set(sourceKey(line), directStatus(line, info));
  world.measured.set(sourceKey(line), info);
}

export function runScenario(
  scenario: Scenario,
  policy: Policy,
  seed: number
): RunMetrics {
  const rng = mulberry32(seed);
  const startLine = [...scenario.lines].sort(
    (a, b) => b.rankScore - a.rankScore
  )[0];
  const world: World = {
    now: 0,
    playhead: 0,
    buffer: 0,
    lineKey: startLine.key,
    mode: 'rebuffer',
    media: startJob('media', startLine, 0, SEGMENT_BYTES, rng, false),
    probe: null,
    ghost: null,
    nextProbeAt: 0,
    stableStartedAt: 0,
    recentRebuffers: [],
    starvation: createPlaybackStarvationState(),
    experiences: new Map(),
    attempted: new Set(),
    probeAttempted: new Set(),
    statuses: new Map(
      scenario.lines.map((line) => [
        sourceKey(line),
        {
          kind: 'idle' as const,
          rankScore: line.rankScore,
          domain: line.host,
          reason: '历史排名',
        },
      ])
    ),
    measured: new Map(),
    unverified: 0,
    consecutive: 0,
    maxConsecutive: 0,
    sawFrame: false,
    firstFrameMs: null,
    unwatchableMs: 0,
    unwatchableAfterMs: 0,
    rebufferCount: 0,
    switchCount: 0,
    falseSwitchCount: 0,
    probeBytes: 0,
    probeCount: 0,
    recovery: [],
    pending: null,
    rejectedAttempts: new Set(),
    attemptSerial: 1,
    activeAttempt: 1,
    episodeChanges: [...(scenario.episodeChangesMs ?? [])],
    manualSwitchAt: scenario.userActions ? 20_000 : null,
    pauseUntil: 0,
    hiddenUntil: 0,
    seekAt: scenario.userActions ? 12_000 : null,
  };

  const userScenario = Boolean(scenario.userActions);

  while (world.now < scenario.durationMs) {
    world.now += TICK_MS;

    if (userScenario && world.now === 5_000) world.pauseUntil = 8_000;
    if (world.now < world.pauseUntil) world.mode = 'paused';
    else if (world.mode === 'paused')
      world.mode = world.buffer > 0 ? 'playing' : 'rebuffer';
    if (userScenario && world.now === 28_000) world.hiddenUntil = 32_000;
    if (world.now < world.hiddenUntil) {
      world.mode = 'hidden';
      world.probe = null;
    } else if (world.mode === 'hidden') {
      world.mode = world.buffer > 0 ? 'playing' : 'rebuffer';
    }

    if (world.seekAt != null && world.now === world.seekAt) {
      world.playhead += 20;
      world.buffer = 0;
      world.media = startJob(
        'media',
        findLine(scenario, world.lineKey),
        segmentIndexFor(world.playhead),
        SEGMENT_BYTES,
        rng,
        false
      );
      world.mode = 'rebuffer';
      world.starvation = createPlaybackStarvationState();
      world.seekAt = null;
    }

    if (world.manualSwitchAt != null && world.now === world.manualSwitchAt) {
      const manual = scenario.lines[1] ?? startLine;
      world.lineKey = manual.key;
      world.buffer = 0;
      world.media = startJob('media', manual, 0, SEGMENT_BYTES, rng, false);
      world.mode = 'rebuffer';
      world.probe = null;
      world.manualSwitchAt = null;
      world.starvation = createPlaybackStarvationState();
    }

    if (
      world.episodeChanges[0] != null &&
      world.now >= world.episodeChanges[0]
    ) {
      world.episodeChanges.shift();
      const ledgers = clearAttemptedLedgersOnEpisodeChange({
        autoRecoveryAttempted: world.attempted,
        probeSchedulingAttempted: world.probeAttempted,
      });
      world.attempted = ledgers.autoRecoveryAttempted;
      world.probeAttempted = ledgers.probeSchedulingAttempted;
      world.unverified = 0;
      world.playhead = 0;
      world.buffer = 0;
      if (scenario.restartFromScores) {
        const sources = scenario.lines.map(lineToSource);
        const scores = rebuildScores(scenario, world, policy);
        const statuses = new Map<string, SourceStatus>();
        scenario.lines.forEach((line) => {
          const key = sourceKey(line);
          let status = world.statuses.get(key);
          if (
            policy.sessionExperience &&
            isSourceExperienceCooling(world.experiences, key, world.now)
          ) {
            status = overlayCooledSourceStatus(status, true);
          }
          if (status) statuses.set(key, status);
        });
        const picked = selectInitialSourceCandidate({
          sources,
          currentSourceKey: null,
          currentEpisodeIndex: 0,
          statuses,
          measured: world.measured,
          sourceSelectionScores: scores,
        });
        const pickedKey = picked?.source.source;
        if (pickedKey) world.lineKey = pickedKey;
      }
      world.media = startJob(
        'media',
        findLine(scenario, world.lineKey),
        0,
        SEGMENT_BYTES,
        rng,
        false
      );
      world.mode = 'rebuffer';
      world.probe = null;
      world.stableStartedAt = 0;
      world.starvation = createPlaybackStarvationState();
    }

    const jobs = [world.media, world.probe, world.ghost].filter(
      (job): job is Job => job != null
    );
    const contention = Math.max(1, jobs.length);
    jobs.forEach((job) => {
      job.remainingMs -= TICK_MS / contention;
      job.elapsedMs += TICK_MS / contention;
    });

    const finished = (job: Job | null) => job != null && job.remainingMs <= 0;

    if (finished(world.media)) {
      const job = world.media as Job;
      const line = findLine(scenario, job.lineKey);
      world.media = null;
      if (job.kind === 'switch') {
        if (job.fail || job.elapsedMs > SWITCH_TIMEOUT_MS) {
          world.rejectedAttempts.add(world.activeAttempt);
          world.consecutive += 1;
          world.maxConsecutive = Math.max(
            world.maxConsecutive,
            world.consecutive
          );
          if (!job.fail) {
            world.ghost = { ...job, kind: 'ghost' };
          }
          world.mode = 'rebuffer';
          beginSwitch(scenario, world, policy, rng, true, userScenario);
        } else {
          completeSwitch(world, line, job);
        }
      } else if (job.fail) {
        world.mode = 'rebuffer';
        world.buffer = 0;
        beginSwitch(scenario, world, policy, rng, true, userScenario);
      } else {
        world.buffer = Math.min(
          scenario.maxBufferSeconds,
          world.buffer + SEGMENT_SECONDS
        );
        if (world.mode !== 'paused' && world.mode !== 'hidden') {
          world.mode = 'playing';
        }
        if (!world.sawFrame) {
          world.sawFrame = true;
          world.firstFrameMs = world.now;
        }
        if (world.stableStartedAt <= 0) world.stableStartedAt = world.now;
      }
    }

    if (finished(world.probe)) {
      const job = world.probe as Job;
      world.probe = null;
      world.probeBytes += PROBE_BYTES;
      world.probeCount += 1;
      if (job.elapsedMs <= 8_000) {
        acceptProbe(policy, findLine(scenario, job.lineKey), job, world);
      } else {
        world.probeAttempted.delete(sourceKey(findLine(scenario, job.lineKey)));
      }
      world.nextProbeAt =
        world.now +
        (policy.urgentWarmup
          ? backupProbeIntervalMs(world.recentRebuffers.length)
          : BACKUP_PROBE_IDLE_INTERVAL_MS);
    }

    if (finished(world.ghost)) {
      const job = world.ghost as Job;
      world.ghost = null;
      acceptLateGhost(policy, findLine(scenario, job.lineKey), world);
    }

    const held = world.mode === 'paused' || world.mode === 'hidden';
    if (!held && world.mode === 'playing' && world.buffer > 0) {
      const step = TICK_MS / 1000;
      const consumed = Math.min(world.buffer, step);
      world.buffer -= consumed;
      world.playhead += consumed;
      if (world.buffer <= 0.05) {
        world.buffer = 0;
        world.mode = 'rebuffer';
        world.rebufferCount += 1;
        world.recentRebuffers.push(world.now);
        if (policy.resetClockOnWait) {
          world.stableStartedAt = 0;
          world.probe = null;
        } else if (
          world.probe &&
          shouldAbortBackupProbe({
            forwardBufferSeconds: 0,
            playbackRate: 1,
            isPaused: false,
            isSeeking: false,
            isEnded: false,
            hidden: false,
            isVideoLoading: false,
          })
        ) {
          world.probeBytes += Math.floor(PROBE_BYTES / 2);
          world.probe = null;
        }
      }
    }

    world.recentRebuffers = world.recentRebuffers.filter(
      (time) => world.now - time <= 20_000
    );

    if (!held && world.mode !== 'switching') {
      const sample = samplePlaybackStarvation(world.starvation, {
        nowMs: world.now,
        currentTime: world.playhead,
        forwardBufferSeconds: world.buffer,
        playbackRate: 1,
        paused: false,
        seeking: false,
        ended: false,
      });
      world.starvation = sample.state;
      if (sample.starved) {
        world.starvation = createPlaybackStarvationState();
        world.mode = 'rebuffer';
        beginSwitch(scenario, world, policy, rng, true, userScenario);
      }
    }

    if (
      !held &&
      world.mode !== 'switching' &&
      world.media == null &&
      world.buffer < scenario.maxBufferSeconds
    ) {
      world.media = startJob(
        'media',
        findLine(scenario, world.lineKey),
        segmentIndexFor(world.playhead + world.buffer),
        SEGMENT_BYTES,
        rng,
        false
      );
    }

    const wantsProbe =
      !held &&
      world.mode !== 'switching' &&
      world.probe == null &&
      world.now >= world.nextProbeAt;
    if (wantsProbe) {
      const recent = world.recentRebuffers.length;
      const steadyReady = shouldStartProgressiveSourceProbe({
        now: world.now,
        stablePlaybackStartedAt: world.stableStartedAt,
        stablePlaybackDelayMs: BACKUP_PROBE_STEADY_DELAY_MS,
        isPaused: false,
        isEnded: false,
        isSeeking: false,
        isVideoLoading: false,
        isRecoveryActive: world.mode === 'rebuffer',
        inFlight: false,
        foregroundReady: world.buffer >= 5,
      });
      const urgent = policy.urgentWarmup
        ? planBackupProbeWarmup({
            now: world.now,
            stablePlaybackStartedAt: world.stableStartedAt,
            isPaused: false,
            isEnded: false,
            isSeeking: false,
            isVideoLoading: false,
            inFlight: false,
            hidden: false,
            forwardBufferSeconds: world.buffer,
            playbackRate: 1,
            recentRebufferCount: recent,
          }).start
        : false;
      if (
        urgent ||
        (!policy.urgentWarmup && steadyReady && world.mode !== 'rebuffer')
      ) {
        const scores = rebuildScores(scenario, world, policy);
        const candidate = selectProgressiveSourceProbeCandidates({
          sources: scenario.lines.map(lineToSource),
          currentSourceKey: sourceKey(findLine(scenario, world.lineKey)),
          attemptedSourceKeys: world.probeAttempted,
          statuses: world.statuses,
          scores,
          currentEpisodeIndex: 0,
          limit: 1,
          getSourceKey: (source) => `${source.source}-${source.id}`,
        })[0];
        if (candidate) {
          const line = findLine(scenario, candidate.source);
          const key = sourceKey(line);
          world.probeAttempted.add(key);
          const index = policy.positionProbe
            ? segmentIndexFor(world.playhead)
            : 0;
          world.probe = startJob('probe', line, index, PROBE_BYTES, rng, false);
        }
      }
    }

    if (
      policy.sessionExperience &&
      world.mode === 'playing' &&
      world.buffer > 1
    ) {
      noteSourceExperienceHealthy(
        world.experiences,
        sourceKey(findLine(scenario, world.lineKey)),
        TICK_MS
      );
    }

    const watching =
      world.mode === 'rebuffer' ||
      world.mode === 'switching' ||
      (world.mode === 'playing' && world.buffer <= 0);
    if (!held && (world.mode === 'rebuffer' || world.mode === 'switching')) {
      world.unwatchableMs += TICK_MS;
      if (world.sawFrame) world.unwatchableAfterMs += TICK_MS;
    }

    if (world.pending) {
      if (world.mode === 'playing' && world.buffer > 0.4) {
        world.pending.stableMs += TICK_MS;
      } else if (world.mode === 'rebuffer' || world.mode === 'switching') {
        world.pending.stableMs = 0;
        if (world.pending.watchUntil > world.now) {
          world.pending.rebufferInWindow = true;
        }
      }
      if (
        world.pending.stableMs >= RESTORE_PLAY_MS &&
        world.pending.watchUntil === 0
      ) {
        world.pending.watchUntil = world.now + STABLE_WINDOW_MS;
        world.recovery.push({
          ms: world.now - world.pending.decisionAt,
          restored: true,
          stable30: null,
        });
      }
      if (
        world.pending.watchUntil > 0 &&
        world.now >= world.pending.watchUntil &&
        world.recovery.length > 0
      ) {
        const last = world.recovery[world.recovery.length - 1];
        if (last.stable30 == null) {
          last.stable30 = !world.pending.rebufferInWindow;
        }
        world.pending = null;
      }
    }

    void watching;
  }

  if (world.pending && world.recovery.length === 0) {
    world.recovery.push({
      ms: scenario.durationMs - world.pending.decisionAt,
      restored: false,
      stable30: false,
    });
  }

  return {
    policy: policy.id,
    scenario: scenario.id,
    seed,
    firstFrameMs: world.firstFrameMs,
    unwatchableMs: world.unwatchableMs,
    unwatchableAfterFirstFrameMs: world.unwatchableAfterMs,
    rebufferCount: world.rebufferCount,
    switchCount: world.switchCount,
    falseSwitchCount: world.falseSwitchCount,
    consecutiveFailureMax: world.maxConsecutive,
    probeBytes: world.probeBytes,
    probeCount: world.probeCount,
    recovery: world.recovery,
  };
}

function fast(delayMs = 400): SegmentPlan {
  return { delayMs };
}

function fail(delayMs = 2_500): SegmentPlan {
  return { delayMs, fail: true };
}

export function buildScenarios(): Scenario[] {
  const good = (rank: number, host: string, key: string): LineSpec => ({
    key,
    host,
    rankScore: rank,
    bitrateBps: 5_000_000,
    segment: () => fast(450),
  });
  return [
    {
      id: 'stable',
      durationMs: 40_000,
      maxBufferSeconds: 15,
      lines: [
        good(100, 'a.cdn', 'current'),
        good(80, 'b.cdn', 'backup'),
        good(60, 'c.cdn', 'third'),
      ],
    },
    {
      id: 'periodic',
      durationMs: 50_000,
      maxBufferSeconds: 3.5,
      lines: [
        {
          key: 'current',
          host: 'a.cdn',
          rankScore: 100,
          bitrateBps: 5_000_000,
          segment: (index) =>
            index % 2 === 1 ? { delayMs: 7_200 } : { delayMs: 700 },
        },
        {
          key: 'decoy',
          host: 'b.cdn',
          rankScore: 80,
          bitrateBps: 5_000_000,
          segment: (index) => (index === 0 ? fast(180) : { delayMs: 9_000 }),
        },
        good(50, 'c.cdn', 'good'),
      ],
    },
    {
      id: 'fast-head',
      durationMs: 45_000,
      maxBufferSeconds: 8,
      lines: [
        {
          key: 'current',
          host: 'a.cdn',
          rankScore: 100,
          bitrateBps: 5_000_000,
          segment: (index) => (index < 2 ? fast(400) : fail(1_500)),
        },
        {
          key: 'decoy',
          host: 'b.cdn',
          rankScore: 90,
          bitrateBps: 5_000_000,
          segment: (index) => (index === 0 ? fast(180) : { delayMs: 9_000 }),
        },
        good(55, 'c.cdn', 'good'),
      ],
    },
    {
      id: 'sudden',
      durationMs: 40_000,
      maxBufferSeconds: 12,
      lines: [
        {
          key: 'current',
          host: 'a.cdn',
          rankScore: 100,
          bitrateBps: 5_000_000,
          segment: (index) => (index === 0 ? fast(350) : fail(1_200)),
        },
        {
          key: 'bad',
          host: 'b.cdn',
          rankScore: 85,
          bitrateBps: 5_000_000,
          segment: () => fail(2_000),
        },
        good(40, 'c.cdn', 'good'),
      ],
    },
    {
      id: 'shared-cdn',
      durationMs: 40_000,
      maxBufferSeconds: 12,
      lines: [
        {
          key: 'current',
          host: 'a.cdn',
          rankScore: 100,
          bitrateBps: 5_000_000,
          segment: (index) => (index === 0 ? fast(300) : fail(1_200)),
        },
        {
          key: 'b1',
          host: 'b.cdn',
          rankScore: 90,
          bitrateBps: 5_000_000,
          segment: () => fail(2_200),
        },
        {
          key: 'b2',
          host: 'b.cdn',
          rankScore: 86,
          bitrateBps: 5_000_000,
          segment: () => fail(2_200),
        },
        good(78, 'c.cdn', 'good'),
      ],
    },
    {
      id: 'unique-good',
      durationMs: 40_000,
      maxBufferSeconds: 12,
      lines: [
        {
          key: 'current',
          host: 'a.cdn',
          rankScore: 100,
          bitrateBps: 5_000_000,
          segment: (index) => (index === 0 ? fast(300) : fail(1_200)),
        },
        good(90, 'b.cdn', 'good'),
        {
          key: 'worse',
          host: 'c.cdn',
          rankScore: 80,
          bitrateBps: 5_000_000,
          segment: () => fail(2_200),
        },
      ],
    },
    {
      id: 'revisit',
      durationMs: 80_000,
      maxBufferSeconds: 12,
      restartFromScores: true,
      episodeChangesMs: [25_000, 70_000],
      lines: [
        {
          key: 'current',
          host: 'a.cdn',
          rankScore: 100,
          bitrateBps: 5_000_000,
          segment: (index) => (index === 0 ? fast(300) : fail(1_200)),
        },
        {
          key: 'decoy',
          host: 'b.cdn',
          rankScore: 88,
          bitrateBps: 5_000_000,
          segment: (index) => (index === 0 ? fast(160) : { delayMs: 12_000 }),
        },
        good(40, 'c.cdn', 'good'),
      ],
    },
    {
      id: 'wide-gap',
      durationMs: 40_000,
      maxBufferSeconds: 12,
      lines: [
        {
          key: 'current',
          host: 'a.cdn',
          rankScore: 100,
          bitrateBps: 5_000_000,
          segment: (index) => (index === 0 ? fast(300) : fail(1_200)),
        },
        {
          key: 'b1',
          host: 'b.cdn',
          rankScore: 90,
          bitrateBps: 5_000_000,
          segment: () => fast(400),
        },
        {
          key: 'b2',
          host: 'b.cdn',
          rankScore: 86,
          bitrateBps: 5_000_000,
          segment: () => fast(500),
        },
        {
          key: 'far',
          host: 'c.cdn',
          rankScore: 20,
          bitrateBps: 5_000_000,
          segment: () => fail(2_200),
        },
      ],
    },
    {
      id: 'consecutive',
      durationMs: 55_000,
      maxBufferSeconds: 3.5,
      lines: [
        {
          key: 'current',
          host: 'a.cdn',
          rankScore: 100,
          bitrateBps: 5_000_000,
          segment: (index) =>
            index >= 6
              ? fail(1_200)
              : index % 2 === 1
              ? { delayMs: 7_200 }
              : { delayMs: 700 },
        },
        {
          key: 'bad1',
          host: 'b.cdn',
          rankScore: 90,
          bitrateBps: 5_000_000,
          segment: () => fail(2_400),
        },
        {
          key: 'bad2',
          host: 'c.cdn',
          rankScore: 75,
          bitrateBps: 5_000_000,
          segment: () => fail(2_400),
        },
        {
          key: 'bad3',
          host: 'd.cdn',
          rankScore: 65,
          bitrateBps: 5_000_000,
          segment: () => fail(2_400),
        },
        good(30, 'e.cdn', 'good'),
      ],
    },
    {
      id: 'user-actions',
      durationMs: 50_000,
      maxBufferSeconds: 15,
      userActions: true,
      episodeChangesMs: [40_000],
      lines: [
        good(100, 'a.cdn', 'current'),
        good(70, 'b.cdn', 'backup'),
        good(40, 'c.cdn', 'third'),
      ],
    },
  ];
}

export function aggregateRuns(runs: RunMetrics[]): AggregateMetrics[] {
  const groups = new Map<string, RunMetrics[]>();
  runs.forEach((run) => {
    const key = `${run.policy}::${run.scenario}`;
    const list = groups.get(key) ?? [];
    list.push(run);
    groups.set(key, list);
  });
  return Array.from(groups.entries()).map(([key, list]) => {
    const [policy, scenario] = key.split('::');
    const recovery = list.flatMap((run) =>
      run.recovery
        .filter((sample) => sample.restored)
        .map((sample) => sample.ms)
    );
    const stable = list.flatMap((run) =>
      run.recovery
        .map((sample) => sample.stable30)
        .filter((value): value is boolean => value != null)
    );
    return {
      policy,
      scenario,
      runs: list.length,
      firstFrameP50: percentile(
        list
          .map((run) => run.firstFrameMs)
          .filter((value): value is number => value != null),
        50
      ),
      unwatchableP50: percentile(
        list.map((run) => run.unwatchableAfterFirstFrameMs),
        50
      ) as number,
      unwatchableP95: percentile(
        list.map((run) => run.unwatchableAfterFirstFrameMs),
        95
      ) as number,
      recoveryP50: percentile(recovery, 50),
      recoveryP95: percentile(recovery, 95),
      stable30Rate:
        stable.length === 0
          ? null
          : stable.filter(Boolean).length / stable.length,
      rebufferP50: percentile(
        list.map((run) => run.rebufferCount),
        50
      ) as number,
      consecutiveFailureMaxP95: percentile(
        list.map((run) => run.consecutiveFailureMax),
        95
      ) as number,
      probeBytesP50: percentile(
        list.map((run) => run.probeBytes),
        50
      ) as number,
      falseSwitches: list.reduce((sum, run) => sum + run.falseSwitchCount, 0),
    };
  });
}

export function runFailoverMatrix(seeds = 8): {
  runs: RunMetrics[];
  aggregate: AggregateMetrics[];
} {
  const scenarios = buildScenarios();
  const runs: RunMetrics[] = [];
  for (const policy of POLICIES) {
    for (const scenario of scenarios) {
      for (let seed = 1; seed <= seeds; seed += 1) {
        runs.push(runScenario(scenario, policy, seed));
      }
    }
  }
  return { runs, aggregate: aggregateRuns(runs) };
}

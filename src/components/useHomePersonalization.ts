'use client';

import { useEffect, useMemo, useRef, useState } from 'react';

import {
  type AiHomeHistorySeed,
  type AiHomeRecommendationItem,
  buildAiHomeHistoryFingerprint,
} from '@/lib/ai-home-recommendations';
import { getDoubanRecommends } from '@/lib/douban.client';
import {
  type AiRecommendationCandidate,
  type EnrichedDoubanItem,
  type HomeRecommendation,
  type HomeRecommendationSignal,
  type SeedCandidateGroup,
  type SelectedRecommendationSeed,
  buildHomePersonalization,
  getHomeRecommendationKey,
  normalizeFranchiseKey,
  selectTopRecommendationSeeds,
} from '@/lib/home-recommendations';
import {
  type CachedAiHomeRec,
  readCachedAiHomeRecs,
  readCachedSeedAlsoLiked,
  readCachedTitleMetadata,
  readLatestCachedAiHomeRecs,
  writeCachedAiHomeRecs,
  writeCachedSeedAlsoLiked,
  writeCachedTitleMetadata,
} from '@/lib/home-taste-cache';

export const HOME_AI_DISABLED_SESSION_KEY = 'katelyatv:home-ai-disabled';
const SEED_RECALL_TIMEOUT_MS = 1200;
const TOP_DOUBAN_SEED_LIMIT = 3;
const TOP_AI_SEED_LIMIT = 8;
const MAX_PERSONALIZED_HERO = 3;
const PERSONALIZED_RAIL_LIMIT = 12;

export interface UseHomePersonalizationInput {
  movies: EnrichedDoubanItem[];
  tvShows: EnrichedDoubanItem[];
  varietyShows: EnrichedDoubanItem[];
  playRecords: HomeRecommendationSignal[];
  favorites: HomeRecommendationSignal[];
  signalsLoading: boolean;
  catalogLoading: boolean;
}

export interface UseHomePersonalizationResult {
  hero: HomeRecommendation[];
  rail: HomeRecommendation[];
  tasteSummary?: string;
  pending: boolean;
}

interface SeedRecallState {
  batchKey: string;
  heroVersion: number;
  railVersion: number;
}

interface LiveAiState {
  fingerprint: string;
  items: CachedAiHomeRec[];
}

function isHomeAiDisabledInSession(): boolean {
  try {
    if (typeof window === 'undefined' || !window.sessionStorage) {
      return false;
    }
    return window.sessionStorage.getItem(HOME_AI_DISABLED_SESSION_KEY) === '1';
  } catch {
    return false;
  }
}

function markHomeAiDisabledInSession(): void {
  try {
    if (typeof window === 'undefined' || !window.sessionStorage) {
      return;
    }
    window.sessionStorage.setItem(HOME_AI_DISABLED_SESSION_KEY, '1');
  } catch {
    // 隐私模式或禁用存储时忽略
  }
}

function enrichSignalFromCache(
  signal: HomeRecommendationSignal
): HomeRecommendationSignal {
  if (!signal.title) return signal;
  const cached = readCachedTitleMetadata(signal.title, signal.year);
  if (!cached) return signal;

  const regions =
    signal.regions && signal.regions.length > 0
      ? signal.regions
      : cached.regions;
  const genres =
    signal.genres && signal.genres.length > 0 ? signal.genres : cached.genres;
  const category = signal.category || cached.category;
  const doubanId = signal.doubanId || cached.doubanId;

  if (
    regions === signal.regions &&
    genres === signal.genres &&
    category === signal.category &&
    doubanId === signal.doubanId
  ) {
    return signal;
  }

  return {
    ...signal,
    ...(regions.length > 0 ? { regions } : {}),
    ...(genres.length > 0 ? { genres } : {}),
    ...(category ? { category } : {}),
    ...(doubanId ? { doubanId } : {}),
  };
}

function buildSeedGroupsFromCache(
  seeds: SelectedRecommendationSeed[]
): SeedCandidateGroup[] {
  const groups: SeedCandidateGroup[] = [];
  for (const seed of seeds) {
    const items = readCachedSeedAlsoLiked(seed.franchiseKey);
    if (!items || items.length === 0) continue;
    const cachedMeta = readCachedTitleMetadata(
      seed.signal.title,
      seed.signal.year
    );
    groups.push({
      seedTitle: seed.signal.title,
      seedWeight: seed.weight,
      items,
      source: 'douban-also-liked',
      defaultType:
        cachedMeta?.category ?? (seed.signal.category || seed.preferredKind),
    });
  }
  return groups;
}

function toAiCandidates(items: CachedAiHomeRec[]): AiRecommendationCandidate[] {
  return items.map((entry) => ({
    item: {
      id: entry.id,
      title: entry.title,
      poster: entry.poster,
      rate: entry.rate,
      year: entry.year,
      regions: entry.regions,
      genres: entry.genres,
      aiReason: entry.reason ?? entry.aiReason,
    },
    type: entry.type,
    reason: entry.reason ?? entry.aiReason,
  }));
}

function buildAiHistorySeeds(
  seeds: SelectedRecommendationSeed[]
): AiHomeHistorySeed[] {
  return seeds.map(({ signal }) => {
    const enriched = enrichSignalFromCache(signal);
    const episodesWatched =
      enriched.sourceKind !== 'favorite' &&
      typeof enriched.index === 'number' &&
      Number.isFinite(enriched.index) &&
      enriched.index > 0
        ? enriched.index
        : undefined;
    return {
      title: enriched.title,
      ...(enriched.year ? { year: enriched.year } : {}),
      ...(enriched.regions && enriched.regions.length > 0
        ? { regions: enriched.regions }
        : {}),
      ...(enriched.genres && enriched.genres.length > 0
        ? { genres: enriched.genres }
        : {}),
      ...(episodesWatched !== undefined ? { episodesWatched } : {}),
      ...(enriched.sourceKind === 'favorite' ? { isFavorite: true } : {}),
    };
  });
}

export function useHomePersonalization({
  movies,
  tvShows,
  varietyShows,
  playRecords,
  favorites,
  signalsLoading,
  catalogLoading,
}: UseHomePersonalizationInput): UseHomePersonalizationResult {
  const allSignals = useMemo(
    () => [...playRecords, ...favorites],
    [playRecords, favorites]
  );

  const topSeeds = useMemo(
    () =>
      selectTopRecommendationSeeds(allSignals, {
        limit: TOP_DOUBAN_SEED_LIMIT,
      }),
    [allSignals]
  );

  const aiTopSeeds = useMemo(
    () =>
      selectTopRecommendationSeeds(allSignals, {
        limit: TOP_AI_SEED_LIMIT,
      }),
    [allSignals]
  );

  const seedBatchKey = useMemo(
    () => topSeeds.map((seed) => seed.franchiseKey).join('|'),
    [topSeeds]
  );

  const [seedState, setSeedState] = useState<SeedRecallState>({
    batchKey: '',
    heroVersion: 0,
    railVersion: 0,
  });

  const [liveAiState, setLiveAiState] = useState<LiveAiState | null>(null);

  const topSeedsRef = useRef<SelectedRecommendationSeed[]>(topSeeds);
  topSeedsRef.current = topSeeds;
  const aiTopSeedsRef = useRef<SelectedRecommendationSeed[]>(aiTopSeeds);
  aiTopSeedsRef.current = aiTopSeeds;
  const playRecordsRef = useRef<HomeRecommendationSignal[]>(playRecords);
  playRecordsRef.current = playRecords;
  const favoritesRef = useRef<HomeRecommendationSignal[]>(favorites);
  favoritesRef.current = favorites;
  const catalogLoadingRef = useRef<boolean>(catalogLoading);
  catalogLoadingRef.current = catalogLoading;
  const settledBatchKeyRef = useRef<string>('');

  const signalsSignature = useMemo(
    () =>
      allSignals
        .map(
          (s) =>
            `${s.sourceKind ?? ''}:${s.title}:${s.year ?? ''}:${
              s.index ?? ''
            }:${s.playTime ?? ''}:${s.saveTime ?? ''}:${
              s.regions?.join(',') ?? ''
            }:${s.genres?.join(',') ?? ''}`
        )
        .join('|'),
    [allSignals]
  );

  // 渲染期同步检查 Top-3 种子是否已命中本地缓存，避免先闪一帧热榜再跳骨架
  const hasUncachedTopSeeds = useMemo(() => {
    if (signalsLoading || topSeeds.length === 0) return false;
    return topSeeds.some(
      (seed) => readCachedSeedAlsoLiked(seed.franchiseKey) === null
    );
    // seedState.heroVersion / railVersion 变化时重新校验缓存状态
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [signalsLoading, topSeeds, seedState.heroVersion, seedState.railVersion]);

  const seedRecallPending =
    !signalsLoading &&
    topSeeds.length > 0 &&
    hasUncachedTopSeeds &&
    seedState.batchKey !== seedBatchKey;

  const pending = signalsLoading || catalogLoading || seedRecallPending;

  // 路线 1：豆瓣种子「喜欢的人也喜欢」召回，带 1200ms 首屏上限
  useEffect(() => {
    if (signalsLoading) return;

    const seeds = topSeedsRef.current;
    if (seeds.length === 0) {
      settledBatchKeyRef.current = '';
      return;
    }

    const missingSeeds = seeds.filter(
      (seed) => readCachedSeedAlsoLiked(seed.franchiseKey) === null
    );
    if (missingSeeds.length === 0) {
      settledBatchKeyRef.current = seedBatchKey;
      setSeedState((prev) =>
        prev.batchKey === seedBatchKey
          ? prev
          : { ...prev, batchKey: seedBatchKey }
      );
      return;
    }

    if (settledBatchKeyRef.current === seedBatchKey) {
      return;
    }

    let cancelled = false;
    let released = false;

    const releaseWithoutBlocking = () => {
      if (cancelled || released) return;
      released = true;
      settledBatchKeyRef.current = seedBatchKey;
      setSeedState((prev) => ({
        ...prev,
        batchKey: seedBatchKey,
      }));
    };

    if (typeof getDoubanRecommends !== 'function') {
      releaseWithoutBlocking();
      return;
    }

    const timeoutId = setTimeout(
      releaseWithoutBlocking,
      SEED_RECALL_TIMEOUT_MS
    );

    const runSeedRecall = async () => {
      await Promise.allSettled(
        missingSeeds.map(async (seed) => {
          try {
            const result = await getDoubanRecommends({
              title: seed.signal.title,
              year: seed.signal.year,
              type: seed.preferredKind,
            });
            if (!result || typeof result !== 'object') return;
            if (result.resolvedSubject) {
              writeCachedTitleMetadata({
                title: seed.signal.title,
                year: seed.signal.year || result.resolvedSubject.year,
                doubanId: result.resolvedSubject.id,
                kind: result.resolvedSubject.kind,
                regions: result.resolvedSubject.regions,
                genres: result.resolvedSubject.genres,
              });
            }
            const alsoLiked = Array.isArray(result.alsoLiked)
              ? result.alsoLiked
              : [];
            writeCachedSeedAlsoLiked(seed.franchiseKey, alsoLiked);
          } catch {
            // 测试环境或离线状态下静默兜底，立即放行热榜首屏
          }
        })
      );

      clearTimeout(timeoutId);
      if (cancelled) return;

      settledBatchKeyRef.current = seedBatchKey;
      // 若超时释放时首页热榜仍在加载（Hero 骨架尚未退场），仍允许本次种子进入首屏 Hero
      if (!released || catalogLoadingRef.current) {
        released = true;
        setSeedState((prev) => ({
          batchKey: seedBatchKey,
          heroVersion: prev.heroVersion + 1,
          railVersion: prev.railVersion + 1,
        }));
      } else {
        // 1200ms 上限已释放且 Hero 已渲染：只静默刷新「猜你喜欢」横栏，不重排已渲染的 Hero
        setSeedState((prev) => ({
          ...prev,
          batchKey: seedBatchKey,
          railVersion: prev.railVersion + 1,
        }));
      }
    };

    void runSeedRecall();

    return () => {
      cancelled = true;
      clearTimeout(timeoutId);
    };
  }, [signalsLoading, seedBatchKey]);

  const aiHistorySeeds = useMemo(
    () => buildAiHistorySeeds(aiTopSeeds),
    // seedState.heroVersion 更新后，种子元数据可能更丰富
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [aiTopSeeds, seedState.heroVersion]
  );

  const aiFingerprint = useMemo(
    () => buildAiHomeHistoryFingerprint(aiHistorySeeds),
    [aiHistorySeeds]
  );

  const aiHistorySeedsRef = useRef<AiHomeHistorySeed[]>(aiHistorySeeds);
  aiHistorySeedsRef.current = aiHistorySeeds;
  const requestedAiFingerprintsRef = useRef<Set<string>>(new Set());

  // 路线 2：可选 AI 后台增强，永不阻塞首屏骨架
  useEffect(() => {
    if (signalsLoading) return;
    if (!aiFingerprint || aiHistorySeedsRef.current.length < 2) return;
    if (typeof globalThis.fetch !== 'function') return;
    if (isHomeAiDisabledInSession()) return;
    if (readCachedAiHomeRecs(aiFingerprint) !== null) return;
    const requestedFingerprints = requestedAiFingerprintsRef.current;
    if (requestedFingerprints.has(aiFingerprint)) return;

    requestedFingerprints.add(aiFingerprint);
    let cancelled = false;
    let completed = false;
    const controller =
      typeof AbortController !== 'undefined' ? new AbortController() : null;

    const runAiEnhancement = async () => {
      try {
        const response = await fetch('/api/ai/home-recommendations', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ seeds: aiHistorySeedsRef.current }),
          ...(controller ? { signal: controller.signal } : {}),
        });
        completed = true;
        if (!response || !response.ok) return;
        const payload = (await response.json()) as {
          enabled?: boolean;
          items?: AiHomeRecommendationItem[];
        };
        if (payload?.enabled === false) {
          markHomeAiDisabledInSession();
          return;
        }
        if (Array.isArray(payload?.items) && payload.items.length > 0) {
          writeCachedAiHomeRecs(aiFingerprint, payload.items);
          if (!cancelled) {
            setLiveAiState({
              fingerprint: aiFingerprint,
              items: payload.items,
            });
          }
        }
      } catch {
        completed = true;
        // 可选增强，网络错误或中止时静默忽略
      }
    };

    void runAiEnhancement();

    return () => {
      cancelled = true;
      if (!completed) {
        requestedFingerprints.delete(aiFingerprint);
      }
      controller?.abort();
    };
  }, [signalsLoading, aiFingerprint]);

  // 仅读取进入首页时已有的本地 AI 缓存送入 Hero，后台新到达的 AI 结果不会重排已绘制的 Hero
  const heroCachedAiCandidates = useMemo<AiRecommendationCandidate[]>(() => {
    if (
      signalsLoading ||
      !aiFingerprint ||
      aiTopSeedsRef.current.length === 0
    ) {
      return [];
    }
    const exact = readCachedAiHomeRecs(aiFingerprint);
    if (exact && exact.length > 0) {
      return toAiCandidates(exact);
    }
    if (aiTopSeedsRef.current.length >= 2) {
      const latest = readLatestCachedAiHomeRecs();
      if (latest && latest.items.length > 0) {
        return toAiCandidates(latest.items);
      }
    }
    return [];
  }, [signalsLoading, aiFingerprint]);

  const heroEnrichedPlayRecords = useMemo(
    () => playRecordsRef.current.map(enrichSignalFromCache),
    // 仅在信号内容或首屏版本变化时读取缓存，避免 1200ms 超时后晚到的结果抖动已绘制的 Hero
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [signalsSignature, seedState.heroVersion]
  );

  const heroEnrichedFavorites = useMemo(
    () => favoritesRef.current.map(enrichSignalFromCache),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [signalsSignature, seedState.heroVersion]
  );

  const heroSeedGroups = useMemo(
    () => buildSeedGroupsFromCache(topSeedsRef.current),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [seedBatchKey, seedState.heroVersion]
  );

  const basePersonalization = useMemo(
    () =>
      buildHomePersonalization({
        movies,
        tvShows,
        varietyShows,
        playRecords: heroEnrichedPlayRecords,
        favorites: heroEnrichedFavorites,
        seedGroups: heroSeedGroups,
        aiCandidates: heroCachedAiCandidates,
        maxPersonalizedHero: MAX_PERSONALIZED_HERO,
        railLimit: PERSONALIZED_RAIL_LIMIT,
      }),
    [
      movies,
      tvShows,
      varietyShows,
      heroEnrichedPlayRecords,
      heroEnrichedFavorites,
      heroSeedGroups,
      heroCachedAiCandidates,
    ]
  );

  const hasLiveAiUpdate =
    liveAiState !== null &&
    liveAiState.fingerprint === aiFingerprint &&
    liveAiState.items.length > 0;
  const hasLateSeedUpdate = seedState.railVersion > seedState.heroVersion;

  // 若后台 AI 或超时后的豆瓣种子稍后到达，仅静默丰富「猜你喜欢」横栏，保持 Hero 零闪烁
  const liveRailOverlay = useMemo(() => {
    if (!hasLiveAiUpdate && !hasLateSeedUpdate) {
      return null;
    }

    const railPlayRecords = hasLateSeedUpdate
      ? playRecords.map(enrichSignalFromCache)
      : heroEnrichedPlayRecords;
    const railFavorites = hasLateSeedUpdate
      ? favorites.map(enrichSignalFromCache)
      : heroEnrichedFavorites;
    const railSeedGroups = hasLateSeedUpdate
      ? buildSeedGroupsFromCache(topSeeds)
      : heroSeedGroups;
    const railAiCandidates = hasLiveAiUpdate
      ? toAiCandidates(liveAiState.items)
      : heroCachedAiCandidates;

    const fullPool = buildHomePersonalization({
      movies,
      tvShows,
      varietyShows,
      playRecords: railPlayRecords,
      favorites: railFavorites,
      seedGroups: railSeedGroups,
      aiCandidates: railAiCandidates,
      limit: 0,
      maxPersonalizedHero: 0,
      railLimit: PERSONALIZED_RAIL_LIMIT + basePersonalization.hero.length,
    });

    const heroFranchises = new Set(
      basePersonalization.hero
        .map((entry) => normalizeFranchiseKey(entry.item.title))
        .filter(Boolean)
    );
    const heroKeys = new Set(
      basePersonalization.hero.map(getHomeRecommendationKey)
    );

    const filteredRail = fullPool.rail
      .filter((entry) => {
        const franchise = normalizeFranchiseKey(entry.item.title);
        if (franchise && heroFranchises.has(franchise)) return false;
        return !heroKeys.has(getHomeRecommendationKey(entry));
      })
      .slice(0, PERSONALIZED_RAIL_LIMIT);

    return {
      rail: filteredRail,
      tasteSummary: fullPool.tasteSummary ?? basePersonalization.tasteSummary,
    };
  }, [
    hasLiveAiUpdate,
    hasLateSeedUpdate,
    playRecords,
    favorites,
    topSeeds,
    heroEnrichedPlayRecords,
    heroEnrichedFavorites,
    heroSeedGroups,
    heroCachedAiCandidates,
    liveAiState,
    movies,
    tvShows,
    varietyShows,
    basePersonalization.hero,
    basePersonalization.tasteSummary,
  ]);

  return {
    // 热榜或种子未就绪前返回空数组，避免 HomeHero 提前用不完整列表触发重复的 /api/tmdb/hero 请求
    hero: pending ? [] : basePersonalization.hero,
    rail: liveRailOverlay ? liveRailOverlay.rail : basePersonalization.rail,
    tasteSummary: liveRailOverlay
      ? liveRailOverlay.tasteSummary
      : basePersonalization.tasteSummary,
    pending,
  };
}

export default useHomePersonalization;

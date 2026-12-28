'use client';

import { AlertCircle, Loader2, Sparkles } from 'lucide-react';
import { useSearchParams } from 'next/navigation';
import { useEffect, useRef, useState } from 'react';

import {
  AI_FIND_DEBUG_HEADER,
  AI_FIND_DEBUG_RESPONSE_HEADER,
  AI_FIND_REQUEST_ID_HEADER,
  createAiFindRequestId,
  sanitizeAiFindDebugText,
} from '@/lib/ai-find/debug';
import {
  createAiFindSavedRecordId,
  deleteAiFindSavedRecord,
  getAiFindSavedRecord,
  listAiFindSavedRecords,
  saveAiFindSavedRecordSnapshot,
} from '@/lib/ai-find/history-client';
import type {
  AiFindCandidateQuery,
  AiFindResponse,
  AiFindResultGroup,
} from '@/lib/ai-find/types';
import type {
  AiFindSavedRecordStatus,
  AiFindSavedRecordSummary,
} from '@/lib/types';

import AiFindResultGroups from '@/components/AiFindResultGroups';
import AiFindSavedRecordsList from '@/components/AiFindSavedRecordsList';
import TvSearchForm from '@/components/TvSearchForm';
import Surface from '@/components/ui/Surface';

const loadingSteps = ['正在理解你的找片需求', '正在生成候选片名'];

type GroupLoadErrors = Record<string, string>;
const GROUP_LOAD_CONCURRENCY = 2;

function getLoadingText(startedAt: number | null): string {
  if (!startedAt) return loadingSteps[0];

  const elapsed = Date.now() - startedAt;
  const index = Math.min(loadingSteps.length - 1, Math.floor(elapsed / 1800));
  return loadingSteps[index];
}

function isClientDebugEnabled(
  searchParams: ReturnType<typeof useSearchParams>
) {
  if (process.env.NODE_ENV !== 'production') {
    return true;
  }

  if (searchParams.get('aiDebug') === '1') {
    return true;
  }

  if (typeof window === 'undefined') {
    return false;
  }

  try {
    return window.localStorage.getItem('ai-find-debug') === '1';
  } catch {
    return false;
  }
}

function logAiFindClientDebug(
  enabled: boolean,
  requestId: string,
  event: string,
  details: Record<string, unknown>
) {
  if (!enabled) {
    return;
  }

  // eslint-disable-next-line no-console
  console.log(`[ai-find][client][${requestId}] ${event}`, details);
}

function summarizeResult(payload: AiFindResponse) {
  return {
    candidateCount: payload.candidateQueries.length,
    candidateQueries: payload.candidateQueries.map(
      (candidate) => candidate.query
    ),
    groupCount: payload.groups.length,
    foundCount: payload.groups.reduce(
      (count, group) => count + group.groupedCount,
      0
    ),
    suggestionCount: payload.suggestions.length,
    degraded: Boolean(payload.degraded),
    errorMessage: payload.errorMessage,
  };
}

function createPendingGroup(
  candidate: AiFindCandidateQuery
): AiFindResultGroup {
  return {
    query: candidate.query,
    reason: candidate.reason,
    confidence: candidate.confidence,
    rawCount: 0,
    groupedCount: 0,
    groups: [],
  };
}

interface AiFindPanelProps {
  initialQuery?: string;
  tvMode?: boolean;
}

function useAiFindPanel({
  initialQuery = '',
  tvMode = false,
}: AiFindPanelProps) {
  const searchParams = useSearchParams();
  const [query, setQuery] = useState('');
  const [result, setResult] = useState<AiFindResponse | null>(null);
  const [loading, setLoading] = useState(false);
  const [loadingGroups, setLoadingGroups] = useState<string[]>([]);
  const [groupErrors, setGroupErrors] = useState<GroupLoadErrors>({});
  const [startedAt, setStartedAt] = useState<number | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [savedRecords, setSavedRecords] = useState<AiFindSavedRecordSummary[]>(
    []
  );
  const [savedRecordsLoaded, setSavedRecordsLoaded] = useState(false);
  const [activeSavedRecordId, setActiveSavedRecordId] = useState<string | null>(
    null
  );
  const [restoredTvQuery, setRestoredTvQuery] = useState<string | null>(null);
  const [restoreNotice, setRestoreNotice] = useState('');
  const [, setTick] = useState(0);
  const lastSearchQueryRef = useRef(searchParams.get('q') || '');
  const activeRunRef = useRef<string | null>(null);
  const activeSavedRecordIdRef = useRef<string | null>(null);
  const activeSavedRecordCreatedAtRef = useRef<number | null>(null);
  const activeSavedRecordQueryRef = useRef<string | null>(null);
  const deletedSavedRecordIdsRef = useRef<Set<string>>(new Set());
  const formRef = useRef<HTMLFormElement | null>(null);
  const panelRef = useRef<HTMLElement | null>(null);
  const lastInitialQueryRef = useRef('');
  const loadingIntervalRef = useRef<number | undefined>();

  const loadingText = getLoadingText(startedAt);

  useEffect(() => {
    const currentSearchQuery = searchParams.get('q') || '';

    if (currentSearchQuery !== lastSearchQueryRef.current) {
      lastSearchQueryRef.current = currentSearchQuery;
      setResult(null);
      setError(null);
      setLoadingGroups([]);
      setGroupErrors({});
    }
  }, [searchParams]);

  useEffect(() => {
    const nextInitialQuery = initialQuery.trim();
    if (!nextInitialQuery || nextInitialQuery === lastInitialQueryRef.current) {
      return;
    }

    lastInitialQueryRef.current = nextInitialQuery;
    setQuery((current) => (current.trim() ? current : nextInitialQuery));
  }, [initialQuery]);

  useEffect(() => {
    if (!tvMode) return;
    let mounted = true;
    activeRunRef.current = null;
    activeSavedRecordIdRef.current = null;
    activeSavedRecordCreatedAtRef.current = null;
    activeSavedRecordQueryRef.current = null;
    window.clearInterval(loadingIntervalRef.current);
    setQuery(initialQuery);
    setResult(null);
    setActiveSavedRecordId(null);
    setLoading(false);
    setLoadingGroups([]);
    setGroupErrors({});
    setError(null);
    setRestoreNotice('');
    try {
      const saved = JSON.parse(
        sessionStorage.getItem('tv-search:ai') || 'null'
      );
      if (saved?.pageQuery === initialQuery) {
        if (typeof saved.draft === 'string') setQuery(saved.draft);
        if (typeof saved.recordId === 'string' && saved.recordId) {
          const recordId = saved.recordId;
          activeSavedRecordIdRef.current = recordId;
          setActiveSavedRecordId(recordId);
          // Restore saved results, never rerun the AI or steal the returning focus.
          void getAiFindSavedRecord(recordId)
            .catch(() => null)
            .then((record) => {
              if (
                !mounted ||
                activeRunRef.current !== null ||
                activeSavedRecordIdRef.current !== recordId
              )
                return;
              if (!record) {
                activeSavedRecordIdRef.current = null;
                setActiveSavedRecordId(null);
                setRestoreNotice(
                  '上次结果未能恢复，可从最近 AI 找片重新打开。'
                );
                return;
              }
              activeSavedRecordCreatedAtRef.current = record.createdAt;
              activeSavedRecordQueryRef.current = record.query;
              setResult(record.response);
            });
        }
      }
    } catch {
      /* Keep the form usable when session storage is unavailable or corrupt. */
    }
    setRestoredTvQuery(initialQuery);
    return () => {
      mounted = false;
    };
  }, [tvMode, initialQuery]);

  useEffect(() => {
    if (!tvMode || restoredTvQuery !== initialQuery) return;
    try {
      sessionStorage.setItem(
        'tv-search:ai',
        JSON.stringify({
          pageQuery: initialQuery,
          draft: query,
          recordId: activeSavedRecordId,
        })
      );
    } catch {
      /* Saved records remain available even if the WebView cannot store a draft. */
    }
  }, [tvMode, restoredTvQuery, initialQuery, query, activeSavedRecordId]);

  useEffect(() => {
    let mounted = true;

    void listAiFindSavedRecords()
      .then((records) => {
        if (mounted) {
          setSavedRecords(records);
          setSavedRecordsLoaded(true);
        }
      })
      .catch(() => {
        if (mounted) {
          setSavedRecordsLoaded(true);
        }
      });

    return () => {
      mounted = false;
      activeRunRef.current = null;
      window.clearInterval(loadingIntervalRef.current);
    };
  }, []);

  const refreshSavedRecords = async () => {
    setSavedRecords(await listAiFindSavedRecords());
  };

  const persistSavedSnapshot = ({
    id,
    originalQuery,
    response,
    status,
    createdAt,
  }: {
    id: string;
    originalQuery: string;
    response: AiFindResponse;
    status: AiFindSavedRecordStatus;
    createdAt: number;
  }) => {
    if (deletedSavedRecordIdsRef.current.has(id)) {
      return;
    }

    saveAiFindSavedRecordSnapshot({
      id,
      query: originalQuery,
      response,
      status,
      createdAt,
    })
      .then(refreshSavedRecords)
      .catch((err: unknown) => {
        // eslint-disable-next-line no-console
        console.error('Failed to persist AI find saved snapshot:', err);
      });
  };

  const loadCandidateGroup = async ({
    candidate,
    runId,
    debugEnabled,
    parentRequestId,
    originalQuery,
  }: {
    candidate: AiFindCandidateQuery;
    runId: string;
    debugEnabled: boolean;
    parentRequestId: string;
    originalQuery: string;
  }) => {
    const groupRequestId = `${parentRequestId}-g-${Math.random()
      .toString(36)
      .slice(2, 6)}`.slice(0, 64);
    const groupStartedAt = Date.now();

    try {
      logAiFindClientDebug(debugEnabled, groupRequestId, 'group dispatched', {
        query: sanitizeAiFindDebugText(candidate.query),
      });

      const response = await fetch('/api/ai/find/group', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          [AI_FIND_REQUEST_ID_HEADER]: groupRequestId,
          ...(debugEnabled ? { [AI_FIND_DEBUG_HEADER]: '1' } : {}),
        },
        body: JSON.stringify({
          candidate,
        }),
      });
      const payload = (await response.json()) as {
        group?: AiFindResultGroup;
        failed?: boolean;
        error?: string;
      };

      if (activeRunRef.current !== runId) {
        return;
      }

      if (!response.ok || !payload.group) {
        throw new Error(payload.error || '候选片名搜索失败');
      }
      const receivedGroup = payload.group;

      logAiFindClientDebug(debugEnabled, groupRequestId, 'group received', {
        status: response.status,
        durationMs: Date.now() - groupStartedAt,
        query: receivedGroup.query,
        groupedCount: receivedGroup.groupedCount,
        failed: Boolean(payload.failed),
      });

      setResult((current) => {
        if (!current) return current;

        const next = {
          ...current,
          groups: current.groups.map((group) =>
            group.query === candidate.query ? receivedGroup : group
          ),
          degraded: current.degraded || Boolean(payload.failed),
          errorMessage:
            current.errorMessage ||
            (payload.failed ? '部分候选片名查询失败。' : undefined),
        };

        const savedRecordId = activeSavedRecordIdRef.current;
        const createdAt = activeSavedRecordCreatedAtRef.current;
        if (savedRecordId && createdAt) {
          const hasPendingGroups = next.groups.some(
            (group) => group.groups.length === 0 && !group.notFound
          );
          persistSavedSnapshot({
            id: savedRecordId,
            originalQuery,
            response: next,
            status: hasPendingGroups ? 'partial' : 'complete',
            createdAt,
          });
        }

        return next;
      });
    } catch (err) {
      if (activeRunRef.current !== runId) {
        return;
      }

      const message = err instanceof Error ? err.message : '候选片名搜索失败';
      setGroupErrors((current) => ({
        ...current,
        [candidate.query]: message,
      }));
      setResult((current) => {
        if (!current) return current;

        const next = {
          ...current,
          groups: current.groups.map((group) =>
            group.query === candidate.query
              ? {
                  ...group,
                  notFound: true,
                }
              : group
          ),
          degraded: true,
          errorMessage: current.errorMessage || '部分候选片名查询失败。',
        };

        const savedRecordId = activeSavedRecordIdRef.current;
        const createdAt = activeSavedRecordCreatedAtRef.current;
        if (savedRecordId && createdAt) {
          const hasPendingGroups = next.groups.some(
            (group) => group.groups.length === 0 && !group.notFound
          );
          persistSavedSnapshot({
            id: savedRecordId,
            originalQuery,
            response: next,
            status: hasPendingGroups ? 'partial' : 'complete',
            createdAt,
          });
        }

        return next;
      });
    } finally {
      if (activeRunRef.current === runId) {
        setLoadingGroups((current) =>
          current.filter((query) => query !== candidate.query)
        );
      }
    }
  };

  const loadCandidateGroups = async ({
    candidates,
    runId,
    debugEnabled,
    parentRequestId,
    originalQuery,
  }: {
    candidates: AiFindCandidateQuery[];
    runId: string;
    debugEnabled: boolean;
    parentRequestId: string;
    originalQuery: string;
  }) => {
    let currentIndex = 0;

    const runWorker = async () => {
      while (
        currentIndex < candidates.length &&
        activeRunRef.current === runId
      ) {
        const nextIndex = currentIndex;
        currentIndex += 1;
        await loadCandidateGroup({
          candidate: candidates[nextIndex],
          runId,
          debugEnabled,
          parentRequestId,
          originalQuery,
        });
      }
    };

    const workerCount = Math.min(GROUP_LOAD_CONCURRENCY, candidates.length);
    await Promise.all(Array.from({ length: workerCount }, () => runWorker()));
  };

  const submitQuery = async (rawQuery = query) => {
    const trimmedQuery = rawQuery.trim();
    if (!trimmedQuery) return;
    setRestoreNotice('');
    setQuery(trimmedQuery);

    const debugEnabled = isClientDebugEnabled(searchParams);
    const clientRequestId = createAiFindRequestId();
    const runId = clientRequestId;
    const requestStartedAt = Date.now();
    let activeRequestId = clientRequestId;
    let activeDebugEnabled = debugEnabled;
    activeRunRef.current = runId;
    const shouldUpdateActiveRecord =
      activeSavedRecordIdRef.current !== null &&
      activeSavedRecordQueryRef.current === trimmedQuery;
    if (tvMode && !shouldUpdateActiveRecord) {
      activeSavedRecordIdRef.current = null;
      activeSavedRecordCreatedAtRef.current = null;
      activeSavedRecordQueryRef.current = null;
      setActiveSavedRecordId(null);
    }

    logAiFindClientDebug(debugEnabled, clientRequestId, 'submit started', {
      query: sanitizeAiFindDebugText(trimmedQuery),
      queryLength: trimmedQuery.length,
      pageQuery: searchParams.get('q') || '',
      path:
        typeof window !== 'undefined'
          ? `${window.location.pathname}${window.location.search}`
          : '/search',
    });

    setLoading(true);
    setStartedAt(Date.now());
    setError(null);
    setResult(null);
    setLoadingGroups([]);
    setGroupErrors({});

    window.clearInterval(loadingIntervalRef.current);
    const intervalId = window.setInterval(() => {
      setTick((value) => value + 1);
    }, 600);
    loadingIntervalRef.current = intervalId;

    try {
      logAiFindClientDebug(
        debugEnabled,
        clientRequestId,
        'request dispatched',
        {
          endpoint: '/api/ai/find',
          payload: {
            query: sanitizeAiFindDebugText(trimmedQuery),
          },
        }
      );

      const response = await fetch('/api/ai/find', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          [AI_FIND_REQUEST_ID_HEADER]: clientRequestId,
          ...(debugEnabled ? { [AI_FIND_DEBUG_HEADER]: '1' } : {}),
        },
        body: JSON.stringify({
          query: trimmedQuery,
          resolveGroups: false,
        }),
      });

      if (activeRunRef.current !== runId) {
        return;
      }

      const payload = (await response.json()) as
        | AiFindResponse
        | { error?: string; [key: string]: unknown };

      if (activeRunRef.current !== runId) {
        return;
      }
      const serverRequestId =
        response.headers.get(AI_FIND_REQUEST_ID_HEADER) || clientRequestId;
      const serverDebugEnabled =
        response.headers.get(AI_FIND_DEBUG_RESPONSE_HEADER) === '1';

      activeRequestId = serverRequestId;
      activeDebugEnabled = debugEnabled || serverDebugEnabled;

      logAiFindClientDebug(
        activeDebugEnabled,
        activeRequestId,
        'response received',
        {
          status: response.status,
          ok: response.ok,
          durationMs: Date.now() - requestStartedAt,
          serverDebugEnabled,
          summary: response.ok
            ? summarizeResult(payload as AiFindResponse)
            : undefined,
          error: !response.ok
            ? (payload as { error?: string }).error
            : undefined,
        }
      );

      if (!response.ok) {
        throw new Error((payload as { error?: string }).error || 'AI 找片失败');
      }

      if (activeRunRef.current !== runId) {
        return;
      }

      const candidatePayload = payload as AiFindResponse;
      const pendingGroups =
        candidatePayload.candidateQueries.map(createPendingGroup);
      const nextResult = {
        ...candidatePayload,
        groups: pendingGroups,
      };
      setResult(nextResult);
      const savedRecordId = shouldUpdateActiveRecord
        ? activeSavedRecordIdRef.current || createAiFindSavedRecordId()
        : createAiFindSavedRecordId();
      const savedRecordCreatedAt =
        shouldUpdateActiveRecord && activeSavedRecordCreatedAtRef.current
          ? activeSavedRecordCreatedAtRef.current
          : Date.now();
      activeSavedRecordIdRef.current = savedRecordId;
      activeSavedRecordCreatedAtRef.current = savedRecordCreatedAt;
      activeSavedRecordQueryRef.current = trimmedQuery;
      deletedSavedRecordIdsRef.current.delete(savedRecordId);
      setActiveSavedRecordId(savedRecordId);
      persistSavedSnapshot({
        id: savedRecordId,
        originalQuery: trimmedQuery,
        response: nextResult,
        status: 'partial',
        createdAt: savedRecordCreatedAt,
      });
      setLoadingGroups(
        candidatePayload.candidateQueries.map((candidate) => candidate.query)
      );

      logAiFindClientDebug(
        activeDebugEnabled,
        activeRequestId,
        'state updated',
        {
          hasResults: false,
          candidateQueries: candidatePayload.candidateQueries.map(
            (candidate) => candidate.query
          ),
        }
      );

      void loadCandidateGroups({
        candidates: candidatePayload.candidateQueries,
        runId,
        debugEnabled: activeDebugEnabled,
        parentRequestId: activeRequestId,
        originalQuery: trimmedQuery,
      });
    } catch (err) {
      if (activeRunRef.current !== runId) {
        return;
      }

      logAiFindClientDebug(
        activeDebugEnabled,
        activeRequestId,
        'request failed',
        {
          durationMs: Date.now() - requestStartedAt,
          errorMessage: err instanceof Error ? err.message : 'AI 找片失败',
        }
      );

      setError(err instanceof Error ? err.message : 'AI 找片失败');
    } finally {
      window.clearInterval(intervalId);
      if (activeRunRef.current === runId) {
        setLoading(false);
        setStartedAt(null);
      }
    }
  };

  const handleSelectSavedRecord = async (recordId: string) => {
    const saved = await getAiFindSavedRecord(recordId);
    if (!saved) return;

    setRestoreNotice('');

    setQuery(saved.query);
    setResult(saved.response);
    setActiveSavedRecordId(saved.id);
    activeSavedRecordIdRef.current = saved.id;
    activeSavedRecordCreatedAtRef.current = saved.createdAt;
    activeSavedRecordQueryRef.current = saved.query;
    setLoading(false);
    setLoadingGroups([]);
    setGroupErrors({});
    setError(null);
    await refreshSavedRecords();
    if (tvMode) {
      requestAnimationFrame(() => {
        (
          panelRef.current?.querySelector<HTMLElement>(
            '[data-tv-card-primary]'
          ) ||
          panelRef.current?.querySelector<HTMLElement>('input[data-tv-input]')
        )?.focus();
      });
    }
  };

  const handleDeleteSavedRecord = async () => {
    const recordId = activeSavedRecordIdRef.current;
    if (!recordId) return;

    deletedSavedRecordIdsRef.current.add(recordId);
    activeSavedRecordIdRef.current = null;
    activeSavedRecordCreatedAtRef.current = null;
    activeSavedRecordQueryRef.current = null;
    setActiveSavedRecordId(null);
    setResult(null);
    setLoadingGroups([]);
    setGroupErrors({});
    setError(null);
    setSavedRecords((current) =>
      current.filter((record) => record.id !== recordId)
    );
    await deleteAiFindSavedRecord(recordId);
    await refreshSavedRecords();
  };

  const retryCandidateGroup = async (groupQuery: string) => {
    if (!result) return;
    const candidate = result.candidateQueries.find(
      (item) => item.query === groupQuery
    );
    if (!candidate) return;

    const runId = activeRunRef.current || createAiFindRequestId();
    activeRunRef.current = runId;
    const debugEnabled = isClientDebugEnabled(searchParams);

    setGroupErrors((current) => {
      const next = { ...current };
      delete next[groupQuery];
      return next;
    });
    setLoadingGroups((current) =>
      current.includes(groupQuery) ? current : [...current, groupQuery]
    );
    setResult((current) => {
      if (!current) return current;
      return {
        ...current,
        groups: current.groups.map((group) =>
          group.query === groupQuery ? { ...group, notFound: false } : group
        ),
      };
    });

    await loadCandidateGroup({
      candidate,
      runId,
      debugEnabled,
      parentRequestId: runId,
      originalQuery:
        activeSavedRecordQueryRef.current || query.trim() || groupQuery,
    });
  };

  const hasResults =
    result?.groups.some((group) => group.groups.length > 0) ?? false;
  const hasPendingGroups = loadingGroups.length > 0;
  const tvBusy = tvMode && (loading || hasPendingGroups);

  return {
    activeSavedRecordId,
    error,
    formRef,
    groupErrors,
    handleDeleteSavedRecord,
    handleSelectSavedRecord,
    hasPendingGroups,
    hasResults,
    initialQuery,
    loading,
    loadingGroups,
    loadingText,
    panelRef,
    query,
    restoreNotice,
    result,
    retryCandidateGroup,
    savedRecords,
    savedRecordsLoaded,
    setQuery,
    submitQuery,
    tvBusy,
    tvMode,
  };
}

type AiFindPanelSession = ReturnType<typeof useAiFindPanel>;

function aiFindTvStatusText(
  loading: boolean,
  loadingText: string,
  hasPendingGroups: boolean
) {
  if (loading) return loadingText;
  if (hasPendingGroups) return '正在查询候选影片，已找到的影片可以直接播放。';
  return '结果会自动保存，下次可从最近 AI 找片直接打开。';
}

function aiFindErrorText(error: string) {
  if (error === 'AI find assistant is disabled') {
    return 'AI 找片尚未启用，请先配置 AI 服务。';
  }
  return error;
}

function AiFindSavedRecords({ session }: { session: AiFindPanelSession }) {
  if (!session.savedRecordsLoaded) {
    return null;
  }
  return (
    <AiFindSavedRecordsList
      activeSavedRecordId={session.activeSavedRecordId}
      onSelectRecord={session.handleSelectSavedRecord}
      savedRecords={session.savedRecords}
      tvMode={session.tvMode}
      disabled={session.tvBusy}
    />
  );
}

function AiFindTvForm({ session }: { session: AiFindPanelSession }) {
  return (
    <div className='space-y-4'>
      <TvSearchForm
        initialQuery={session.initialQuery}
        value={session.query}
        onQueryChange={session.setQuery}
        onSearch={(description) => void session.submitQuery(description)}
        label='AI 找片描述'
        placeholder='例如：90年代经典港片动作片，想看节奏快一点'
        submitLabel='开始找片'
        loading={session.loading}
        errorId={session.error ? 'ai-find-error' : undefined}
      />
      <p
        className='text-base text-[rgb(var(--ui-text-muted))]'
        role='status'
        aria-live='polite'
      >
        {aiFindTvStatusText(
          session.loading,
          session.loadingText,
          session.hasPendingGroups
        )}
      </p>
      {session.restoreNotice ? (
        <p role='alert'>{session.restoreNotice}</p>
      ) : null}
      {session.error ? (
        <div className='space-y-3'>
          <p
            id='ai-find-error'
            role='alert'
            className='text-lg text-[rgb(var(--ui-critical))]'
          >
            {aiFindErrorText(session.error)}
          </p>
          <button
            type='button'
            data-tv-focus-key='ai-retry'
            onClick={() => void session.submitQuery()}
            className='rounded-ui-sm border border-[rgb(var(--ui-border))] px-6 py-3 text-lg'
          >
            重试找片
          </button>
        </div>
      ) : null}
    </div>
  );
}

function AiFindDesktopForm({ session }: { session: AiFindPanelSession }) {
  return (
    <Surface className='ui-ai-find-form p-4 sm:p-6' variant='raised'>
      <form
        className='space-y-4'
        onSubmit={(event) => {
          event.preventDefault();
          void session.submitQuery();
        }}
        ref={session.formRef}
      >
        <div className='flex flex-col gap-3 sm:flex-row'>
          <label className='sr-only' htmlFor='ai-find-query'>
            AI 找片描述
          </label>
          <input
            aria-describedby={session.error ? 'ai-find-error' : undefined}
            className='ui-input min-w-0 flex-1'
            disabled={session.loading}
            id='ai-find-query'
            onChange={(event) => session.setQuery(event.target.value)}
            placeholder='例如：90年代经典港片动作片，想看节奏快一点'
            value={session.query}
          />
          <button
            className='ui-primary-button shrink-0'
            disabled={session.loading || !session.query.trim()}
            type='submit'
          >
            {session.loading ? (
              <Loader2
                aria-hidden='true'
                className='h-4 w-4 animate-spin'
                strokeWidth={1.75}
              />
            ) : (
              <Sparkles
                aria-hidden='true'
                className='h-4 w-4'
                strokeWidth={1.75}
              />
            )}
            {session.loading ? '查找中' : '开始找片'}
          </button>
        </div>

        {session.loading ? (
          <div
            aria-live='polite'
            className='text-xs text-[rgb(var(--ui-text-muted))]'
            role='status'
          >
            {session.loadingText}
          </div>
        ) : null}

        {session.error ? (
          <div
            className='flex items-center gap-2 rounded-ui-md border border-[rgb(var(--ui-critical)/0.3)] bg-[rgb(var(--ui-critical)/0.08)] px-3 py-2 text-sm text-[rgb(var(--ui-critical))]'
            id='ai-find-error'
            role='alert'
          >
            <AlertCircle
              aria-hidden='true'
              className='h-4 w-4 shrink-0'
              strokeWidth={1.75}
            />
            <span>{aiFindErrorText(session.error)}</span>
          </div>
        ) : null}
      </form>
    </Surface>
  );
}

function AiFindPanelLayout({ session }: { session: AiFindPanelSession }) {
  const savedRecordsList = <AiFindSavedRecords session={session} />;
  return (
    <section
      ref={session.panelRef}
      className={session.tvMode ? 'space-y-8' : 'space-y-6'}
    >
      {session.tvMode ? (
        <AiFindTvForm session={session} />
      ) : (
        <AiFindDesktopForm session={session} />
      )}
      {!session.tvMode ? savedRecordsList : null}
      {session.result ? (
        <AiFindResultGroups
          tvMode={session.tvMode}
          actionsDisabled={session.tvBusy}
          activeSavedRecordId={session.activeSavedRecordId}
          groupErrors={session.groupErrors}
          hasPendingGroups={session.hasPendingGroups}
          hasResults={session.hasResults}
          loadingGroups={session.loadingGroups}
          onDeleteRecord={session.handleDeleteSavedRecord}
          onRefresh={() => {
            if (session.tvMode) void session.submitQuery();
            else session.formRef.current?.requestSubmit();
          }}
          onRetryGroup={(groupQuery) =>
            void session.retryCandidateGroup(groupQuery)
          }
          onSuggestionClick={(suggestion) => {
            session.setQuery(suggestion);
            if (session.tvMode)
              document.getElementById('tvSearchInput')?.focus();
          }}
          result={session.result}
        />
      ) : null}
      {session.tvMode ? savedRecordsList : null}
    </section>
  );
}

export default function AiFindPanel(props: AiFindPanelProps) {
  const session = useAiFindPanel(props);
  return <AiFindPanelLayout session={session} />;
}

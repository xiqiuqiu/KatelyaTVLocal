import { NextRequest, NextResponse } from 'next/server';

import { getAiFindConfig, getAiFindConfigError } from '@/lib/ai-find/config';
import { callOpenAiCompatibleChat } from '@/lib/ai-find/openai-compatible';
import { enforceAiFindRequestGuard } from '@/lib/ai-find/request-guard';
import {
  type AiHomeHistorySeed,
  buildAiHomeRecommendationMessages,
  parseAiHomeRecommendationResponse,
  verifyAiCandidatesWithDouban,
} from '@/lib/ai-home-recommendations';
import { addCorsHeaders, handleOptionsRequest } from '@/lib/cors';

export const runtime = 'edge';

const MAX_SEEDS = 10;
const MAX_TITLE_LENGTH = 100;
const MAX_ARRAY_ITEMS = 8;
const MAX_TAG_LENGTH = 24;
const MAX_RECOMMENDATION_TOKENS = 600;
const MAX_RECOMMENDATION_TIMEOUT_MS = 12000;
const RECOMMENDATION_TEMPERATURE = 0.3;

const PRIVATE_NO_STORE_HEADERS = {
  'Cache-Control': 'private, no-store',
};

function sanitizeStringArray(value: unknown): string[] | undefined {
  if (!Array.isArray(value)) return undefined;
  const cleaned = value
    .filter((entry): entry is string => typeof entry === 'string')
    .map((entry) => entry.trim().slice(0, MAX_TAG_LENGTH))
    .filter(Boolean)
    .slice(0, MAX_ARRAY_ITEMS);
  return cleaned.length > 0 ? cleaned : undefined;
}

function validateSeedsPayload(payload: unknown): AiHomeHistorySeed[] | null {
  if (!payload || typeof payload !== 'object') {
    return null;
  }

  const { seeds } = payload as { seeds?: unknown };
  if (!Array.isArray(seeds) || seeds.length === 0 || seeds.length > MAX_SEEDS) {
    return null;
  }

  const validated: AiHomeHistorySeed[] = [];

  for (const entry of seeds) {
    if (!entry || typeof entry !== 'object') {
      return null;
    }

    const raw = entry as {
      title?: unknown;
      year?: unknown;
      regions?: unknown;
      genres?: unknown;
      episodesWatched?: unknown;
      isFavorite?: unknown;
    };

    if (typeof raw.title !== 'string') {
      return null;
    }

    const title = raw.title.trim().slice(0, MAX_TITLE_LENGTH);
    if (!title) {
      return null;
    }

    const year =
      typeof raw.year === 'string' && /^\d{4}$/.test(raw.year.trim())
        ? raw.year.trim()
        : undefined;
    const regions = sanitizeStringArray(raw.regions);
    const genres = sanitizeStringArray(raw.genres);
    const episodesWatched =
      typeof raw.episodesWatched === 'number' &&
      Number.isFinite(raw.episodesWatched) &&
      raw.episodesWatched >= 0
        ? raw.episodesWatched
        : undefined;
    const isFavorite =
      typeof raw.isFavorite === 'boolean' ? raw.isFavorite : undefined;

    validated.push({
      title,
      ...(year ? { year } : {}),
      ...(regions ? { regions } : {}),
      ...(genres ? { genres } : {}),
      ...(episodesWatched !== undefined ? { episodesWatched } : {}),
      ...(isFavorite !== undefined ? { isFavorite } : {}),
    });
  }

  return validated;
}

function createJsonResponse(body: unknown, status = 200) {
  const response = NextResponse.json(body, {
    status,
    headers: PRIVATE_NO_STORE_HEADERS,
  });
  return addCorsHeaders(response);
}

export async function OPTIONS() {
  return handleOptionsRequest();
}

export async function POST(request: NextRequest) {
  let payload: unknown;
  try {
    payload = await request.json();
  } catch {
    return createJsonResponse({ error: 'Invalid JSON payload' }, 400);
  }

  const seeds = validateSeedsPayload(payload);
  if (!seeds) {
    return createJsonResponse(
      { error: 'seeds must be a non-empty array of 1 to 10 items with title' },
      400
    );
  }

  const config = getAiFindConfig();
  const configError = getAiFindConfigError(config);
  if (configError) {
    return createJsonResponse({ enabled: false, items: [] }, 200);
  }

  const guard = await enforceAiFindRequestGuard({
    request,
    endpoint: 'find',
    config,
  });

  if (!guard.ok) {
    if (guard.status === 401) {
      return createJsonResponse(
        { error: guard.error || '请先登录后再使用 AI 推荐' },
        401
      );
    }

    return createJsonResponse(
      { enabled: true, rateLimited: true, items: [] },
      200
    );
  }

  try {
    const messages = buildAiHomeRecommendationMessages(seeds);
    const completion = await callOpenAiCompatibleChat({
      config: {
        ...config,
        maxTokens: Math.min(config.maxTokens, MAX_RECOMMENDATION_TOKENS),
        requestTimeoutMs: Math.min(
          config.requestTimeoutMs,
          MAX_RECOMMENDATION_TIMEOUT_MS
        ),
        temperature: RECOMMENDATION_TEMPERATURE,
      },
      messages,
    });

    const excludedTitles = seeds.map((seed) => seed.title);
    const candidates = parseAiHomeRecommendationResponse(
      completion.content || '',
      excludedTitles
    );
    const items = await verifyAiCandidatesWithDouban(candidates, undefined, {
      excludedTitles,
    });

    return createJsonResponse({ enabled: true, items }, 200);
  } catch {
    return createJsonResponse(
      { enabled: true, degraded: true, items: [] },
      200
    );
  }
}

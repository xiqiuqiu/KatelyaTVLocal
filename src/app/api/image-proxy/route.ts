import { NextResponse } from 'next/server';

import { addCorsHeaders, handleOptionsRequest } from '@/lib/cors';
import {
  fetchWithValidatedRedirects,
  ProxyRedirectError,
  validateProxyTargetUrl,
} from '@/lib/proxy-url-policy';

export const runtime = 'edge';

const ALLOWED_IMAGE_CONTENT_TYPES = new Set([
  'image/avif',
  'image/gif',
  'image/jpeg',
  'image/png',
  'image/webp',
]);

// Restrict Cloudflare Image Transformations to fixed UI presets so arbitrary
// w/h combinations cannot exhaust the monthly unique-transformation quota.
const ALLOWED_IMAGE_TRANSFORM_PRESETS = new Map<
  string,
  { width: number; height: number }
>([
  ['160x240', { width: 160, height: 240 }],
  ['240x360', { width: 240, height: 360 }],
  ['360x540', { width: 360, height: 540 }],
  ['480x720', { width: 480, height: 720 }],
  ['1280x720', { width: 1280, height: 720 }],
]);

type CloudflareImageFetchInit = RequestInit & {
  cf?: {
    image?: {
      fit?: 'scale-down' | 'contain' | 'cover' | 'crop' | 'pad';
      format?: 'auto';
      height?: number;
      quality?: number;
      width?: number;
    };
  };
};

function parseBoundedInteger(
  value: string | null,
  min: number,
  max: number
): number | undefined {
  if (!value) return undefined;

  const parsed = Number(value);
  if (!Number.isInteger(parsed)) return undefined;

  return Math.min(Math.max(parsed, min), max);
}

function resolveAllowedImageTransform(
  widthParam: string | null,
  heightParam: string | null,
  qualityParam: string | null
): { width: number; height: number; quality?: number } | null {
  if (!widthParam || !heightParam) return null;

  const preset = ALLOWED_IMAGE_TRANSFORM_PRESETS.get(
    `${widthParam.trim()}x${heightParam.trim()}`
  );
  if (!preset) return null;

  const quality = parseBoundedInteger(qualityParam, 40, 90);
  return {
    width: preset.width,
    height: preset.height,
    ...(quality ? { quality } : {}),
  };
}

// 处理OPTIONS预检请求（OrionTV客户端需要）
export async function OPTIONS() {
  return handleOptionsRequest();
}

// OrionTV 兼容接口
export async function GET(request: Request) {
  const { searchParams } = new URL(request.url);
  const imageUrl = searchParams.get('url');
  const transform = resolveAllowedImageTransform(
    searchParams.get('w'),
    searchParams.get('h'),
    searchParams.get('q')
  );

  if (!imageUrl) {
    const response = NextResponse.json(
      { error: 'Missing image URL' },
      { status: 400 }
    );
    return addCorsHeaders(response);
  }

  const urlValidation = validateProxyTargetUrl(imageUrl);
  if (!urlValidation.ok) {
    const response = NextResponse.json(
      { error: urlValidation.reason },
      { status: 400 }
    );
    return addCorsHeaders(response);
  }

  try {
    const fetchInit: CloudflareImageFetchInit = {
      headers: {
        Referer: 'https://movie.douban.com/',
        'User-Agent':
          'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/145.0.0.0 Safari/537.36',
      },
    };

    if (transform) {
      fetchInit.cf = {
        image: {
          fit: 'cover',
          format: 'auto',
          width: transform.width,
          height: transform.height,
          ...(transform.quality ? { quality: transform.quality } : {}),
        },
      };
    }

    const imageResponse = await fetchWithValidatedRedirects(
      urlValidation.url.href,
      fetchInit
    );

    if (!imageResponse.ok) {
      const response = NextResponse.json(
        { error: imageResponse.statusText },
        { status: imageResponse.status }
      );
      return addCorsHeaders(response);
    }

    const contentType =
      imageResponse.headers
        .get('content-type')
        ?.split(';', 1)[0]
        .trim()
        .toLowerCase() || '';
    if (!ALLOWED_IMAGE_CONTENT_TYPES.has(contentType)) {
      const response = NextResponse.json(
        { error: 'Unsupported image content type' },
        { status: 415 }
      );
      return addCorsHeaders(response);
    }

    if (!imageResponse.body) {
      const response = NextResponse.json(
        { error: 'Image response has no body' },
        { status: 500 }
      );
      return addCorsHeaders(response);
    }

    // 创建响应头
    const headers = new Headers({
      'Content-Type': contentType,
      'X-Content-Type-Options': 'nosniff',
    });

    // 设置缓存头（可选）
    headers.set('Cache-Control', 'public, max-age=15720000, s-maxage=15720000'); // 缓存半年
    headers.set('CDN-Cache-Control', 'public, s-maxage=15720000');
    headers.set('Vercel-CDN-Cache-Control', 'public, s-maxage=15720000');

    // 直接返回图片流
    const response = new Response(imageResponse.body, {
      status: 200,
      headers,
    });
    return addCorsHeaders(response);
  } catch (error) {
    if (error instanceof ProxyRedirectError) {
      const response = NextResponse.json(
        { error: error.message },
        { status: 400 }
      );
      return addCorsHeaders(response);
    }

    const response = NextResponse.json(
      { error: 'Error fetching image' },
      { status: 500 }
    );
    return addCorsHeaders(response);
  }
}

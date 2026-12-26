const MAINTENANCE_CRON = '0 3 * * *';

function buildCronTargetUrl(env) {
  const rawTarget =
    typeof env.CRON_TARGET_URL === 'string' ? env.CRON_TARGET_URL.trim() : '';

  if (!rawTarget) {
    throw new Error('Missing CRON_TARGET_URL');
  }

  if (rawTarget.endsWith('/api/cron')) {
    return rawTarget;
  }

  return `${rawTarget.replace(/\/+$/, '')}/api/cron`;
}

function buildCronHeaders(env) {
  const headers = new Headers({
    'user-agent': 'katelyatv-source-ranking-cron/1.0',
    'x-cron-trigger': 'cloudflare-worker',
  });

  if (typeof env.CRON_API_TOKEN === 'string' && env.CRON_API_TOKEN.trim()) {
    headers.set('x-cron-token', env.CRON_API_TOKEN.trim());
  }

  return headers;
}

async function triggerCron(env, triggerType, mode) {
  const target = new URL(buildCronTargetUrl(env));
  if (mode) target.searchParams.set('mode', mode);
  const targetUrl = target.href;
  const response = await fetch(targetUrl, {
    method: 'GET',
    headers: buildCronHeaders(env),
  });
  const bodyText = await response.text();

  return {
    ok: response.ok,
    status: response.status,
    targetUrl,
    triggerType,
    bodyText,
  };
}

async function handleManualTrigger(env, triggerType, mode) {
  try {
    const result = await triggerCron(
      env,
      triggerType,
      ['ranking', 'maintenance', 'library'].includes(mode) ? mode : null
    );
    return new Response(
      JSON.stringify(
        {
          ok: result.ok,
          status: result.status,
          triggerType,
          targetUrl: result.targetUrl,
          body: result.bodyText,
        },
        null,
        2
      ),
      {
        status: result.ok ? 200 : 502,
        headers: {
          'content-type': 'application/json; charset=utf-8',
        },
      }
    );
  } catch (error) {
    return new Response(
      JSON.stringify(
        {
          ok: false,
          triggerType,
          error: error instanceof Error ? error.message : String(error),
        },
        null,
        2
      ),
      {
        status: 500,
        headers: {
          'content-type': 'application/json; charset=utf-8',
        },
      }
    );
  }
}

function extractProvidedCronToken(request) {
  const headerToken = request.headers.get('x-cron-token')?.trim();
  if (headerToken) {
    return headerToken;
  }

  const authorization = request.headers.get('authorization')?.trim() || '';
  if (authorization.toLowerCase().startsWith('bearer ')) {
    return authorization.slice(7).trim();
  }

  return '';
}

function timingSafeEqualString(left, right) {
  if (left.length !== right.length) {
    return false;
  }

  let diff = 0;
  for (let i = 0; i < left.length; i += 1) {
    diff |= left.charCodeAt(i) ^ right.charCodeAt(i);
  }
  return diff === 0;
}

function isAuthorizedManualTrigger(request, env) {
  const expected =
    typeof env.CRON_API_TOKEN === 'string' ? env.CRON_API_TOKEN.trim() : '';
  const provided = extractProvidedCronToken(request);

  if (!expected || !provided) {
    return false;
  }

  return timingSafeEqualString(provided, expected);
}

const worker = {
  async fetch(request, env) {
    if (!isAuthorizedManualTrigger(request, env)) {
      return new Response(
        JSON.stringify({ ok: false, error: 'Unauthorized' }),
        {
          status: 401,
          headers: {
            'content-type': 'application/json; charset=utf-8',
            'cache-control': 'no-store',
          },
        }
      );
    }

    const url = new URL(request.url);

    if (url.pathname === '/health') {
      return new Response(
        JSON.stringify(
          {
            ok: true,
            targetUrl: buildCronTargetUrl(env),
          },
          null,
          2
        ),
        {
          status: 200,
          headers: {
            'content-type': 'application/json; charset=utf-8',
          },
        }
      );
    }

    return handleManualTrigger(env, 'manual', url.searchParams.get('mode'));
  },

  async scheduled(controller, env, ctx) {
    // Separate Pages invocations give probing and maintenance independent subrequest budgets.
    const modes =
      controller.cron === MAINTENANCE_CRON
        ? ['ranking', 'maintenance']
        : ['ranking'];
    ctx.waitUntil(
      (async () => {
        let failure;
        for (const mode of modes) {
          try {
            const result = await triggerCron(env, 'scheduled', mode);
            if (!result.ok)
              throw new Error(`Cron ${mode} failed with ${result.status}`);
          } catch (error) {
            failure = error;
          }
        }
        if (failure) throw failure;
      })()
    );
  },
};

export default worker;

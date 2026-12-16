const collectorUrl = 'https://armo.t2a.ia.br/api/admin/ai-usage';

async function collector(env: NodeJS.ProcessEnv, init: RequestInit = {}, send = fetch, period?: string | null) {
  const key = env.PELEGRINI_AI_USAGE_KEY?.trim();
  if (!key) throw new Error('Coletor de consumo indisponível');
  const target = new URL(collectorUrl);
  if (period != null) target.searchParams.set('period', period);
  return send(target.href, {
    ...init,
    headers: {
      'Authorization': 'Bearer ' + key,
      'X-IA-Company': 'pelegrini',
      'Content-Type': 'application/json',
      'User-Agent': 'Pelegrini-Usage/1.0',
    },
    redirect: 'error',
    signal: AbortSignal.timeout(6000),
  });
}

export function readAiUsage(env: NodeJS.ProcessEnv, period?: string | null) {
  return collector(env, {}, fetch, period);
}

async function streamUsage(response: Response) {
  if (!response.body) return;
  const reader = response.body.pipeThrough(new TextDecoderStream()).getReader();
  let buffered = '';
  let model: unknown;
  let result;
  try {
    for (;;) {
      const part = await reader.read();
      if (part.done) return result;
      const lines = (buffered + part.value).split('\n');
      buffered = lines.pop() ?? '';
      for (const line of lines) {
        if (!line.startsWith('data:')) continue;
        const data = line.slice(5).trim();
        if (!data || data === '[DONE]') continue;
        try {
          const event = JSON.parse(data);
          const reply = event.response ?? event;
          model = reply.model ?? model;
          if (reply.usage) result = { model, usage: reply.usage };
        } catch { /* Ignore events without JSON data. */ }
      }
    }
  } finally {
    reader.releaseLock();
  }
}

export function meteredFetch(send: typeof fetch, env: NodeJS.ProcessEnv): typeof fetch {
  return async (input, init) => {
    const url = URL.parse(input instanceof Request ? input.url : String(input));
    if (!env.PELEGRINI_AI_USAGE_KEY || url?.origin !== 'https://api.openai.com'
      || !['/v1/chat/completions', '/v1/responses', '/v1/audio/transcriptions'].includes(url.pathname)) {
      return send(input, init);
    }

    let body;
    if (typeof init?.body === 'string') {
      try { body = JSON.parse(init.body); } catch { /* Keep the request unchanged. */ }
    }
    if (body?.stream === true && url.pathname === '/v1/chat/completions') {
      init = { ...init, body: JSON.stringify({
        ...body, stream_options: { ...body.stream_options, include_usage: true },
      }) };
    }
    const response = await send(input, init);
    if (!response.ok) return response;
    const copy = response.clone();
    void (async () => {
      const result = copy.headers.get('content-type')?.includes('text/event-stream')
        ? await streamUsage(copy) : await copy.json();
      const usage = result?.usage;
      if (!usage || (usage.type && usage.type !== 'tokens')) return;
      const inputTokens = usage.input_tokens ?? usage.prompt_tokens;
      const outputTokens = usage.output_tokens ?? usage.completion_tokens;
      const cachedTokens = usage.input_tokens_details?.cached_tokens ?? usage.prompt_tokens_details?.cached_tokens ?? 0;
      const model = result.model ?? body?.model ?? (init?.body instanceof FormData ? init.body.get('model') : undefined);
      if (typeof model !== 'string' || typeof inputTokens !== 'number' || typeof outputTokens !== 'number'
        || ![inputTokens, outputTokens, cachedTokens].every(value => Number.isSafeInteger(value) && value >= 0)
        || cachedTokens > inputTokens) return;
      const recorded = await collector(env, {
        method: 'POST', body: JSON.stringify({ model, inputTokens, outputTokens, cachedTokens }),
      }, send);
      if (!recorded.ok) throw new Error('Coletor recusou o consumo');
    })().catch(() => console.warn('Não foi possível registrar consumo de IA da Pelegrini.'));
    return response;
  };
}

import { createServer } from 'node:http';
import { authorizePortal } from './portal-auth.ts';
import { readVpsUsage } from './vps-usage.ts';

createServer(async (request, response) => {
  response.setHeader('Content-Type', 'application/json; charset=utf-8');
  response.setHeader('Cache-Control', 'private, no-store');
  try {
    const url = new URL(request.url ?? '', 'http://localhost');
    if (url.pathname !== '/api/ia/admin-vps-usage' || request.method !== 'GET') {
      response.writeHead(404).end('{"error":"Rota não encontrada."}');
      return;
    }
    const signal = AbortSignal.timeout(10_000);
    const failure = await authorizePortal(request.headersDistinct.authorization, [], process.env, fetch, signal,
      undefined, false, undefined, false, undefined, 'ctrova@cyft.com.br');
    if (failure) {
      response.writeHead(failure).end('{"error":"Acesso restrito."}');
      return;
    }
    const month = url.searchParams.get('month');
    if (url.searchParams.size > 1 ||
        (url.searchParams.size === 1 && !/^[0-9]{4}-(0[1-9]|1[0-2])$/.test(month ?? ''))) {
      response.writeHead(400).end('{"error":"Mês inválido."}');
      return;
    }
    const report = await readVpsUsage(month, process.env, signal);
    if (!report) {
      response.writeHead(503).end('{"error":"Medição indisponível."}');
      return;
    }
    response.writeHead(200).end(JSON.stringify(report));
  } catch {
    response.writeHead(503).end('{"error":"Medição indisponível."}');
  }
}).listen(4319, '0.0.0.0');

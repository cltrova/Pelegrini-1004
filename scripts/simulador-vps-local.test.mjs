import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createSimulatorMonthMiddleware } from './simulador-vps-local.mjs';

test('pagina a captura original após renovar o mês e expira versões antigas', async ({ mock }) => {
  const start = Date.parse('2026-12-17T15:00:00Z');
  mock.timers.enable({ apis: ['Date'], now: start });

  let reads = 0;
  const handle = createSimulatorMonthMiddleware({
    authorize: async (authorization) => authorization === 'test',
    readSnapshot: async (company) => {
      const stamp = new Date(Date.now() - 59_000).toISOString();
      return { stdout: JSON.stringify({
        stamp,
        goalStamp: stamp,
        goal: { empresa: company, filial: '2' },
        rows: Array(5001).fill(++reads),
      }) };
    },
  });

  function page(company, pagination = {}, authorization = 'test') {
    const query = new URLSearchParams({ cod_empresa_bi: company, inicio: '2026-12-01',
      fim: '2026-12-31', visao: 'linhas', ...pagination });
    return new Promise((resolve, reject) => {
      let status;
      const request = { method: 'GET', url: '/api/simulador-mes-atual/produtos?' + query,
        socket: { remoteAddress: '127.0.0.1' }, headers: { host: 'localhost:8358', authorization } };
      const response = {
        writeHead(value) { status = value; },
        end(body) { resolve({ status, body: JSON.parse(body) }); },
      };
      handle(request, response, () => reject(new Error('Rota inesperada'))).catch(reject);
    });
  }

  const first = await page('10041');
  assert.equal(first.status, 200);
  assert.equal(first.body.linhas.length, 5000);
  const pagination = { offset: 5000, versao: first.body.versao };

  mock.timers.tick(65_000);
  const replacement = await page('10041');
  assert.notEqual(replacement.body.versao, first.body.versao);
  assert.deepEqual((await page('10041', pagination)).body.linhas, [1]);
  assert.equal((await page('1004', pagination)).status, 409);
  assert.equal((await page('10041', pagination, '')).status, 403);

  mock.timers.tick(56_000);
  assert.equal((await page('10041', pagination)).status, 409);
  assert.equal(reads, 2);
});

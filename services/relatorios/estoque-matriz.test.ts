import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createStockModuleLookup } from './estoque-matriz.ts';

test('a conta técnica lê apenas a configuração corrente da matriz, com sessão própria', async () => {
  let logins = 0;
  let record: unknown = [{ cod_empresa_bi: 1004, ativo: true, modulo_operacional: true }];
  let status = 200;
  const origin = new URL('https://example.test');
  const email = 'servico-estoque@pelegrini.t2a.ia.br';
  const get = createStockModuleLookup('somente-teste', async (input, init) => {
    const url = new URL(String(input));
    assert.equal(url.origin, origin.origin);
    if (url.pathname === '/auth/v1/token') {
      assert.deepEqual(JSON.parse(String(init?.body)), { email, password: 'somente-teste' });
      return Response.json({ user: { email }, access_token: 'mock' + (++logins), expires_in: 3600 });
    }
    assert.equal(url.pathname, '/rest/v1/empresas');
    assert.equal(url.searchParams.get('cod_empresa_bi'), 'eq.1004');
    assert.equal(url.searchParams.get('select'), 'cod_empresa_bi,ativo,modulo_operacional');
    assert.equal(new Headers(init?.headers).get('authorization'), 'Bearer mock' + logins);
    return Response.json(record, { status });
  });
  const read = () => get(origin, 'chave-publica', AbortSignal.timeout(1000));
  assert.deepEqual(await Promise.all([read(), read()]), [true, true]);
  record = [{ cod_empresa_bi: '1004', ativo: true, modulo_operacional: false }];
  assert.equal(await read(), false);
  record = [{ cod_empresa_bi: '10041', ativo: true, modulo_operacional: true }];
  assert.equal(await read(), false);
  status = 401;
  await assert.rejects(read());
  status = 200; record = [];
  assert.equal(await read(), false);
  assert.equal(logins, 2);
});

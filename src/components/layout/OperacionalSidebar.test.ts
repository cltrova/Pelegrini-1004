import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { buildOperacionalMenuItems } from './operacionalSidebarItems';

describe('buildOperacionalMenuItems', () => {
  it('does not request numeric indexes for the operational sidebar', () => {
    const source = readFileSync(join(process.cwd(), 'src', 'components', 'layout', 'OperacionalSidebar.tsx'), 'utf8');

    expect(source).not.toMatch(/<PelegriniModuleSidebar\s+indexed(?:\s|\/?>)/);
  });

  it('adds Distribuidores and Expedição as sidebar destinations for Casa da Transmissao', () => {
    const items = buildOperacionalMenuItems('1004', 'transmissao');

    expect(items.map((item) => item.label)).toEqual([
      'Estoque',
      'Estoque Retroativo',
      'Distribuidores',
      'Expedição',
    ]);
    expect(items[2]).toEqual(expect.objectContaining({
      path: '/operacional/distribuidores',
    }));
    expect(items[3].path).toBe('/operacional/expedicao');
    expect(items.some((item) => item.path === '/operacional/expedicao-tv')).toBe(false);
  });

  it.each([
    ['10041', 'chevrolet'],
    ['1004', 'chevrolet'],
  ])('shows only Expedição for company %s and branch %s', (companyCode, branchId) => {
    const items = buildOperacionalMenuItems(companyCode, branchId);

    expect(items.some((item) => item.path === '/operacional/distribuidores')).toBe(false);
    expect(items.some((item) => item.path === '/operacional/expedicao')).toBe(true);
    expect(items.some((item) => item.path === '/operacional/expedicao-tv')).toBe(false);
  });

  it('hides Expedição without an authorized branch context', () => {
    expect(buildOperacionalMenuItems(null, 'transmissao').some(item => item.path === '/operacional/expedicao')).toBe(false);
  });
});

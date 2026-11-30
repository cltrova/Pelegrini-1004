import { expect, it, vi } from 'vitest';

const imported = vi.hoisted(() => ({ comissao: vi.fn(), estoque: vi.fn(), overview: vi.fn() }));
vi.mock('./pages/comercial/ComissaoPage', () => { imported.comissao(); return {}; });
vi.mock('./pages/operacional/EstoquePage', () => { imported.estoque(); return {}; });
vi.mock('./components/operacional/estoque/EstoqueOverview', () => { imported.overview(); return {}; });
import { preloadRoute } from './routePreloads';

it('carrega somente o codigo da rota solicitada e antecipa a visao inicial de estoque', async () => {
  preloadRoute('/rota-inexistente');
  expect(imported.comissao).not.toHaveBeenCalled();
  expect(imported.estoque).not.toHaveBeenCalled();
  preloadRoute('/comercial/comissao');
  await vi.waitFor(() => expect(imported.comissao).toHaveBeenCalledOnce());
  expect(imported.estoque).not.toHaveBeenCalled();
  preloadRoute('/operacional/estoque');
  await vi.waitFor(() => {
    expect(imported.estoque).toHaveBeenCalledOnce();
    expect(imported.overview).toHaveBeenCalledOnce();
  });
});

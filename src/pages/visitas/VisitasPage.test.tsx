import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import VisitasPage from './VisitasPage';
import type { SessaoVisitas } from './visitasApi';

const mock = vi.hoisted(() => ({
  fetch: vi.fn(),
  logout: vi.fn(),
}));

const chevrolet = { cod_empresa_bi: '10041', filial_id: 'chevrolet' };
const transmissao = { cod_empresa_bi: '1004', filial_id: 'transmissao' };
const scrollIntoView = Object.getOwnPropertyDescriptor(HTMLElement.prototype, 'scrollIntoView');

function renderPage(gerencial = false, filiais: SessaoVisitas['filiais'] = [chevrolet], filialAtiva?: string) {
  const client = new QueryClient();
  render(<QueryClientProvider client={client}><VisitasPage logout={mock.logout} filialAtiva={filialAtiva} sessao={{
    id: 'usuario-1', nome: 'Visitador de teste', perfil: gerencial ? 'gerencial' : 'visitador',
    filiais,
  }} /></QueryClientProvider>);
}

function abrirDetalhamento() {
  fireEvent.click(screen.getByRole('button', { name: 'Continuar' }));
}

function abrirRevisao() {
  fireEvent.click(screen.getByRole('button', { name: 'Revisar visita' }));
}

function enviarFormulario() {
  fireEvent.click(screen.getByRole('button', { name: 'Registrar visita' }));
}

async function abrirHistoricoEnviado() {
  expect(await screen.findByRole('heading', { name: 'Visita registrada' })).toBeVisible();
  fireEvent.click(screen.getByRole('button', { name: 'Ver meus relatórios' }));
}

describe('Relatórios de visitas', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.stubGlobal('ResizeObserver', class {
      observe() {}
      unobserve() {}
      disconnect() {}
    });
    if (!scrollIntoView) Object.defineProperty(HTMLElement.prototype, 'scrollIntoView', { configurable: true, value: vi.fn() });
    vi.stubGlobal('fetch', mock.fetch);
    mock.fetch.mockImplementation(async (_url, init) => init.method === 'POST'
      ? Response.json({ id: '1' }, { status: 201 })
      : Response.json({ total: 1, relatorios: [{
        id: '1', nome_cliente: 'Oficina Central', data_visita: '2026-11-23',
        cod_empresa_bi: '10041', filial_id: 'chevrolet', cidade: 'Uberlândia', cnpj: '01234567000189',
        visitador_nome: 'Visitador da equipe', avaliacoes: { Atendimento: ['Solicitou retorno', '', ''] },
      }] }));
  });
  afterEach(() => {
    vi.unstubAllGlobals();
    if (!scrollIntoView) Reflect.deleteProperty(HTMLElement.prototype, 'scrollIntoView');
  });

  it('filtra as oficinas por um bairro da cidade e mantém o bairro ao buscar por nome ou CNPJ', async () => {
    const catalogo = { uf: 'MG', cidade: 'Uberlândia', competencia: '2026-11', fonte: 'https://dados.gov.br/' };
    const centro = { id: '1', nome: 'Oficina Central', bairro: 'Centro', origem: 'receita' };
    const jardim = { id: '2', nome: 'Oficina do Jardim', bairro: 'Jardim Brasília', origem: 'receita' };
    mock.fetch.mockImplementation(async (url) => {
      const params = new URL(url, 'http://localhost').searchParams;
      return Response.json({
        catalogo, bairros: ['Centro', 'Jardim Brasília'], total: 1,
        oficinas: [params.get('bairro') === jardim.bairro ? jardim : centro],
      });
    });

    renderPage();
    fireEvent.mouseDown(screen.getByRole('tab', { name: 'Oficinas' }), { button: 0, ctrlKey: false });
    expect(await screen.findByText(centro.nome)).toBeVisible();
    fireEvent.click(screen.getByRole('button', { name: 'Filtros' }));
    const filtro = screen.getByRole('form', { name: 'Filtros de oficinas' });
    const campoCidade = within(filtro).getByLabelText('Cidade');
    const campoBairro = within(filtro).getByLabelText('Bairro');
    expect(campoCidade).toHaveValue(catalogo.cidade);
    fireEvent.change(campoBairro, { target: { value: jardim.bairro } });
    fireEvent.change(campoCidade, { target: { value: '' } });
    expect(campoBairro).toBeDisabled();
    expect(campoBairro).toHaveValue('');
    expect(within(campoBairro).queryByRole('option', { name: jardim.bairro })).not.toBeInTheDocument();
    fireEvent.change(campoCidade, { target: { value: catalogo.cidade } });
    expect(campoBairro).toBeEnabled();
    expect(campoBairro).toHaveValue('');
    expect(within(campoBairro).getByRole('option', { name: jardim.bairro })).toBeInTheDocument();
    fireEvent.change(campoBairro, { target: { value: jardim.bairro } });
    fireEvent.click(within(filtro).getByRole('button', { name: 'Aplicar' }));
    expect(await screen.findByText(jardim.nome)).toBeVisible();
    expect(screen.queryByText(centro.nome)).not.toBeInTheDocument();
    expect(mock.fetch.mock.lastCall?.[0]).toContain('bairro=Jardim+Bras%C3%ADlia');

    fireEvent.change(screen.getByLabelText('Nome ou CNPJ'), { target: { value: 'Oficina do Jardim' } });
    fireEvent.click(screen.getByRole('button', { name: 'Buscar' }));
    await waitFor(() => {
      const params = new URL(mock.fetch.mock.lastCall?.[0], 'http://localhost').searchParams;
      expect(params.get('busca')).toBe(jardim.nome);
      expect(params.get('cidade')).toBe(catalogo.cidade);
      expect(params.get('bairro')).toBe(jardim.bairro);
    });

    const cnpj = '11.222.333/0001-81';
    fireEvent.change(screen.getByLabelText('Nome ou CNPJ'), { target: { value: cnpj } });
    fireEvent.click(screen.getByRole('button', { name: 'Buscar' }));
    await waitFor(() => {
      const params = new URL(mock.fetch.mock.lastCall?.[0], 'http://localhost').searchParams;
      expect(params.get('busca')).toBe(cnpj);
      expect(params.get('bairro')).toBe(jardim.bairro);
    });

    fireEvent.click(within(filtro).getByRole('button', { name: 'Limpar' }));
    expect(await screen.findByText(centro.nome)).toBeVisible();
    expect(within(filtro).getByLabelText('Bairro')).toHaveValue('');
  });

  it('registra a visita no escopo do visitador e abre seu histórico', async () => {
    renderPage(false, [transmissao, chevrolet]);
    expect(screen.queryByRole('banner')).not.toBeInTheDocument();
    fireEvent.change(screen.getByRole('combobox', { name: 'Filial' }), { target: { value: 'chevrolet' } });
    expect(screen.getByRole('button', { name: 'Sair' })).toBeVisible();
    fireEvent.change(screen.getByLabelText('Nome do cliente'), { target: { value: ' Oficina Central ' } });
    fireEvent.change(screen.getByLabelText('CNPJ'), { target: { value: '01.234.567/0001-89' } });
    abrirDetalhamento();
    const atendimento = screen.getByRole('group', { name: 'Atendimento' });
    fireEvent.change(within(atendimento).getByLabelText('Ações'), { target: { value: 'Enviar orçamento' } });
    abrirRevisao();
    expect(mock.fetch).not.toHaveBeenCalled();
    fireEvent.click(screen.getByText('Atendimento', { selector: 'summary' }));
    expect(screen.getByText('Enviar orçamento')).toBeVisible();
    enviarFormulario();
    await abrirHistoricoEnviado();
    expect(await screen.findByText('Oficina Central')).toBeVisible();
    expect(screen.getByRole('tab', { name: 'Meus relatórios' })).toHaveAttribute('aria-selected', 'true');
    const [url, post] = mock.fetch.mock.calls.find(([, init]) => init.method === 'POST')!;
    expect(url).toBe('/operacional/visitas/relatorios');
    expect(post.credentials).toBe('same-origin');
    const payload = JSON.parse(post.body);
    expect(payload).toEqual(expect.objectContaining({
      cod_empresa_bi: '10041', filial_id: 'chevrolet', nome_cliente: 'Oficina Central',
      cnpj: '01.234.567/0001-89',
      avaliacoes: { Atendimento: ['', 'Enviar orçamento', ''], Entrega: ['', '', ''], 'Preço': ['', '', ''], Prazo: ['', '', ''] },
    }));
    expect(payload).not.toHaveProperty('visitador_id');
    expect(mock.fetch.mock.calls.some(([path]) => path.includes('escopo=meus'))).toBe(true);
    expect(screen.getByText('23/11/2026 · Uberlândia')).toBeVisible();
    fireEvent.click(screen.getByText('Oficina Central'));
    expect(screen.getByText('01.234.567/0001-89')).toBeVisible();
  });

  it('busca o cliente no próprio formulário e preserva o detalhamento ao revisar a identificação', async () => {
    const responderRelatorios = mock.fetch.getMockImplementation()!;
    mock.fetch.mockImplementation(async (url, init) => url.includes('/oficinas/busca?')
      ? Response.json({
        total: 1,
        catalogo: { uf: 'MG', cidade: 'Uberlândia', competencia: '2026-11', fonte: 'https://dados.gov.br/' },
        oficinas: [{ id: '12ABC34501DE35', cnpj: '12ABC34501DE35', nome: 'Centro Diesel',
          nome_cadastrado: 'Oficina Diesel no relatório', razao_social: 'Centro Diesel Ltda', bairro: 'Centro', origem: 'receita' }],
      })
      : responderRelatorios(url, init));

    renderPage();
    fireEvent.change(screen.getByLabelText('Nome do cliente'), { target: { value: 'Cadastro a localizar' } });
    abrirDetalhamento();
    fireEvent.change(within(screen.getByRole('group', { name: 'Atendimento' })).getByLabelText('Ações'), {
      target: { value: 'Falar sobre o orçamento na próxima visita' },
    });
    fireEvent.click(screen.getByRole('button', { name: 'Voltar' }));
    expect(mock.fetch).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole('button', { name: 'Buscar cliente' }));
    const dialogo = await screen.findByRole('dialog', { name: 'Buscar cliente' });
    const busca = within(dialogo).getByRole('searchbox', { name: 'Nome ou CNPJ' });
    fireEvent.change(busca, { target: { value: 'Diesel Centro' } });
    fireEvent.click(within(dialogo).getByRole('button', { name: 'Buscar' }));
    await waitFor(() => {
      const [url, options] = mock.fetch.mock.lastCall!;
      const params = new URL(url, 'https://visitas.example').searchParams;
      expect(params.get('busca')).toBe('Diesel Centro');
      expect(params.get('filial_id')).toBe('chevrolet');
      expect(options.credentials).toBe('same-origin');
      expect(options.headers.has('Authorization')).toBe(false);
    });
    expect(screen.queryByRole('columnheader', { name: 'Última visita' })).not.toBeInTheDocument();
    fireEvent.click(await screen.findByRole('button', { name: 'Preencher relatório para Centro Diesel' }));
    expect(screen.getByRole('tab', { name: 'Novo relatório' })).toHaveAttribute('aria-selected', 'true');
    expect(screen.getByLabelText('Nome do cliente')).toHaveValue('Oficina Diesel no relatório');
    expect(screen.getByLabelText('CNPJ')).toHaveValue('12.ABC.345/01DE-35');
    expect(screen.getByRole('button', { name: 'Cidade' })).toHaveTextContent('Uberlândia - MG');
    expect(screen.getByLabelText('Bairro')).toHaveValue('Centro');
    expect(screen.getByLabelText('Responsáveis por compras')).toHaveValue('');
    abrirDetalhamento();
    expect(screen.getByLabelText('Ações')).toHaveValue('Falar sobre o orçamento na próxima visita');
    abrirRevisao();
    enviarFormulario();
    await abrirHistoricoEnviado();
    expect(await screen.findByText(/Relatório enviado/)).toBeVisible();

    const [, post] = mock.fetch.mock.calls.find(([, options]) => options.method === 'POST')!;
    expect(JSON.parse(post.body)).toMatchObject({
      nome_cliente: 'Oficina Diesel no relatório', cnpj: '12.ABC.345/01DE-35', cidade: 'Uberlândia - MG',
      avaliacoes: { Atendimento: ['', 'Falar sobre o orçamento na próxima visita', ''] },
    });
    expect(JSON.parse(post.body).bairro).toBe('Centro');
    fireEvent.mouseDown(screen.getByRole('tab', { name: 'Novo relatório' }), { button: 0, ctrlKey: false });
    expect(screen.getByLabelText('Nome do cliente')).toHaveValue('');
  });

  it('formata o CNPJ durante a digitação e ao colar um CNPJ alfanumérico', () => {
    renderPage();
    const campo = screen.getByLabelText<HTMLInputElement>('CNPJ');

    fireEvent.change(campo, { target: { value: '012' } });
    expect(campo).toHaveValue('01.2');
    fireEvent.change(campo, { target: { value: '012345670001890' } });
    expect(campo).toHaveValue('01.234.567/0001-89');
    fireEvent.change(campo, { target: { value: ' 12abc34501de67 ' } });
    expect(campo).toHaveValue('12.ABC.345/01DE-67');

    fireEvent.input(campo, {
      inputType: 'deleteContentForward',
      target: { value: '12ABC.345/01DE-67', selectionStart: 2, selectionEnd: 2 },
    });
    expect(campo).toHaveValue('12.ABC.345/01DE-67');
    expect(campo.selectionStart).toBe(3);
  });

  it('consulta o CEP e envia os dados de endereço com o relatório', async () => {
    const responderRelatorios = mock.fetch.getMockImplementation()!;
    mock.fetch.mockImplementation(async (url, init) => String(url).includes('viacep.com.br')
      ? Response.json({ logradouro: 'Praça da Sé', bairro: 'Sé', localidade: 'São Paulo', uf: 'SP' })
      : responderRelatorios(url, init));
    renderPage();
    fireEvent.change(screen.getByLabelText('Nome do cliente'), { target: { value: 'Oficina Central' } });
    fireEvent.change(screen.getByLabelText('CEP'), { target: { value: '01001000' } });
    expect(screen.getByLabelText('CEP')).toHaveValue('01001-000');
    await waitFor(() => expect(screen.getByLabelText('Bairro')).toHaveValue('Sé'));
    expect(screen.getByLabelText('Logradouro')).toHaveValue('Praça da Sé');
    expect(screen.getByRole('button', { name: 'Cidade' })).toHaveTextContent('São Paulo - SP');
    fireEvent.change(screen.getByLabelText('Número'), { target: { value: '10' } });
    abrirDetalhamento();
    abrirRevisao();
    enviarFormulario();
    await abrirHistoricoEnviado();
    const [, post] = mock.fetch.mock.calls.find(([, init]) => init?.method === 'POST')!;
    expect(JSON.parse(post.body)).toEqual(expect.objectContaining({
      cep: '01001-000', logradouro: 'Praça da Sé', bairro: 'Sé', numero: '10', cidade: 'São Paulo - SP',
    }));
  });

  it('permite preencher o endereço quando o CEP não é encontrado', async () => {
    mock.fetch.mockResolvedValue(Response.json({ erro: true }));
    renderPage();
    fireEvent.change(screen.getByLabelText('CEP'), { target: { value: '99999999' } });
    expect(await screen.findByText(/CEP não encontrado/)).toBeVisible();
    fireEvent.change(screen.getByLabelText('Logradouro'), { target: { value: 'Rua informada' } });
    fireEvent.change(screen.getByLabelText('Bairro'), { target: { value: 'Centro' } });
    expect(screen.getByLabelText('Logradouro')).toHaveValue('Rua informada');
    expect(screen.getByLabelText('Bairro')).toHaveValue('Centro');
  });

  it('exige oito dígitos quando o CEP é informado', () => {
    renderPage();
    fireEvent.change(screen.getByLabelText('Nome do cliente'), { target: { value: 'Oficina Central' } });
    fireEvent.change(screen.getByLabelText('CEP'), { target: { value: '12345' } });
    abrirDetalhamento();
    expect(screen.getByText('Informe os 8 dígitos do CEP.')).toBeVisible();
    expect(screen.getByLabelText('CEP')).toHaveAttribute('aria-invalid', 'true');
  });

  it('busca cidades sem acento, diferencia estados e salva o município com a UF escolhida', async () => {
    await import('./municipios-ibge.json');
    renderPage();
    fireEvent.change(screen.getByLabelText('Nome do cliente'), { target: { value: 'Oficina Central' } });
    const campo = screen.getByRole('button', { name: 'Cidade' });
    fireEvent.click(campo);
    expect(campo).toHaveAttribute('aria-expanded', 'true');
    const busca = screen.getByRole('combobox', { name: 'Buscar cidade ou UF' });
    expect(await screen.findByRole('option', { name: 'Abadia de Goiás - GO' })).toBeVisible();

    fireEvent.change(busca, { target: { value: 'uberlandia mg' } });
    expect(await screen.findByRole('option', { name: 'Uberlândia - MG' })).toBeVisible();
    fireEvent.change(busca, { target: { value: 'Santa Luzia' } });
    expect(screen.getByRole('option', { name: 'Santa Luzia - BA' })).toBeVisible();
    expect(screen.getByRole('option', { name: 'Santa Luzia - MG' })).toBeVisible();
    fireEvent.change(busca, { target: { value: 'Santa Luzia BA' } });
    expect(screen.queryByRole('option', { name: 'Santa Luzia - MG' })).not.toBeInTheDocument();
    fireEvent.keyDown(busca, { key: 'Enter' });
    expect(campo).toHaveTextContent('Santa Luzia - BA');
    expect(campo).toHaveAttribute('aria-expanded', 'false');

    mock.fetch.mockImplementation(async (_url, init) => {
      if (init.method === 'POST') return Response.json({ id: '2' }, { status: 201 });
      return Response.json({ total: 1, relatorios: [{
        id: '2', nome_cliente: 'Oficina Central', data_visita: '2026-11-25', cidade: 'Santa Luzia - BA', avaliacoes: {},
      }] });
    });
    abrirDetalhamento();
    abrirRevisao();
    enviarFormulario();
    await abrirHistoricoEnviado();
    expect(await screen.findByText('25/11/2026 · Santa Luzia - BA')).toBeVisible();
    const [, post] = mock.fetch.mock.calls.find(([, init]) => init.method === 'POST')!;
    expect(JSON.parse(post.body)).toMatchObject({ cidade: 'Santa Luzia - BA' });
  });

  it('permite informar e limpar uma cidade fora do catálogo', async () => {
    await import('./municipios-ibge.json');
    renderPage();
    const campo = screen.getByRole('button', { name: 'Cidade' });
    fireEvent.click(campo);
    const busca = screen.getByRole('combobox', { name: 'Buscar cidade ou UF' });
    fireEvent.change(busca, { target: { value: 'Distrito Industrial Teste' } });
    fireEvent.click(await screen.findByRole('option', { name: /Usar.*Distrito Industrial Teste/ }));
    expect(campo).toHaveTextContent('Distrito Industrial Teste');

    fireEvent.click(campo);
    fireEvent.click(screen.getByRole('option', { name: 'Limpar cidade' }));
    expect(campo).toHaveTextContent('Selecionar cidade');
  });

  it('aguarda a liberação de Visitas quando a sessão não inclui a filial ativa', async () => {
    renderPage(true, [transmissao], 'chevrolet');
    expect(await screen.findByRole('alert')).toHaveTextContent('Seu acesso a Visitas precisa ser liberado.');
    expect(mock.fetch).not.toHaveBeenCalled();
  });

  it('valida os obrigatórios em cada etapa e mantém o mesmo cenário ao avançar', () => {
    renderPage();
    const formulario = screen.getByRole('form', { name: 'Novo relatório de visita' });
    const cenario = formulario.parentElement?.querySelector('.visita-percurso svg');
    expect(cenario).toBeInTheDocument();
    abrirDetalhamento();
    const nome = screen.getByLabelText('Nome do cliente');
    expect(nome).toHaveAttribute('aria-invalid', 'true');
    expect(nome).toHaveFocus();
    fireEvent.change(nome, { target: { value: 'Oficina Central' } });
    abrirDetalhamento();
    expect(formulario.parentElement?.querySelector('.visita-percurso svg')).toBe(cenario);
    const data = screen.getByLabelText('Data da visita');
    fireEvent.change(data, { target: { value: '' } });
    abrirRevisao();
    expect(data).toHaveAttribute('aria-invalid', 'true');
    expect(data).toHaveFocus();
    expect(mock.fetch).not.toHaveBeenCalled();
  });

  it('protege o rascunho ao trocar de aba e só o descarta depois da confirmação', async () => {
    renderPage();
    const tab = screen.getByRole('tab', { name: 'Meus relatórios' });
    fireEvent.change(screen.getByLabelText('Nome do cliente'), { target: { value: 'Rascunho em edição' } });

    const saida = new Event('beforeunload', { cancelable: true });
    expect(window.dispatchEvent(saida)).toBe(false);
    fireEvent.mouseDown(tab, { button: 0, ctrlKey: false });
    const aviso = screen.getByRole('alertdialog', { name: 'Descartar o relatório?' });
    fireEvent.click(within(aviso).getByRole('button', { name: 'Continuar editando' }));
    expect(screen.getByLabelText('Nome do cliente')).toHaveValue('Rascunho em edição');
    fireEvent.mouseDown(tab, { button: 0, ctrlKey: false });
    fireEvent.click(screen.getByRole('button', { name: 'Descartar e sair' }));
    expect(await screen.findByText('Oficina Central')).toBeVisible();
    expect(window.dispatchEvent(new Event('beforeunload', { cancelable: true }))).toBe(true);
    fireEvent.mouseDown(screen.getByRole('tab', { name: 'Novo relatório' }), { button: 0, ctrlKey: false });
    expect(screen.getByLabelText('Nome do cliente')).toHaveValue('');
  });

  it('realiza um único envio e aguarda a resposta antes de apresentar a confirmação', async () => {
    let concluir!: (resposta: Response) => void;
    mock.fetch.mockReturnValueOnce(new Promise(resolve => { concluir = resolve; }));
    renderPage();
    fireEvent.change(screen.getByLabelText('Nome do cliente'), { target: { value: 'Oficina Central' } });
    abrirDetalhamento();
    abrirRevisao();
    const formulario = screen.getByRole('form', { name: 'Novo relatório de visita' });
    enviarFormulario();
    fireEvent.submit(formulario);
    expect(await screen.findByRole('button', { name: 'Registrando…' })).toBeDisabled();
    expect(screen.getByRole('tab', { name: 'Oficinas' })).toBeDisabled();
    expect(screen.queryByRole('heading', { name: 'Visita registrada' })).not.toBeInTheDocument();
    expect(mock.fetch).toHaveBeenCalledTimes(1);
    concluir(Response.json({ id: '1' }, { status: 201 }));
    expect(await screen.findByRole('heading', { name: 'Visita registrada' })).toBeVisible();
    fireEvent.click(screen.getByRole('button', { name: 'Registrar outra visita' }));
    expect(screen.getByLabelText('Nome do cliente')).toHaveValue('');
  });

  it('pede confirmação antes de excluir um relatório e atualiza o histórico', async () => {
    let excluido = false;
    mock.fetch.mockImplementation(async (_url, init) => {
      if (init?.method === 'DELETE') {
        excluido = true;
        return new Response(null, { status: 204 });
      }
      return Response.json({ total: excluido ? 0 : 1, relatorios: excluido ? [] : [{
        id: '1', nome_cliente: 'Oficina Central', data_visita: '2026-11-23', cidade: 'Uberlândia', avaliacoes: {},
      }] });
    });
    renderPage();
    fireEvent.mouseDown(screen.getByRole('tab', { name: 'Meus relatórios' }), { button: 0, ctrlKey: false });
    fireEvent.click(await screen.findByText('Oficina Central'));
    fireEvent.click(screen.getByRole('button', { name: 'Excluir relatório de Oficina Central' }));
    expect(screen.getByRole('alertdialog')).toHaveTextContent('Oficina Central');
    fireEvent.click(screen.getByRole('button', { name: 'Cancelar' }));
    expect(mock.fetch.mock.calls.some(([, init]) => init?.method === 'DELETE')).toBe(false);
    fireEvent.click(screen.getByRole('button', { name: 'Excluir relatório de Oficina Central' }));
    fireEvent.click(screen.getByRole('button', { name: 'Confirmar exclusão' }));
    expect(await screen.findByText('Nenhum relatório encontrado')).toBeVisible();
    expect(mock.fetch.mock.calls.some(([url, init]) => url === '/operacional/visitas/relatorios/1' && init?.method === 'DELETE')).toBe(true);
    fireEvent.click(screen.getByRole('button', { name: 'Criar novo relatório' }));
    expect(screen.getByRole('tab', { name: 'Novo relatório' })).toHaveAttribute('aria-selected', 'true');
  });

  it('mantém a exclusão indisponível na visualização gerencial', async () => {
    renderPage(true);
    fireEvent.click(await screen.findByText('Oficina Central'));
    expect(screen.queryByRole('button', { name: /Excluir relatório/ })).not.toBeInTheDocument();
  });

  it('mantém o relatório e informa erro quando a exclusão falha', async () => {
    const responderRelatorios = mock.fetch.getMockImplementation()!;
    mock.fetch.mockImplementation(async (url, init) => init?.method === 'DELETE'
      ? Response.json({ detail: 'Não foi possível excluir o relatório.' }, { status: 503 })
      : responderRelatorios(url, init));
    renderPage();
    fireEvent.mouseDown(screen.getByRole('tab', { name: 'Meus relatórios' }), { button: 0, ctrlKey: false });
    fireEvent.click(await screen.findByText('Oficina Central'));
    fireEvent.click(screen.getByRole('button', { name: 'Excluir relatório de Oficina Central' }));
    fireEvent.click(screen.getByRole('button', { name: 'Confirmar exclusão' }));
    expect(await screen.findByRole('alert')).toHaveTextContent('Não foi possível excluir o relatório.');
    fireEvent.click(screen.getByRole('button', { name: 'Cancelar' }));
    expect(screen.getByText('Oficina Central')).toBeVisible();
  });

  it('atualiza Meus relatórios pelo botão ao lado dos filtros e mantém o filtro aplicado', async () => {
    renderPage();
    fireEvent.mouseDown(screen.getByRole('tab', { name: 'Meus relatórios' }), { button: 0, ctrlKey: false });
    expect(await screen.findByText('Oficina Central')).toBeVisible();

    const filtros = screen.getByRole('button', { name: 'Filtros' });
    const atualizar = screen.getByRole('button', { name: 'Atualizar relatórios' });
    expect(filtros.nextElementSibling).toBe(atualizar);
    expect(screen.getByRole('tablist', { name: 'Área do visitador' }).closest('.workspace-toolbar')).toContainElement(filtros);

    fireEvent.click(filtros);
    fireEvent.change(screen.getByRole('searchbox', { name: 'Cliente' }), { target: { value: 'Central' } });
    fireEvent.click(screen.getByRole('button', { name: 'Aplicar' }));
    await waitFor(() => expect(atualizar).toBeEnabled());
    const [consultaFiltrada] = mock.fetch.mock.lastCall!;
    expect(consultaFiltrada).toContain('escopo=meus');
    expect(consultaFiltrada).toContain('cliente=Central');

    mock.fetch.mockResolvedValueOnce(Response.json({ total: 1, relatorios: [{
      id: '2', nome_cliente: 'Oficina Central Peças', data_visita: '2026-11-23', avaliacoes: {},
    }] }));
    fireEvent.click(atualizar);

    expect(await screen.findByText('Oficina Central Peças')).toBeVisible();
    expect(mock.fetch.mock.lastCall?.[0]).toBe(consultaFiltrada);
    expect(filtros).toHaveAttribute('aria-expanded', 'true');
  });

  it('preserva o formulário quando o envio falha', async () => {
    mock.fetch.mockRejectedValueOnce(new Error('Não foi possível enviar o relatório.'));
    renderPage();
    fireEvent.change(screen.getByLabelText('Nome do cliente'), { target: { value: 'Oficina Central' } });
    abrirDetalhamento();
    abrirRevisao();
    enviarFormulario();
    expect(await screen.findByRole('alert')).toHaveTextContent('Não foi possível enviar');
    fireEvent.click(screen.getByRole('button', { name: 'Editar cliente' }));
    expect(screen.getByLabelText('Nome do cliente')).toHaveValue('Oficina Central');
  });

  it('consulta os relatórios e mostra a autoria no Comercial sem liberar o formulário', async () => {
    renderPage(true);
    expect(await screen.findByText(/Visitador da equipe/)).toBeVisible();
    fireEvent.click(screen.getByText('Oficina Central'));
    expect(screen.getByText('01.234.567/0001-89')).toBeVisible();
    expect(screen.queryByRole('button', { name: 'Enviar relatório' })).not.toBeInTheDocument();
    const query = new URL(mock.fetch.mock.calls[0][0], 'http://localhost').searchParams;
    expect(query.get('escopo')).toBe('gerencia');
    expect(query.get('filial_id')).toBe('chevrolet');
    expect(query.get('cod_empresa_bi')).toBe('10041');
    expect(query.has('visitador_id')).toBe(false);
  });

  it('expande os filtros, aplica o cliente e volta à lista completa ao limpar', async () => {
    renderPage(true);
    const botao = screen.getByRole('button', { name: 'Filtros' });
    expect(botao).toHaveAttribute('aria-expanded', 'false');
    fireEvent.click(botao);
    expect(botao).toHaveAttribute('aria-expanded', 'true');
    fireEvent.change(screen.getByRole('searchbox', { name: 'Cliente' }), { target: { value: 'Central' } });
    fireEvent.click(screen.getByRole('button', { name: 'Aplicar' }));
    await waitFor(() => expect(mock.fetch.mock.calls.some(([url]) => url.includes('cliente=Central'))).toBe(true));
    expect(botao).toHaveAttribute('data-filtros-ativos', 'true');
    fireEvent.reset(screen.getByRole('button', { name: 'Limpar' }).closest('form')!);
    expect(botao).not.toHaveAttribute('data-filtros-ativos');
  });
});

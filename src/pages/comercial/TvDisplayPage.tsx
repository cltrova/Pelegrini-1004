import { useEffect, useRef, useState } from 'react';
import { Navigate } from 'react-router-dom';
import { ArrowLeft, ArrowRight, Boxes, ChartNoAxesCombined, CirclePause, CirclePlay, Clock3, ListOrdered, MapPinned, Maximize, Minimize, Target, Trophy, Truck, Users, WalletCards } from 'lucide-react';
import { useAuth } from '@/contexts/AuthContext';
import { useFilialSelecionada } from '@/contexts/FilialSelecionadaContext';
import { useEmpresaAtiva } from '@/hooks/useEmpresaAtiva';
import { useUserModulePermissions } from '@/hooks/useUserModulePermissions';
import { dataLocal } from '../operacional/expedicaoDados';
import { useTvDisplayDados, type EmpresaTv } from './tvDisplayDados';
import { TvDisplayPainel } from './TvDisplayPainel';
import './tv-display.css';

const DURACAO = 15_000;
const slides = [
  { id: 'comercial', titulo: 'Resumo comercial', curto: 'Comercial', tone: 'blue', icon: ChartNoAxesCombined },
  { id: 'podio', titulo: 'Pódio do mês', curto: 'Pódio', tone: 'amber', icon: Trophy },
  { id: 'ranking', titulo: 'Ranking de vendedores', curto: 'Ranking', tone: 'blue', icon: ListOrdered },
  { id: 'metas', titulo: 'Metas e ritmo', curto: 'Metas', tone: 'cyan', icon: Target },
  { id: 'cotacoes', titulo: 'Cotações e perdas', curto: 'Cotações', tone: 'amber', icon: Clock3 },
  { id: 'carteira', titulo: 'Carteira de clientes', curto: 'Carteira', tone: 'blue', icon: Users },
  { id: 'estoque', titulo: 'Estoque', curto: 'Estoque', tone: 'cyan', icon: Boxes },
  { id: 'geografia', titulo: 'Vendas por estado', curto: 'Geografia', tone: 'blue', icon: MapPinned },
  { id: 'expedicao', titulo: 'Expedição', curto: 'Expedição', tone: 'teal', icon: Truck },
  { id: 'financeiro', titulo: 'Resumo financeiro', curto: 'Financeiro', tone: 'amber', icon: WalletCards },
] as const;

const dataCurta = new Intl.DateTimeFormat('pt-BR', { day: '2-digit', month: 'short', timeZone: 'America/Sao_Paulo' });
const dataDia = (dia: string) => dataCurta.format(new Date(dia + 'T12:00:00Z'));

function TvDisplay({ empresa, usuario, operacional, financeiro }: { empresa: EmpresaTv; usuario: string; operacional: boolean; financeiro: boolean }) {
  const chevrolet = empresa === '10041';
  const nome = chevrolet ? 'Casa do Chevrolet' : 'Casa da Transmissão';
  const roteiro = slides.filter(({ id }) => ((id !== 'estoque' && id !== 'expedicao') || operacional) && (id !== 'financeiro' || financeiro));
  const [indice, setIndice] = useState(0);
  const [rodando, setRodando] = useState(true);
  const [visivel, setVisivel] = useState(() => !document.hidden);
  const [telaCheia, setTelaCheia] = useState(false);
  const [falhaTelaCheia, setFalhaTelaCheia] = useState(false);
  const [hoje, setHoje] = useState(() => dataLocal.format(new Date()));
  const raiz = useRef<HTMLElement>(null);
  const abertura = useRef<HTMLDivElement>(null);
  const abriu = useRef(false);
  const relogioSlide = useRef({ indice: 0, restante: DURACAO });
  const posicao = indice % roteiro.length;
  const slide = roteiro[posicao];
  const dados = useTvDisplayDados(empresa, usuario, hoje, slide.id, operacional, financeiro);
  const primeiroPronto = Boolean(dados.comercial.data || dados.comercial.isError);
  const Icon = slide.icon;
  const prontoParaGirar = (indice !== 0 || primeiroPronto) &&
    (slide.id !== 'geografia' || dados.geografia.isSuccess || dados.geografia.isError);
  const tocando = rodando && visivel && prontoParaGirar;

  useEffect(() => {
    const visibilidade = () => setVisivel(!document.hidden);
    const fullscreen = () => setTelaCheia(document.fullscreenElement === raiz.current);
    document.addEventListener('visibilitychange', visibilidade);
    document.addEventListener('fullscreenchange', fullscreen);
    const relogio = window.setInterval(() => setHoje(dataLocal.format(new Date())), 30_000);
    return () => {
      window.clearInterval(relogio);
      document.removeEventListener('visibilitychange', visibilidade);
      document.removeEventListener('fullscreenchange', fullscreen);
    };
  }, []);

  useEffect(() => {
    if (relogioSlide.current.indice !== indice) relogioSlide.current = { indice, restante: DURACAO };
    if (!tocando) return;
    const relogio = relogioSlide.current;
    const inicio = performance.now();
    const timer = window.setTimeout(() => setIndice(i => i + 1), relogio.restante);
    return () => {
      window.clearTimeout(timer);
      relogio.restante = Math.max(0, relogio.restante - (performance.now() - inicio));
    };
  }, [indice, tocando]);

  useEffect(() => {
    if (abertura.current) abertura.current.scrollTop = 0;
    const abas = raiz.current?.querySelector('nav');
    const atual = abas?.querySelector('.tv-display__step[aria-current="step"]');
    if (abas && atual && abas.scrollWidth > abas.clientWidth) {
      const faixa = abas.getBoundingClientRect();
      const item = atual.getBoundingClientRect();
      if (item.left < faixa.left) abas.scrollLeft += item.left - faixa.left;
      if (item.right > faixa.right) abas.scrollLeft += item.right - faixa.right;
    }
  }, [posicao]);

  useEffect(() => {
    const atalhos = (event: KeyboardEvent) => {
      if (event.altKey || event.ctrlKey || event.metaKey || event.repeat ||
          (event.target instanceof Element && event.target.closest('input,select,textarea,[contenteditable="true"]'))) return;
      if (event.key === 'ArrowRight' || event.key === 'ArrowLeft') {
        event.preventDefault();
        setIndice(i => i + (event.key === 'ArrowRight' ? 1 : roteiro.length - 1));
      }
      const controle = event.target instanceof Element ? event.target.closest('button,a') : null;
      if ((event.code === 'Space' || event.key === ' ') && (!controle || controle.hasAttribute('data-tv-pause'))) {
        event.preventDefault();
        setRodando(r => !r);
      }
    };
    window.addEventListener('keydown', atalhos);
    return () => window.removeEventListener('keydown', atalhos);
  }, [roteiro.length]);

  useEffect(() => {
    if (!primeiroPronto || abriu.current || !abertura.current ||
        window.matchMedia('(prefers-reduced-motion: reduce)').matches) return;
    let cancelado = false;
    let cancelar: (() => void) | undefined;
    const alvo = abertura.current;
    void Promise.all([import('../../lib/tv-reveal/ui-generation.js'), document.fonts.ready])
      .then(([{ generate }]) => {
        if (cancelado || !alvo.isConnected) return;
        abriu.current = true;
        const animacao = generate(alvo, { mode: 'skeleton', duration: 1_350 });
        cancelar = () => animacao.cancel();
      }).catch(() => { /* A apresentação está disponível sem a revelação. */ });
    return () => { cancelado = true; cancelar?.(); };
  }, [primeiroPronto]);

  async function alternarTelaCheia() {
    setFalhaTelaCheia(false);
    try {
      if (document.fullscreenElement === raiz.current) await document.exitFullscreen();
      else if (raiz.current) await raiz.current.requestFullscreen();
    } catch {
      setFalhaTelaCheia(true);
    }
  }

  const periodo = slide.id === 'estoque' ? 'Posição atual · giro de 3 meses' :
    slide.id === 'financeiro' ? 'Posição em ' + dataDia(hoje) :
    slide.id === 'expedicao' ? 'Hoje · ' + dataDia(hoje) :
    'Mês até ' + dataDia(hoje);

  return <section ref={raiz} className="tv-display" data-tone={slide.tone} data-empresa={empresa} aria-label={'TV Display · ' + nome}>
    <header className="tv-display__top">
      <div className="tv-display__brand"><img alt="" src={chevrolet ? '/brand/casa-chevrolet.png' : '/brand/casa-transmissao.png'} onError={event => { event.currentTarget.hidden = true; }} />
        <span>{nome}</span><span className="tv-display__brand-divider">TV Display</span></div>
      {document.fullscreenEnabled && <button className="tv-display__control" type="button"
        onClick={() => void alternarTelaCheia()} aria-label={telaCheia ? 'Sair da tela cheia' : 'Tela cheia'}
        title={telaCheia ? 'Sair da tela cheia' : 'Tela cheia'}>{telaCheia ? <Minimize /> : <Maximize />}</button>}
    </header>
    {falhaTelaCheia && <p className="tv-display__notice" role="status">Tela cheia indisponível neste navegador.</p>}
    <div className="tv-display__reveal" ref={abertura}>
      <article className="tv-display__slide" key={indice} aria-labelledby="tv-display-titulo">
        <div className="tv-display__title"><span aria-hidden="true"><Icon /></span>
          <div><h1 id="tv-display-titulo">{slide.titulo}</h1><p>{periodo}</p></div></div>
        <TvDisplayPainel slide={slide.id} dados={dados} hoje={hoje} tocando={tocando} />
      </article>
    </div>
    <footer className="tv-display__footer">
      <nav aria-label="Telas da apresentação">
        {roteiro.map(({ id, curto }, index) => <button type="button" className="tv-display__step" key={id}
          aria-current={index === posicao ? 'step' : undefined}
          onClick={() => setIndice(i => i + ((index - posicao + roteiro.length) % roteiro.length))}>
          <span aria-hidden="true">{index === posicao && <i key={indice} data-playing={tocando} />}</span>
          {curto}
        </button>)}
      </nav>
      <div className="tv-display__controls">
        <button type="button" className="tv-display__control" aria-label="Tela anterior" aria-keyshortcuts="ArrowLeft" onClick={() => setIndice(i => i + roteiro.length - 1)}><ArrowLeft /></button>
        <button type="button" className="tv-display__control" aria-label={rodando ? 'Pausar' : 'Retomar'} aria-keyshortcuts="Space" data-tv-pause onClick={() => setRodando(r => !r)}>{rodando ? <CirclePause /> : <CirclePlay />}</button>
        <button type="button" className="tv-display__control" aria-label="Próxima tela" aria-keyshortcuts="ArrowRight" onClick={() => setIndice(i => i + 1)}><ArrowRight /></button>
      </div>
    </footer>
  </section>;
}

export default function TvDisplayPage() {
  const { user, isMaster, isGerencial, isLoading: authLoading } = useAuth();
  const { codEmpresaAtiva } = useEmpresaAtiva();
  const { filialAtiva, carregandoFilial } = useFilialSelecionada();
  const { canAccessOperacional, canAccessResumo, isLoading } = useUserModulePermissions();
  if (authLoading || carregandoFilial || (!isMaster && isLoading)) return null;
  const empresa = filialAtiva === 'chevrolet' && (codEmpresaAtiva === '1004' || codEmpresaAtiva === '10041') ? '10041' :
    filialAtiva === 'transmissao' && codEmpresaAtiva === '1004' ? '1004' : undefined;
  if (!user || !(isMaster || isGerencial) || !empresa) {
    return <Navigate to="/comercial/dashboard" replace />;
  }
  return <TvDisplay key={user.id + ':' + empresa} empresa={empresa} usuario={user.id} operacional={canAccessOperacional} financeiro={canAccessResumo} />;
}

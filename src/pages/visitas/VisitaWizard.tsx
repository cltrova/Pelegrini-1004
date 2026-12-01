import { useEffect, useRef, useState, type ChangeEvent, type FormEvent } from 'react';
import { flushSync } from 'react-dom';
import { useMutation } from '@tanstack/react-query';
import { ArrowLeft, ArrowRight, Check, CheckCircle2, ClipboardCheck, LoaderCircle, Search } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle, DialogTrigger } from '@/components/ui/dialog';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Textarea } from '@/components/ui/textarea';
import { formatCalendarDate, formatCnpjDisplay } from '@/utils/formatters';
import { CidadeVisitaCampo } from './CidadeVisitaCampo';
import { OficinasVisitas } from './OficinasVisitas';
import { VisitaPercurso } from './VisitaPercurso';
import { buscarOficinas, enviarVisita, type DadosOficina } from './visitasApi';
import {
  camposAvaliacao, criarRascunhoVisita, formatarCampoCnpj, itensVisita, normalizarRascunho,
  type EstadoRascunho, type EtapaVisita, type FilialVisita, type ItemVisita, type RascunhoVisita,
} from './visitaFormulario';
import './visita-wizard.css';

const etapas = [
  { numero: 1, nome: 'Identificação', titulo: 'Identificação do cliente' },
  { numero: 2, nome: 'Detalhamento', titulo: 'Detalhamento da visita' },
  { numero: 3, nome: 'Revisão', titulo: 'Revisão e confirmação' },
] as const;

const camposComplementares = [
  ['segmento', 'Segmento'],
  ['diesel', 'Diesel'],
  ['responsaveis_compras', 'Responsáveis por compras'],
  ['funcao', 'Função'],
] as const;

type CampoTexto = Exclude<keyof RascunhoVisita, 'avaliacoes' | 'cidade'>;
type CampoObrigatorio = 'nome_cliente' | 'data_visita' | 'cep';
type ErroCampo = { campo: CampoObrigatorio; mensagem: string };

function CampoVisita({ campo, label, value, onChange, required, erro }: {
  campo: CampoTexto;
  label: string;
  value: string;
  onChange: (event: ChangeEvent<HTMLInputElement>) => void;
  required?: boolean;
  erro?: ErroCampo | null;
}) {
  const id = 'visita-' + campo;
  const invalido = erro?.campo === campo;
  const preenchido = campo === 'cnpj' ? value.replace(/[./-]/g, '').length === 14 : Boolean(value.trim());
  return (
    <div className="visita-wizard__campo" data-campo={campo}>
      <Label htmlFor={id} data-obrigatorio={required || undefined}>
        {label}
        {preenchido && !invalido && <Check className="visita-wizard__preenchido" size={14} aria-hidden="true" />}
      </Label>
      <Input id={id} name={campo} value={value} onChange={onChange} required={required}
        type={campo === 'data_visita' ? 'date' : 'text'}
        maxLength={campo === 'cnpj' ? 24 : campo === 'cep' ? 9 : 200}
        inputMode={campo === 'cep' ? 'numeric' : undefined}
        autoCapitalize={campo === 'cnpj' ? 'characters' : undefined}
        autoComplete="off"
        placeholder={campo === 'cnpj' ? '00.000.000/0000-00' : undefined}
        aria-invalid={invalido || undefined} aria-describedby={invalido ? id + '-erro' : undefined} />
      {invalido && <p id={id + '-erro'} className="visita-wizard__erro" role="alert">{erro.mensagem}</p>}
    </div>
  );
}

function ResumoVisita({ dados, visitador, editar, enviando }: {
  dados: RascunhoVisita;
  visitador: string;
  editar: (etapa: EtapaVisita) => void;
  enviando: boolean;
}) {
  const identificacao = [
    ['Nome do cliente', dados.nome_cliente], ['CNPJ', dados.cnpj], ['CEP', dados.cep],
    ['Logradouro', dados.logradouro], ['Número', dados.numero], ['Complemento', dados.complemento],
    ['Bairro', dados.bairro], ['Cidade', dados.cidade],
    ...camposComplementares.map(([campo, label]) => [label, dados[campo]]),
  ];
  const avaliados = itensVisita.filter(item => dados.avaliacoes[item].some(Boolean));
  return (
    <div className="visita-wizard__resumo">
      <section aria-label="Resumo da identificação">
        <div className="visita-wizard__resumo-titulo"><h3>Cliente</h3>
          <Button type="button" variant="ghost" size="sm" disabled={enviando} onClick={() => editar(1)}>Editar cliente</Button>
        </div>
        <dl>{identificacao.filter(([, valor]) => valor).map(([label, valor]) => (
          <div key={label}><dt>{label}</dt><dd>{valor}</dd></div>
        ))}</dl>
      </section>
      <section aria-label="Resumo do detalhamento">
        <div className="visita-wizard__resumo-titulo"><h3>Visita</h3>
          <Button type="button" variant="ghost" size="sm" disabled={enviando} onClick={() => editar(2)}>Editar visita</Button>
        </div>
        <dl>
          <div><dt>Data da visita</dt><dd>{formatCalendarDate(dados.data_visita)}</dd></div>
          {visitador && <div><dt>Visitador</dt><dd>{visitador}</dd></div>}
        </dl>
        {avaliados.map(item => (
          <details key={item} className="visita-wizard__resumo-item">
            <summary>{item}</summary>
            <dl>{dados.avaliacoes[item].map((valor, indice) => valor && (
              <div key={camposAvaliacao[indice]}><dt>{camposAvaliacao[indice]}</dt><dd>{valor}</dd></div>
            ))}</dl>
          </details>
        ))}
      </section>
    </div>
  );
}

export function VisitaWizard({ filial, usuario, visitador, oficina, onRascunho, onRegistrada, onHistorico }: {
  filial: FilialVisita;
  usuario: string;
  visitador: string;
  oficina: DadosOficina | null;
  onRascunho: (estado: EstadoRascunho) => void;
  onRegistrada: () => void;
  onHistorico: () => void;
}) {
  const [base, setBase] = useState(criarRascunhoVisita);
  const [dados, setDados] = useState(() => oficina ? criarRascunhoVisita(oficina) : base);
  const [etapa, setEtapa] = useState<EtapaVisita>(1);
  const [item, setItem] = useState<ItemVisita>('Atendimento');
  const [buscaAberta, setBuscaAberta] = useState(false);
  const [acoesBusca, setAcoesBusca] = useState<HTMLDivElement | null>(null);
  const [erro, setErro] = useState<ErroCampo | null>(null);
  const [confirmado, setConfirmado] = useState(false);
  const [direcao, setDirecao] = useState<'avanco' | 'volta'>('avanco');
  const [estadoCep, setEstadoCep] = useState<'ocioso' | 'buscando' | 'nao-encontrado' | 'erro'>('ocioso');
  const ultimoEndereco = useRef<Partial<RascunhoVisita>>({});
  const dadosAtuais = useRef(dados);
  dadosAtuais.current = dados;
  const titulo = useRef<HTMLHeadingElement>(null);
  const buscaDialog = useRef<HTMLDivElement>(null);
  const foco = useRef<CampoObrigatorio | 'titulo' | null>(null);
  const bloqueioEnvio = useRef(false);
  const transicao = useRef<{ skipTransition: () => void } | null>(null);
  const topoEtapa = etapas[etapa - 1];

  const mutation = useMutation({
    retry: false,
    mutationFn: (rascunho: RascunhoVisita) => enviarVisita({ ...filial, ...rascunho }),
    onSuccess: () => {
      foco.current = 'titulo';
      setConfirmado(true);
      onRascunho('limpo');
      onRegistrada();
    },
    onError: () => { bloqueioEnvio.current = false; },
  });

  const editado = dados.data_visita !== base.data_visita || Boolean(
    dados.nome_cliente.trim() || dados.cnpj || dados.cidade.trim() || dados.cep || dados.logradouro.trim() ||
    dados.numero.trim() || dados.complemento.trim() || dados.bairro.trim() ||
    camposComplementares.some(([campo]) => dados[campo].trim()) ||
    itensVisita.some(categoria => dados.avaliacoes[categoria].some(texto => texto.trim()))
  );
  useEffect(() => {
    const estado = confirmado ? 'limpo' : mutation.isPending ? 'enviando' : editado ? 'editado' : 'limpo';
    onRascunho(estado);
  }, [confirmado, editado, mutation.isPending, onRascunho]);

  useEffect(() => {
    const cep = dados.cep.replace(/\D/g, '');
    if (cep.length !== 8) {
      setEstadoCep('ocioso');
      return;
    }
    const controlador = new AbortController();
    const anterior = dadosAtuais.current;
    setEstadoCep('buscando');
    let timeout = 0;
    const timer = window.setTimeout(async () => {
      timeout = window.setTimeout(() => {
        controlador.abort();
        setEstadoCep('erro');
      }, 8000);
      try {
        const resposta = await fetch(`https://viacep.com.br/ws/${cep}/json/`, { signal: controlador.signal });
        if (!resposta.ok) throw new Error('Consulta indisponível');
        const endereco = await resposta.json();
        if (controlador.signal.aborted) return;
        if (endereco.erro || typeof endereco.localidade !== 'string' || typeof endereco.uf !== 'string') {
          setEstadoCep('nao-encontrado');
          return;
        }
        const preenchido = {
          logradouro: typeof endereco.logradouro === 'string' ? endereco.logradouro : '',
          bairro: typeof endereco.bairro === 'string' ? endereco.bairro : '',
          cidade: `${endereco.localidade} - ${endereco.uf}`,
        };
        setDados(atual => {
          const proximo = { ...atual };
          for (const campo of ['logradouro', 'bairro', 'cidade'] as const) {
            if (atual[campo] === anterior[campo] && preenchido[campo]) proximo[campo] = preenchido[campo];
          }
          ultimoEndereco.current = preenchido;
          return proximo;
        });
        setEstadoCep('ocioso');
      } catch {
        if (!controlador.signal.aborted) setEstadoCep('erro');
      } finally {
        window.clearTimeout(timeout);
      }
    }, 350);
    return () => { window.clearTimeout(timer); window.clearTimeout(timeout); controlador.abort(); };
  }, [dados.cep]);

  useEffect(() => {
    const destino = foco.current;
    if (!destino) return;
    const elemento = destino === 'titulo' ? titulo.current : document.getElementById('visita-' + destino);
    elemento?.focus({ preventScroll: destino === 'titulo' });
    foco.current = null;
  }, [confirmado, erro, etapa]);

  function atualizarCampo(campo: CampoTexto | 'cidade', valor: string) {
    setDados(anterior => ({ ...anterior, [campo]: valor }));
    if (erro?.campo === campo) setErro(null);
  }

  function mudarEtapa(proxima: EtapaVisita) {
    function atualizarEtapa() {
      foco.current = 'titulo';
      setErro(null);
      setDirecao(proxima < etapa ? 'volta' : 'avanco');
      setEtapa(proxima);
    }
    if (typeof document.startViewTransition !== 'function' || window.matchMedia?.('(prefers-reduced-motion: reduce)').matches) {
      atualizarEtapa();
      return;
    }
    transicao.current?.skipTransition();
    const atual = document.startViewTransition(() => flushSync(atualizarEtapa));
    transicao.current = atual;
    void atual.finished.catch(() => {}).finally(() => {
      if (transicao.current === atual) transicao.current = null;
    });
  }

  function selecionarOficina(selecionada: DadosOficina) {
    const { nome_cliente, cidade, cnpj } = selecionada;
    ultimoEndereco.current = {};
    setDados(anterior => ({ ...anterior, nome_cliente, cidade, cnpj: formatCnpjDisplay(cnpj),
      cep: '', logradouro: '', numero: '', complemento: '', bairro: selecionada.bairro ?? '' }));
    setErro(null);
    setBuscaAberta(false);
  }

  function atualizarAvaliacao(indice: number, valor: string) {
    setDados(anterior => ({
      ...anterior,
      avaliacoes: { ...anterior.avaliacoes, [item]: anterior.avaliacoes[item].map((texto, posicao) => posicao === indice ? valor : texto) },
    }));
  }

  function validar(campo: CampoObrigatorio, etapaDoCampo: EtapaVisita, valido: boolean, mensagem: string) {
    if (valido) return true;
    foco.current = campo;
    setDirecao(etapaDoCampo < etapa ? 'volta' : 'avanco');
    setEtapa(etapaDoCampo);
    setErro({ campo, mensagem });
    return false;
  }

  function continuar(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (bloqueioEnvio.current || estadoCep === 'buscando') return;

    const validados = normalizarRascunho(dados);
    if (!validar('nome_cliente', 1, Boolean(validados.nome_cliente), 'Informe o nome do cliente.')) return;
    if (!validar('cep', 1, !validados.cep || /^\d{5}-\d{3}$/.test(validados.cep), 'Informe os 8 dígitos do CEP.')) return;
    if (etapa === 1) {
      mudarEtapa(2);
      return;
    }
    if (!validar('data_visita', 2, /^\d{4}-\d{2}-\d{2}$/.test(validados.data_visita), 'Informe a data da visita.')) return;
    if (etapa === 2) {
      mudarEtapa(3);
      return;
    }

    bloqueioEnvio.current = true;
    onRascunho('enviando');
    mutation.mutate(validados);
  }

  function reiniciar() {
    bloqueioEnvio.current = false;
    const novo = criarRascunhoVisita();
    setBase(novo);
    setDados(novo);
    ultimoEndereco.current = {};
    setItem('Atendimento');
    setConfirmado(false);
    mutation.reset();
    mudarEtapa(1);
  }

  return (
    <Dialog open={buscaAberta} onOpenChange={setBuscaAberta}>
      <div className="visita-wizard" data-etapa={etapa} data-confirmado={confirmado || undefined}>
        <VisitaPercurso etapa={etapa} confirmado={confirmado} />
        <form noValidate onSubmit={continuar} aria-label="Novo relatório de visita" className="visita-wizard__cartao">
          <div className="visita-wizard__progresso">
            <nav className="visita-wizard__passos" aria-label="Etapas do registro">
              <ol>{etapas.map(({ numero, nome }) => {
                const concluida = confirmado || numero < etapa;
                return (
                  <li key={numero} data-concluida={concluida || undefined} data-atual={!confirmado && numero === etapa || undefined}>
                    <button type="button" aria-current={!confirmado && etapa === numero ? 'step' : undefined}
                      disabled={!concluida || confirmado || mutation.isPending}
                      onClick={() => mudarEtapa(numero)}>
                      <span className="visita-wizard__numero">{concluida ? <Check size={15} aria-hidden="true" /> : '0' + numero}</span>
                      <span>{nome}<span className="sr-only">{concluida ? ', concluída' : ''}</span></span>
                    </button>
                  </li>
                );
              })}</ol>
            </nav>
          </div>

          {confirmado ? (
            <div className="visita-wizard__sucesso" key="confirmacao">
              <span className="visita-wizard__sucesso-icone" aria-hidden="true"><CheckCircle2 size={34} /></span>
              <h1 ref={titulo} tabIndex={-1}>Visita registrada</h1>
              <p>O relatório de <strong>{dados.nome_cliente.trim()}</strong> já está disponível para a gerência.</p>
              <div className="visita-wizard__sucesso-acoes">
                <Button type="button" variant="outline" onClick={reiniciar}>Registrar outra visita</Button>
                <Button type="button" onClick={onHistorico}>Ver meus relatórios <ArrowRight aria-hidden="true" /></Button>
              </div>
            </div>
          ) : (
            <>
              <section className="visita-wizard__etapa" data-direcao={direcao} key={etapa} aria-labelledby="visita-etapa-titulo">
                <div className="visita-wizard__etapa-cabecalho">
                  <h1 id="visita-etapa-titulo" ref={titulo} tabIndex={-1}>{topoEtapa.titulo}</h1>
                  {etapa === 1 && (
                    <DialogTrigger asChild>
                      <Button type="button" size="sm" variant="outline"><Search aria-hidden="true" />Buscar cliente</Button>
                    </DialogTrigger>
                  )}
                  {etapa === 2 && (
                    <CampoVisita campo="data_visita" label="Data da visita" value={dados.data_visita}
                      erro={erro} required onChange={event => atualizarCampo('data_visita', event.target.value)} />
                  )}
                </div>

                {etapa === 1 && (
                  <div className="visita-wizard__cliente">
                    <CampoVisita campo="nome_cliente" label="Nome do cliente" value={dados.nome_cliente}
                      erro={erro} required onChange={event => atualizarCampo('nome_cliente', event.target.value)} />
                    <CampoVisita campo="cnpj" label="CNPJ" value={dados.cnpj}
                      onChange={event => atualizarCampo('cnpj', formatarCampoCnpj(event))} />
                    <CampoVisita campo="cep" label="CEP" value={dados.cep} erro={erro} onChange={event => {
                      const digitos = event.target.value.replace(/\D/g, '').slice(0, 8);
                      const cep = digitos.length > 5 ? `${digitos.slice(0, 5)}-${digitos.slice(5)}` : digitos;
                      if (erro?.campo === 'cep') setErro(null);
                      setDados(anterior => {
                        const proximo = { ...anterior, cep };
                        if (cep !== anterior.cep) {
                          for (const campo of ['logradouro', 'bairro', 'cidade'] as const) {
                            if (ultimoEndereco.current[campo] && anterior[campo] === ultimoEndereco.current[campo]) proximo[campo] = '';
                          }
                          ultimoEndereco.current = {};
                        }
                        return proximo;
                      });
                    }} />
                    <CampoVisita campo="logradouro" label="Logradouro" value={dados.logradouro}
                      onChange={event => atualizarCampo('logradouro', event.target.value)} />
                    <CampoVisita campo="numero" label="Número" value={dados.numero}
                      onChange={event => atualizarCampo('numero', event.target.value)} />
                    <CampoVisita campo="complemento" label="Complemento" value={dados.complemento}
                      onChange={event => atualizarCampo('complemento', event.target.value)} />
                    <CampoVisita campo="bairro" label="Bairro" value={dados.bairro}
                      onChange={event => atualizarCampo('bairro', event.target.value)} />
                    <div className="visita-wizard__campo" data-campo="cidade">
                      <Label htmlFor="cidade">Cidade{dados.cidade && <Check className="visita-wizard__preenchido" size={14} aria-hidden="true" />}</Label>
                      <CidadeVisitaCampo value={dados.cidade} onValueChange={cidade => atualizarCampo('cidade', cidade)} />
                    </div>
                    {estadoCep !== 'ocioso' && <p className="visita-wizard__cep-status" role="status">
                      {estadoCep === 'buscando' ? 'Consultando CEP…' : estadoCep === 'nao-encontrado'
                        ? 'CEP não encontrado. Confira o número ou preencha o endereço.' : 'Não foi possível consultar o CEP. Preencha o endereço.'}
                    </p>}
                    {camposComplementares.map(([campo, label]) => (
                      <CampoVisita key={campo} campo={campo} label={label} value={dados[campo]}
                        onChange={event => atualizarCampo(campo, event.target.value)} />
                    ))}
                  </div>
                )}

                {etapa === 2 && (
                  <div className="visita-wizard__avaliacoes">
                    <div className="visita-wizard__categorias" role="group" aria-label="Aspectos da visita">
                      {itensVisita.map(categoria => (
                        <button type="button" key={categoria} aria-pressed={categoria === item} onClick={() => setItem(categoria)}>
                          {categoria}
                          {dados.avaliacoes[categoria].some(texto => texto.trim()) && <Check aria-hidden="true" size={13} />}
                        </button>
                      ))}
                    </div>
                    <fieldset className="visita-wizard__textos" aria-label={item}>
                      {camposAvaliacao.map((label, indice) => {
                        const id = 'visita-avaliacao-' + indice;
                        return (
                          <div className="visita-wizard__campo" key={label}>
                            <Label htmlFor={id}>{label}</Label>
                            <Textarea id={id} value={dados.avaliacoes[item][indice]} maxLength={3000}
                              rows={indice === 0 ? 4 : 2} onChange={event => atualizarAvaliacao(indice, event.target.value)} />
                          </div>
                        );
                      })}
                    </fieldset>
                  </div>
                )}

                {etapa === 3 && <ResumoVisita dados={normalizarRascunho(dados)} visitador={visitador}
                  editar={mudarEtapa} enviando={mutation.isPending} />}
              </section>
              {etapa === 3 && mutation.error && <p className="visita-wizard__erro" role="alert">{mutation.error.message}</p>}

              <footer className="visita-wizard__rodape">
                {etapa === 1 ? (
                  <span className="visita-wizard__visitador">{visitador && <>Visitador <strong>{visitador}</strong></>}</span>
                ) : (
                  <Button type="button" variant="ghost" disabled={mutation.isPending}
                    onClick={() => mudarEtapa(etapa === 3 ? 2 : 1)}><ArrowLeft aria-hidden="true" />Voltar</Button>
                )}
                <Button type="submit" className="visita-wizard__continuar" disabled={mutation.isPending || estadoCep === 'buscando'}
                  aria-busy={mutation.isPending || undefined}>
                  {mutation.isPending ? <><LoaderCircle className="motion-safe:animate-spin" aria-hidden="true" />Registrando…</>
                    : etapa === 3 ? <>Registrar visita <ClipboardCheck aria-hidden="true" /></>
                    : etapa === 2 ? <>Revisar visita <ArrowRight aria-hidden="true" /></>
                    : <>Continuar <ArrowRight aria-hidden="true" /></>}
                </Button>
              </footer>
            </>
          )}
        </form>
      </div>

      <DialogContent ref={buscaDialog} className="visita-wizard__busca"
        onOpenAutoFocus={event => {
          const input = buscaDialog.current?.querySelector('input[type="search"]') as HTMLInputElement | null | undefined;
          if (input) { event.preventDefault(); input.focus(); }
        }}>
        <DialogHeader className="visita-wizard__busca-titulo">
          <DialogTitle>Buscar cliente</DialogTitle>
          <DialogDescription>Consulte por nome ou CNPJ para preencher os dados disponíveis.</DialogDescription>
          <div ref={setAcoesBusca} className="empty:hidden" />
        </DialogHeader>
        {buscaAberta && <OficinasVisitas usuario={usuario} filial={filial} carregar={buscarOficinas}
          acoesContainer={acoesBusca} onSelecionar={selecionarOficina} />}
      </DialogContent>
    </Dialog>
  );
}

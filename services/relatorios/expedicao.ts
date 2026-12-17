import { readFile } from 'node:fs/promises';
import { Worker } from 'node:worker_threads';

export type EmpresaExpedicao = '1004' | '10041';
const raiz = '/var/lib/pelegrini-expedicao';

export function caminhoExpedicao(empresa: EmpresaExpedicao, arquivo: string) {
  return raiz + '/' + (empresa === '10041' ? 'chevrolet/' : '') + arquivo;
}

export async function lerExpedicao(empresa: EmpresaExpedicao) {
  const dados = JSON.parse(await readFile(caminhoExpedicao(empresa, 'fila.json'), 'utf8'));
  if (!Array.isArray(dados?.pedidos) || dados.pedidos.length > (empresa === '10041' ? 10_000 : 2500) ||
      (empresa === '10041' && dados.empresa !== empresa)) {
    throw new Error('Fila de expedição inválida');
  }
  const idade = Date.now() - Date.parse(dados.origem);
  if (!Number.isFinite(idade) || idade < 0 || idade > 24 * 60 * 60_000) {
    throw new Error('Última leitura da expedição indisponível');
  }
  return { ...dados, desatualizado: idade > 5 * 60_000 };
}

type ConsultaExpedicao = { inicio: string; fim: string; detalhe?: string; busca: string; pagina: number };

export function filtroExpedicao(params: URLSearchParams): ConsultaExpedicao | null | false {
  if ([...params.keys()].some(chave => !['cod_empresa_bi', 'inicio', 'fim', 'detalhe', 'busca', 'pagina'].includes(chave)
      || params.getAll(chave).length !== 1)) return false;
  if ([...params.keys()].every(chave => chave === 'cod_empresa_bi')) return null;
  const inicio = params.get('inicio') ?? '';
  const fim = params.get('fim') ?? '';
  const detalhe = params.get('detalhe') ?? undefined;
  const busca = params.get('busca') ?? '';
  const pagina = Number(params.get('pagina') ?? '1');
  const data = (texto: string) => /^\d{4}-\d\d-\d\d$/.test(texto) && texto >= '1753-01-01'
    && Number.isFinite(Date.parse(texto)) && new Date(texto).toISOString().slice(0, 10) === texto;
  if (!data(inicio) || !data(fim) || inicio > fim || fim > new Intl.DateTimeFormat('sv-SE', {
    timeZone: 'America/Sao_Paulo',
  }).format(new Date()) || (detalhe && detalhe.length > 130) || busca.length > 120
    || !Number.isSafeInteger(pagina) || pagina < 1 || pagina > 6000
    || (!detalhe && (params.has('busca') || params.has('pagina') || params.has('detalhe')))) return false;
  return { inicio, fim, detalhe, busca, pagina };
}

let consultasAtivas = 0;

export async function consultarExpedicao(empresa: EmpresaExpedicao, consulta: ConsultaExpedicao) {
  if (consultasAtivas >= 2) throw new Error('Expedição ocupada');
  consultasAtivas++;
  try {
    const fila = await lerExpedicao(empresa);
    const resultado = await new Promise<unknown>((resolve, reject) => {
      const worker = new Worker(new URL('./expedicao-historico.ts', import.meta.url), {
        execArgv: [],
        workerData: { fila, consulta, historico: caminhoExpedicao(empresa, 'historico.sqlite'), resumoPreparado: empresa === '10041' },
        resourceLimits: { maxOldGenerationSizeMb: 128 },
      });
      const prazo = setTimeout(() => { void worker.terminate(); reject(new Error('Expedição excedeu o prazo')); }, 9500);
      worker.once('message', ({ resultado, erro }) => {
        clearTimeout(prazo);
        if (erro) reject(new Error(erro));
        else resolve(resultado);
      });
      worker.once('error', erro => { clearTimeout(prazo); reject(erro); });
      worker.once('exit', codigo => { clearTimeout(prazo); if (codigo) reject(new Error('Expedição interrompida')); });
    });
    return { ...(resultado as Record<string, unknown>), origem: fila.origem, desatualizado: fila.desatualizado };
  } finally {
    consultasAtivas--;
  }
}

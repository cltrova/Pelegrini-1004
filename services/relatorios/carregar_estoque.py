"""Carrega uma cópia parcial e retomável; ela não é exposta ao portal."""
import argparse
from contextlib import closing
from datetime import datetime, timezone
from pathlib import Path
from time import sleep

from captura_estoque import CapturaEstoque
from change_tracking_estoque import CHAVES
from estoque_rsys import ESCOPOS, limites, movimentos
from sincronizar_produtos import conectar


DEPENDENCIAS = tuple(dict.fromkeys(('MovEstoque', 'Produtos', 'Grupos', 'Marcas', 'Empresas',
                                     'Operacoes', *CHAVES)))
PROJECAO = 'estoque-movimentos-r18-v2'


def iniciar_leitura(cursor, empresa, anterior=None, *, dependencias=DEPENDENCIAS, projecao=PROJECAO):
    observado_em = datetime.now(timezone.utc)
    cursor.execute('''SET NOCOUNT ON; SET DEADLOCK_PRIORITY LOW; SET LOCK_TIMEOUT 2000;
        SET TRANSACTION ISOLATION LEVEL SNAPSHOT; BEGIN TRANSACTION;
        SELECT DB_NAME(), SYSUTCDATETIME(), CHANGE_TRACKING_CURRENT_VERSION(),
               CONVERT(varchar(36),database_guid), CONVERT(varchar(36),recovery_fork_guid)
        FROM sys.database_recovery_status WHERE database_id=DB_ID()''')
    banco, _, versao, guid, fork = cursor.fetchone()
    if banco != ESCOPOS[empresa].banco or versao is None or not guid or not fork:
        raise ValueError('Banco ou Change Tracking de estoque indisponível')
    identidade = f'{guid}:{fork}:{projecao}'
    validar_ancora(cursor, identidade, versao, anterior, dependencias)
    return identidade, versao, observado_em


def validar_ancora(cursor, identidade, versao, anterior, dependencias):
    nomes = ','.join(f"CHANGE_TRACKING_MIN_VALID_VERSION(OBJECT_ID('dbo.{nome}'))" for nome in dependencias)
    cursor.execute('SELECT ' + nomes)
    minimos = cursor.fetchone()
    ancora = anterior['watermark'] if anterior else versao
    if (anterior and anterior['identidade'] != identidade) or any(
        minimo is None or not 0 <= minimo <= ancora <= versao for minimo in minimos
    ):
        raise ValueError('A origem ou a retenção do Change Tracking mudou durante a captura')


def carregar(empresa, diretorio, credencial, porta_tunel, *, pausa=2.0, max_lotes=None):
    if not 0.5 <= pausa <= 60 or (max_lotes is not None and not 1 <= max_lotes <= 10_000):
        raise ValueError('A pausa entre lotes deve limitar a carga no SQL Server')
    concluidos = 0
    janela = 10_000
    with closing(CapturaEstoque(diretorio, empresa)) as base:
        estado = base.estado()
        if not estado:
            with closing(conectar(credencial, empresa, timeout=20, porta_tunel=porta_tunel)) as con, closing(con.cursor()) as cur:
                identidade, versao, origem = iniciar_leitura(cur, empresa)
                intervalos = {filial: limites(cur, empresa, filial) for filial in ESCOPOS[empresa].filiais}
                cur.execute('ROLLBACK TRANSACTION')
            base.iniciar(identidade, versao, origem, intervalos)
        while True:
            estado = base.estado()
            pendentes = [(filial, inicio, fim) for filial, inicio, fim in estado['lotes'] if inicio < fim]
            if not pendentes:
                print(f'CAPTURA {empresa} CONCLUIDA: {estado["total"]} movimentos; aguardando reconciliacao.', flush=True)
                return
            filial, inicio, ultimo = pendentes[0]
            fim = min(inicio + janela, ultimo)
            with closing(conectar(credencial, empresa, timeout=30, porta_tunel=porta_tunel)) as con, closing(con.cursor()) as cur:
                iniciar_leitura(cur, empresa, estado)
                linhas = movimentos(cur, empresa, filial, inicio=inicio, fim=fim)
                cur.execute('ROLLBACK TRANSACTION')
            copiados = base.gravar_lote(filial, inicio, fim, linhas)
            print(f'CAPTURA {empresa} filial {filial}: intervalo {inicio}-{fim}, {copiados} movimentos.', flush=True)
            janela = min(50_000, janela * 2) if copiados == 0 else 10_000
            concluidos += 1
            if max_lotes is not None and concluidos >= max_lotes:
                return
            sleep(pausa)


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    escopo = parser.add_mutually_exclusive_group(required=True)
    escopo.add_argument('--empresa', choices=tuple(ESCOPOS))
    escopo.add_argument('--todas', action='store_true')
    parser.add_argument('--diretorio', type=Path, required=True)
    parser.add_argument('--credencial', type=Path, required=True)
    parser.add_argument('--porta-tunel', type=int)
    parser.add_argument('--pausa', type=float, default=2.0)
    parser.add_argument('--max-lotes', type=int)
    args = parser.parse_args()
    for empresa in ESCOPOS if args.todas else (args.empresa,):
        carregar(empresa, args.diretorio, args.credencial, args.porta_tunel,
                 pausa=args.pausa, max_lotes=args.max_lotes)


if __name__ == '__main__':
    main()

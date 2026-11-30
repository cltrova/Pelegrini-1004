"""Captura retomável, ainda não publicada, dos movimentos de estoque."""
from contextlib import closing
import csv
from datetime import datetime, timezone
from decimal import Decimal
from pathlib import Path
from tempfile import NamedTemporaryFile
from threading import Lock

import duckdb
from estoque_rsys import ESCOPOS


class CapturaEstoque:
    def __init__(self, diretorio: Path, empresa: str):
        if empresa not in ESCOPOS:
            raise ValueError('Empresa fora do escopo de estoque')
        self.empresa = empresa
        self.diretorio = diretorio
        self._escrita = Lock()
        diretorio.mkdir(parents=True, exist_ok=True, mode=0o700)
        self._db = duckdb.connect(str(diretorio / f'estoque-captura-{empresa}.duckdb'), config={
            'threads': 1, 'memory_limit': '384MB', 'max_temp_directory_size': '4GB',
        })
        self._db.execute('''
            CREATE TABLE IF NOT EXISTS movimentos (
                empresa SMALLINT NOT NULL, lancamento INTEGER NOT NULL, filial SMALLINT NOT NULL,
                produto INTEGER NOT NULL, instante TIMESTAMP NOT NULL, operacao INTEGER NOT NULL,
                tipo SMALLINT NOT NULL, quantidade DECIMAL(10,3), valor DECIMAL(11,2),
                custo DECIMAL(13,4), grupo INTEGER, PRIMARY KEY (empresa, lancamento)
            );
            CREATE TABLE IF NOT EXISTS captura (
                identidade VARCHAR NOT NULL, watermark BIGINT NOT NULL, origem TIMESTAMP NOT NULL
            );
            CREATE TABLE IF NOT EXISTS captura_lotes (
                empresa SMALLINT PRIMARY KEY, proximo BIGINT NOT NULL, fim BIGINT NOT NULL
            );
        ''')
        colunas = [row[1] for row in self._db.execute("PRAGMA table_info('movimentos')").fetchall()]
        if colunas != ['empresa', 'lancamento', 'filial', 'produto', 'instante',
                       'operacao', 'tipo', 'quantidade', 'valor', 'custo', 'grupo']:
            self._db.close()
            raise ValueError('A estrutura da captura de estoque não corresponde à projeção atual')

    def close(self):
        self._db.close()

    def estado(self):
        with closing(self._db.cursor()) as db:
            meta = db.execute('SELECT identidade, watermark, origem FROM captura').fetchone()
            if not meta:
                return None
            lotes = db.execute('SELECT empresa, proximo, fim FROM captura_lotes ORDER BY empresa').fetchall()
            total = db.execute('SELECT COUNT(*) FROM movimentos').fetchone()[0]
            return {'identidade': meta[0], 'watermark': meta[1],
                    'origem': meta[2].replace(tzinfo=timezone.utc), 'lotes': lotes, 'total': total}

    def iniciar(self, identidade, watermark, origem, intervalos):
        if (not identidade or not isinstance(watermark, int) or watermark < 0
                or not isinstance(origem, datetime) or origem.utcoffset() is None
                or set(intervalos) != set(ESCOPOS[self.empresa].filiais)):
            raise ValueError('Âncora ou filiais inválidas para a captura')
        with self._escrita, closing(self._db.cursor()) as db:
            db.begin()
            try:
                if db.execute('SELECT 1 FROM captura').fetchone():
                    raise ValueError('Captura já iniciada')
                db.execute('INSERT INTO captura VALUES (?, ?, ?)',
                           [identidade, watermark, origem.astimezone(timezone.utc).replace(tzinfo=None)])
                for filial, limites in intervalos.items():
                    inicio, ultimo = limites
                    if inicio is None and ultimo is None:
                        inicio, fim = 0, 0
                    elif (type(inicio) is int and type(ultimo) is int and
                          -2_147_483_648 <= inicio <= ultimo <= 2_147_483_647):
                        fim = ultimo + 1
                    else:
                        raise ValueError('Limites de captura inválidos')
                    db.execute('INSERT INTO captura_lotes VALUES (?, ?, ?)', [filial, inicio, fim])
                db.commit()
            except BaseException:
                db.rollback()
                raise

    def _validar_linha(self, linha, filial, inicio, fim):
        if len(linha) != 11:
            raise ValueError('Colunas de movimento inesperadas')
        empresa, lancamento, estoque, produto, instante, operacao, tipo, quantidade, valor, custo, grupo = linha
        escopo = ESCOPOS[self.empresa]
        if (int(empresa) != filial or int(estoque) not in escopo.filiais or
                not inicio <= int(lancamento) < fim or not isinstance(instante, datetime) or
                int(produto) in (8888888, 9999999) or not (
                    int(tipo) == 2 and int(operacao) in escopo.saidas or
                    int(tipo) == 1 and int(operacao) in escopo.devolucoes)):
            raise ValueError('Movimento fora do escopo da captura')
        for numero in (quantidade, valor, custo):
            if numero is not None and not Decimal(numero).is_finite():
                raise ValueError('Quantidade ou valor inválido na origem')
        return linha

    def gravar_lote(self, filial, inicio, fim, linhas):
        if filial not in ESCOPOS[self.empresa].filiais or not inicio < fim <= inicio + 50_000:
            raise ValueError('Intervalo inválido')
        with NamedTemporaryFile(mode='w', encoding='utf-8', newline='', suffix='.csv', dir=self.diretorio) as arquivo:
            writer = csv.writer(arquivo, quoting=csv.QUOTE_NOTNULL)
            quantidade = 0
            for linha in linhas:
                writer.writerow(self._validar_linha(linha, filial, inicio, fim))
                quantidade += 1
            arquivo.flush()
            with self._escrita, closing(self._db.cursor()) as db:
                db.begin()
                try:
                    anterior = db.execute('SELECT proximo, fim FROM captura_lotes WHERE empresa=?', [filial]).fetchone()
                    if not anterior or anterior[0] != inicio or fim > anterior[1]:
                        raise ValueError('A captura avançou ou o lote ultrapassou seu limite')
                    if quantidade:
                        copiados, = db.execute('COPY movimentos FROM ? (FORMAT CSV, HEADER false, AUTO_DETECT false, '
                                               'ALLOW_QUOTED_NULLS false)', [arquivo.name]).fetchone()
                        if copiados != quantidade:
                            raise ValueError('O lote gravado diverge da leitura de estoque')
                    db.execute('UPDATE captura_lotes SET proximo=? WHERE empresa=?', [fim, filial])
                    db.commit()
                except BaseException:
                    db.rollback()
                    raise
        return quantidade

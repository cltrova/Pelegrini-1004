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
            CREATE TABLE IF NOT EXISTS captura_confirmacao (reconciliada BOOLEAN NOT NULL);
            CREATE TABLE IF NOT EXISTS captura_ultimas_vendas (reconciliada BOOLEAN NOT NULL);
            CREATE TABLE IF NOT EXISTS estoque_produtos (
                produto INTEGER PRIMARY KEY, descricao VARCHAR, cod_marca VARCHAR, grupo INTEGER,
                marca VARCHAR, nome_grupo VARCHAR, elegivel BOOLEAN NOT NULL
            );
            CREATE TABLE IF NOT EXISTS estoque_saldos (
                filial SMALLINT NOT NULL, produto INTEGER NOT NULL, quantidade DECIMAL(10,3) NOT NULL,
                custo DECIMAL(13,4) NOT NULL, principais BIGINT NOT NULL,
                PRIMARY KEY (filial, produto)
            );
            CREATE TABLE IF NOT EXISTS estoque_filiais (filial SMALLINT PRIMARY KEY, nome VARCHAR);
            CREATE TABLE IF NOT EXISTS estoque_operacoes (codigo INTEGER PRIMARY KEY);
            CREATE TABLE IF NOT EXISTS captura_catalogo (
                identidade VARCHAR NOT NULL, watermark BIGINT NOT NULL, origem TIMESTAMP NOT NULL,
                ultimo INTEGER, concluido BOOLEAN NOT NULL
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
            confirmacao = db.execute('SELECT reconciliada FROM captura_confirmacao').fetchone()
            return {'identidade': meta[0], 'watermark': meta[1],
                    'origem': meta[2].replace(tzinfo=timezone.utc), 'lotes': lotes, 'total': total,
                    'reconciliada': bool(confirmacao and confirmacao[0])}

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
        if (filial not in escopo.filiais or int(empresa) != filial or int(estoque) not in escopo.filiais or
                not inicio <= int(lancamento) < fim or not isinstance(instante, datetime) or
                int(produto) in (8888888, 9999999) or not (
                    int(tipo) == 2 and (int(operacao) in escopo.saidas or int(operacao) in escopo.ultimas_vendas) or
                    int(tipo) == 1 and int(operacao) in escopo.devolucoes)):
            raise ValueError('Movimento fora do escopo da captura')
        for numero in (quantidade, valor, custo):
            if numero is not None and not Decimal(numero).is_finite():
                raise ValueError('Quantidade ou valor inválido na origem')
        return linha

    def produtos_dos_grupos(self, grupos):
        if not grupos:
            return set()
        with closing(self._db.cursor()) as db:
            return {row[0] for row in db.execute(
                '''SELECT produto FROM movimentos WHERE grupo IN (SELECT unnest(?::INTEGER[]))
                   UNION SELECT produto FROM estoque_produtos WHERE grupo IN (SELECT unnest(?::INTEGER[]))''',
                [list(grupos), list(grupos)],
            ).fetchall()}

    def estado_catalogo(self):
        with closing(self._db.cursor()) as db:
            row = db.execute('SELECT identidade, watermark, origem, ultimo, concluido FROM captura_catalogo').fetchone()
            return None if not row else {'identidade': row[0], 'watermark': row[1],
                'origem': row[2].replace(tzinfo=timezone.utc), 'ultimo': row[3], 'concluido': row[4]}

    def ultimas_vendas_completas(self):
        with closing(self._db.cursor()) as db:
            row = db.execute('SELECT reconciliada FROM captura_ultimas_vendas').fetchone()
            return bool(row and row[0])

    def iniciar_catalogo(self, identidade, watermark, origem):
        estado = self.estado()
        if (not estado or any(proximo < fim for _, proximo, fim in estado['lotes'])
                or identidade != estado['identidade'] or type(watermark) is not int
                or watermark < estado['watermark'] or not isinstance(origem, datetime)
                or origem.utcoffset() is None):
            raise ValueError('A captura de movimentos precisa estar completa e na mesma origem')
        with self._escrita, closing(self._db.cursor()) as db:
            db.begin()
            try:
                if db.execute('SELECT 1 FROM captura_catalogo').fetchone():
                    raise ValueError('O catálogo já está em captura')
                db.execute('INSERT INTO captura_catalogo VALUES (?, ?, ?, NULL, FALSE)',
                           [identidade, watermark, origem.astimezone(timezone.utc).replace(tzinfo=None)])
                db.commit()
            except BaseException:
                db.rollback()
                raise

    def _validar_saldos(self, linhas, ultimo=None):
        filiais = set(ESCOPOS[self.empresa].filiais)
        produtos = {}
        for linha in linhas:
            if len(linha) != 12:
                raise ValueError('Colunas de saldo inesperadas')
            filial, produto, descricao, marca, grupo, quantidade, custo, principais, nome_marca, nome_grupo, nome_filial, elegivel = linha
            filial, produto = int(filial), int(produto)
            if (filial not in filiais or (ultimo is not None and produto <= ultimo)
                    or produto in (8888888, 9999999) or int(principais) < 0 or elegivel not in (0, 1)
                    or any(not Decimal(valor).is_finite() for valor in (quantidade, custo))):
                raise ValueError('Saldo fora do escopo ou inválido')
            atributos = (descricao, marca, grupo, nome_marca, nome_grupo, elegivel)
            item = produtos.setdefault(produto, (atributos, set()))
            if item[0] != atributos or filial in item[1]:
                raise ValueError('Produto duplicado ou inconsistente no lote')
            item[1].add(filial)
        if any(item[1] != filiais for item in produtos.values()):
            raise ValueError('O lote não contém as filiais esperadas')
        return produtos

    @staticmethod
    def _importar_saldos(db, arquivo, quantidade):
        if not quantidade:
            return
        db.execute('''CREATE TEMP TABLE lote_saldos (filial SMALLINT, produto INTEGER, descricao VARCHAR,
            cod_marca VARCHAR, grupo INTEGER, quantidade DECIMAL(10,3), custo DECIMAL(13,4),
            principais BIGINT, marca VARCHAR, nome_grupo VARCHAR, nome_filial VARCHAR, elegivel BOOLEAN)''')
        copiados, = db.execute('COPY lote_saldos FROM ? (FORMAT CSV, HEADER false, AUTO_DETECT false, '
                               'ALLOW_QUOTED_NULLS false)', [arquivo.name]).fetchone()
        if copiados != quantidade:
            raise ValueError('O catálogo gravado diverge da origem')
        db.execute('''INSERT INTO estoque_produtos
            SELECT DISTINCT produto,descricao,cod_marca,grupo,marca,nome_grupo,elegivel FROM lote_saldos''')
        db.execute('INSERT INTO estoque_saldos SELECT filial,produto,quantidade,custo,principais FROM lote_saldos')
        db.execute('''INSERT INTO estoque_filiais SELECT DISTINCT filial,nome_filial FROM lote_saldos
            ON CONFLICT (filial) DO UPDATE SET nome=excluded.nome''')

    def gravar_saldos(self, esperado, linhas):
        if not esperado or esperado['concluido'] or len(linhas) > 1000 * len(ESCOPOS[self.empresa].filiais):
            raise ValueError('Página ou estado do catálogo inválido')
        produtos = self._validar_saldos(linhas, esperado['ultimo'])
        with NamedTemporaryFile(mode='w', encoding='utf-8', newline='', suffix='.csv', dir=self.diretorio) as arquivo:
            writer = csv.writer(arquivo, quoting=csv.QUOTE_NOTNULL)
            writer.writerows(linhas)
            arquivo.flush()
            with self._escrita, closing(self._db.cursor()) as db:
                db.begin()
                try:
                    meta = db.execute('SELECT identidade, watermark, origem, ultimo, concluido FROM captura_catalogo').fetchone()
                    if (not meta or meta[0] != esperado['identidade'] or meta[1] != esperado['watermark']
                            or meta[2].replace(tzinfo=timezone.utc) != esperado['origem']
                            or meta[3] != esperado['ultimo'] or meta[4]):
                        raise ValueError('O catálogo avançou durante a leitura')
                    if linhas:
                        self._importar_saldos(db, arquivo, len(linhas))
                        db.execute('UPDATE captura_catalogo SET ultimo=?', [max(produtos)])
                    else:
                        db.execute('UPDATE captura_catalogo SET concluido=TRUE')
                    db.commit()
                except BaseException:
                    db.rollback()
                    raise

    @staticmethod
    def _importar(db, arquivo, quantidade):
        if quantidade:
            copiados, = db.execute('COPY movimentos FROM ? (FORMAT CSV, HEADER false, AUTO_DETECT false, '
                                   'ALLOW_QUOTED_NULLS false)', [arquivo.name]).fetchone()
            if copiados != quantidade:
                raise ValueError('O lote gravado diverge da leitura de estoque')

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
                    self._importar(db, arquivo, quantidade)
                    db.execute('UPDATE captura_lotes SET proximo=? WHERE empresa=?', [fim, filial])
                    db.commit()
                except BaseException:
                    db.rollback()
                    raise
        return quantidade

    def aplicar(self, anterior, origem, watermark, produtos, chaves, linhas_produtos, linhas_chaves,
                *, catalogo=None, produtos_saldo=(), linhas_saldo=(), marcas=None, filiais=None,
                operacoes_venda=None, linhas_ultimas=None):
        if (not anterior or any(proximo < fim for _, proximo, fim in anterior['lotes'])
                or not isinstance(origem, datetime) or origem.utcoffset() is None
                or type(watermark) is not int or watermark < anterior['watermark']
                or origem <= anterior['origem'] or len(produtos) > 10_000 or len(chaves) > 10_000):
            raise ValueError('A reconciliação de estoque não tem uma âncora válida')
        produtos, chaves = set(produtos), set(chaves)
        if any(type(produto) is not int for produto in produtos) or any(
            len(chave) != 2 or chave[0] not in ESCOPOS[self.empresa].filiais or type(chave[1]) is not int
            for chave in chaves
        ):
            raise ValueError('Chaves fora do escopo de estoque')
        produtos_saldo = set(produtos_saldo)
        if catalogo:
            if (not catalogo['concluido'] or catalogo['identidade'] != anterior['identidade']
                    or catalogo['watermark'] > watermark or catalogo['origem'] >= origem
                    or len(produtos_saldo) > 10_000 or any(type(codigo) is not int for codigo in produtos_saldo)
                    or not isinstance(marcas, dict) or not isinstance(filiais, dict)
                    or set(filiais) != set(ESCOPOS[self.empresa].filiais)
                    or not isinstance(operacoes_venda, set)
                    or not operacoes_venda <= set(ESCOPOS[self.empresa].ultimas_vendas)):
                raise ValueError('O catálogo não está pronto para a reconciliação')
            if len(linhas_saldo) > 20_000 or not set(self._validar_saldos(linhas_saldo)) <= produtos_saldo:
                raise ValueError('Saldo fora dos produtos alterados')
            if linhas_ultimas is None and not self.ultimas_vendas_completas():
                raise ValueError('A captura de últimas vendas ainda não foi reconciliada')
            if linhas_ultimas is not None and (not isinstance(linhas_ultimas, list) or len(linhas_ultimas) > 50_000):
                raise ValueError('Volume de últimas vendas exige nova captura')
        elif (produtos_saldo or linhas_saldo or marcas is not None or filiais is not None
              or operacoes_venda is not None or linhas_ultimas is not None):
            raise ValueError('Não há catálogo para atualizar')
        with NamedTemporaryFile(mode='w', encoding='utf-8', newline='', suffix='.csv', dir=self.diretorio) as por_produto, \
             NamedTemporaryFile(mode='w', encoding='utf-8', newline='', suffix='.csv', dir=self.diretorio) as por_chave, \
             NamedTemporaryFile(mode='w', encoding='utf-8', newline='', suffix='.csv', dir=self.diretorio) as por_saldo, \
             NamedTemporaryFile(mode='w', encoding='utf-8', newline='', suffix='.csv', dir=self.diretorio) as por_ultima:
            csv.writer(por_saldo, quoting=csv.QUOTE_NOTNULL).writerows(linhas_saldo)
            por_saldo.flush()
            adicionais = set(ESCOPOS[self.empresa].ultimas_vendas) - set(ESCOPOS[self.empresa].saidas)
            writer = csv.writer(por_ultima, quoting=csv.QUOTE_NOTNULL)
            for linha in linhas_ultimas or ():
                self._validar_linha(linha, int(linha[0]), -2_147_483_648, 2_147_483_648)
                if int(linha[5]) not in adicionais or int(linha[6]) != 2:
                    raise ValueError('Última venda fora das operações adicionais')
                writer.writerow(linha)
            por_ultima.flush()
            quantidades = []
            for arquivo, linhas, valido in (
                (por_produto, linhas_produtos, lambda linha: int(linha[3]) in produtos),
                (por_chave, linhas_chaves, lambda linha: (int(linha[0]), int(linha[1])) in chaves),
            ):
                writer, quantidade = csv.writer(arquivo, quoting=csv.QUOTE_NOTNULL), 0
                for linha in linhas:
                    self._validar_linha(linha, int(linha[0]), -2_147_483_648, 2_147_483_648)
                    if not valido(linha):
                        raise ValueError('Movimento fora das chaves alteradas')
                    writer.writerow(linha)
                    quantidade += 1
                    if quantidade > 100_000:
                        raise ValueError('Volume de movimentos alterados exige nova captura')
                arquivo.flush()
                quantidades.append(quantidade)
            with self._escrita, closing(self._db.cursor()) as db:
                db.begin()
                try:
                    meta = db.execute('SELECT identidade, watermark, origem FROM captura').fetchone()
                    lotes = db.execute('SELECT empresa, proximo, fim FROM captura_lotes ORDER BY empresa').fetchall()
                    if (not meta or meta[0] != anterior['identidade'] or meta[1] != anterior['watermark']
                            or meta[2].replace(tzinfo=timezone.utc) != anterior['origem'] or lotes != anterior['lotes']):
                        raise ValueError('A captura avançou durante a reconciliação')
                    if catalogo:
                        cat = db.execute('SELECT identidade, watermark, origem, ultimo, concluido FROM captura_catalogo').fetchone()
                        if (not cat or cat[0] != catalogo['identidade'] or cat[1] != catalogo['watermark']
                                or cat[2].replace(tzinfo=timezone.utc) != catalogo['origem']
                                or cat[3] != catalogo['ultimo'] or not cat[4]):
                            raise ValueError('O catálogo avançou durante a reconciliação')
                        completas = db.execute('SELECT reconciliada FROM captura_ultimas_vendas').fetchone()
                        if bool(completas and completas[0]) == (linhas_ultimas is not None):
                            raise ValueError('A captura de últimas vendas avançou durante a reconciliação')
                        if linhas_ultimas is not None:
                            if adicionais:
                                db.execute('DELETE FROM movimentos WHERE tipo=2 AND operacao IN (SELECT unnest(?::INTEGER[]))',
                                           [sorted(adicionais)])
                            self._importar(db, por_ultima, len(linhas_ultimas))
                            db.execute('DELETE FROM captura_ultimas_vendas')
                            db.execute('INSERT INTO captura_ultimas_vendas VALUES (TRUE)')
                    if produtos:
                        db.execute('DELETE FROM movimentos WHERE produto IN (SELECT unnest(?::INTEGER[]))',
                                   [sorted(produtos)])
                    self._importar(db, por_produto, quantidades[0])
                    if chaves:
                        empresas, numeros = zip(*sorted(chaves), strict=True)
                        db.execute('CREATE TEMP TABLE alterados AS SELECT unnest(?)::SMALLINT empresa, '
                                   'unnest(?)::INTEGER lancamento', [list(empresas), list(numeros)])
                        db.execute('DELETE FROM movimentos USING alterados A '
                                   'WHERE movimentos.empresa=A.empresa AND movimentos.lancamento=A.lancamento')
                    self._importar(db, por_chave, quantidades[1])
                    if catalogo:
                        if produtos_saldo:
                            codigos = [sorted(produtos_saldo)]
                            db.execute('DELETE FROM estoque_saldos WHERE produto IN (SELECT unnest(?::INTEGER[]))', codigos)
                            db.execute('DELETE FROM estoque_produtos WHERE produto IN (SELECT unnest(?::INTEGER[]))', codigos)
                        self._importar_saldos(db, por_saldo, len(linhas_saldo))
                        for codigo, nome in marcas.items():
                            db.execute('UPDATE estoque_produtos SET marca=? WHERE TRIM(cod_marca)=?', [nome, codigo])
                        for filial, nome in filiais.items():
                            db.execute('''INSERT INTO estoque_filiais VALUES (?, ?)
                                ON CONFLICT (filial) DO UPDATE SET nome=excluded.nome''', [filial, nome])
                        db.execute('DELETE FROM estoque_operacoes')
                        if operacoes_venda:
                            db.execute('INSERT INTO estoque_operacoes SELECT unnest(?::INTEGER[])',
                                       [sorted(operacoes_venda)])
                        db.execute('UPDATE captura_catalogo SET watermark=?, origem=?',
                                   [watermark, origem.astimezone(timezone.utc).replace(tzinfo=None)])
                    db.execute('UPDATE captura SET watermark=?, origem=?',
                               [watermark, origem.astimezone(timezone.utc).replace(tzinfo=None)])
                    db.execute('DELETE FROM captura_confirmacao')
                    db.execute('INSERT INTO captura_confirmacao VALUES (TRUE)')
                    db.commit()
                except BaseException:
                    db.rollback()
                    raise

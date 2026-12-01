from datetime import datetime, timedelta, timezone
from pathlib import Path
import sqlite3
import tempfile
import unittest

from produtividade.consulta import consultar, FonteIndisponivel, PROJECAO, VersaoMudou
from produtividade.sincronizar import DDL


class HistoricoDeUmaFilial(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        self.addCleanup(self.tmp.cleanup)
        self.path = Path(self.tmp.name)
        self.base = sqlite3.connect(self.path/'filial-2.sqlite')
        self.addCleanup(self.base.close)
        self.base.executescript(DDL)
        self.base.execute('CREATE TABLE cobertura(ano,primeiro,ultimo)')
        dias = ('2022-01-01','2025-01-01')
        for dia in dias:
            self.base.execute('INSERT INTO cobertura VALUES(?,?,?)',(dia[:4],dia,dia))
            self.base.execute('INSERT INTO evento VALUES(?,?,?,?,?,?,?,?,?,?)',
                (7,'conferencia_status',dia,42,None,'Pessoa',0,10,dia,8))
            self.base.execute('INSERT INTO nota VALUES(?,?,?,?,?,?,?)',(int(dia[:4]),1,dia+' 10:00',15,42,None,'Pessoa'))
        self.base.execute('INSERT INTO edicao VALUES(?)',('a',))
        self.base.execute('INSERT INTO estado VALUES(1,?,?,2)',('g',datetime.now(timezone.utc).isoformat()))
        self.base.execute('CREATE TABLE diario AS '+PROJECAO,{'ini':dias[0],'fim':dias[1],'limite':dias[1]+'z'})
        self.base.commit()

    def test_anos_com_dado_deduplicacao_no_periodo_e_isolamento(self):
        total=consultar(self.path,2)
        self.assertEqual(total['cod_empresas'],[2])
        self.assertEqual(total['anos'],[2022,2025])
        self.assertEqual(total['resumo']['pedidos_conferidos'],1)
        self.assertEqual(total['resumo']['unidades_pedidos_marcados_conferidos'],10)
        self.assertEqual(total['resumo']['notas_lancadas'],1)
        dia=consultar(self.path,2,'2025-01-01','2025-01-01')
        self.assertEqual(dia['resumo']['unidades_pedidos_marcados_conferidos'],10)
        self.assertEqual(dia['resumo']['notas_lancadas'],1)
        with self.assertRaises(FonteIndisponivel):
            consultar(self.path,3)
        with self.assertRaises(ValueError):
            consultar(self.path,None)

    def test_paginacao_e_origem_vencida(self):
        p=consultar(self.path,2,visao='atividades',limite=1)
        self.assertEqual((p['total'],len(p['linhas'])),(2,1))
        with self.assertRaises(VersaoMudou):
            consultar(self.path,2,visao='atividades',offset=1,versao='outra')
        self.base.execute('UPDATE estado SET origem=?',((datetime.now(timezone.utc)-timedelta(seconds=61)).isoformat(),))
        self.base.commit()
        with self.assertRaises(FonteIndisponivel):
            consultar(self.path,2)

"""Gera o Excel de Receita a partir de uma única leitura ordenada da réplica."""
from pathlib import Path
from tempfile import TemporaryDirectory

from produtos_painel import FILIAIS_RECEITA, base_receita, sql_itens_receita


CABECALHO = ('Cód. Pedido', 'NF', 'Dt. Faturam.', 'Tipo', 'Vendedor', 'Cliente', 'Filial', 'Produto', 'Valor')
LARGURAS = (12, 10, 12, 11, 18, 24, 16, 29, 14)
LINHAS_POR_ABA = 1_048_575


def exportar_receita_excel(db, destino, empresa, inicio, fim, *, vendedores, cliente='', tipo_base=None,
                           busca='', movimento=None, ordem='data_faturamento', direcao='desc'):
    from xlsxwriter import Workbook

    destino = Path(destino)
    base, args = base_receita(empresa, inicio, fim, vendedores, cliente, tipo_base, busca.strip().lower())
    itens = db.execute(base + sql_itens_receita(ordem, direcao), [*args, *FILIAIS_RECEITA[empresa], movimento, movimento])
    total = 0
    with TemporaryDirectory(prefix='.receita-', dir=destino.parent) as pasta:
        temporario = Path(pasta) / 'relatorio.xlsx'
        with Workbook(temporario, {'constant_memory': True, 'tmpdir': pasta, 'strings_to_formulas': False,
                                  'strings_to_urls': False}) as excel:
            moeda = excel.add_format({'num_format': '"R$" #,##0.00'})
            cabecalho = excel.add_format({'bold': True})
            aba = None
            while lote := itens.fetchmany(4096):
                for _, pedido, nota, data, tipo, vendedor, cliente_nome, produto, receita, _, filial in lote:
                    linha = total % LINHAS_POR_ABA + 1
                    if linha == 1:
                        aba = nova_aba(excel, cabecalho, total // LINHAS_POR_ABA + 1)
                    aba.write_row(linha, 0, (pedido, nota, data[:10] if data else None, tipo,
                                            vendedor, cliente_nome, filial, produto))
                    aba.write_number(linha, 8, receita, moeda)
                    total += 1
            if aba is None:
                nova_aba(excel, cabecalho, 1)
        temporario.replace(destino)
    return total


def nova_aba(excel, formato, numero):
    aba = excel.add_worksheet('Receita' if numero == 1 else f'Receita {numero}')
    aba.freeze_panes(1, 0)
    for coluna, largura in enumerate(LARGURAS):
        aba.set_column(coluna, coluna, largura)
    aba.write_row(0, 0, CABECALHO, formato)
    return aba

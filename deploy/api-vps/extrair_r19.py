"""Exporte somente os módulos da aplicação do pacote R19 verificado."""
import argparse
import hashlib
import importlib.util
import marshal
from pathlib import Path
import shutil
import sys
import types

from PyInstaller.archive.readers import CArchiveReader


EXECUTAVEL = '9aa2924e159796be6ff823d103b238bc604cb6c18c9c00f28bbbc755a23b50df'
CONFIGURACAO = 'ac889b0801c6af3994503616d2edaf0a5bd03c00a4728085dceb24ebc05b3e4e'


def conferir(arquivo, esperado):
    with arquivo.open('rb') as entrada:
        if hashlib.file_digest(entrada, 'sha256').hexdigest() != esperado:
            raise ValueError(f'Arquivo fora do manifesto R19: {arquivo.name}')


def extrair(executavel, configuracao, destino):
    if sys.version_info[:2] != (3, 13):
        raise RuntimeError('Use Python 3.13 para os módulos R19')
    conferir(executavel, EXECUTAVEL)
    conferir(configuracao, CONFIGURACAO)
    arquivo = CArchiveReader(str(executavel)).open_embedded_archive('PYZ.pyz')
    destino.mkdir(mode=0o700)
    for nome, (tipo, *_) in arquivo.toc.items():
        if nome != 'core' and not nome.startswith('core.'):
            continue
        caminho = destino.joinpath(*nome.split('.'))
        if tipo in (1, 3):
            caminho /= '__init__'
        codigo = arquivo.extract(nome)
        caminho.parent.mkdir(parents=True, exist_ok=True)
        if codigo is None and tipo in (1, 3):
            caminho.with_suffix('.py').touch()
        elif isinstance(codigo, types.CodeType):
            with caminho.with_suffix('.pyc').open('wb') as saida:
                saida.write(importlib.util.MAGIC_NUMBER + bytes(12))
                marshal.dump(codigo, saida)
        else:
            raise ValueError(f'Módulo inesperado: {nome}')
    shutil.copyfile(configuracao, destino / 'views.yaml')


if __name__ == '__main__':
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('executavel', type=Path)
    parser.add_argument('configuracao', type=Path)
    parser.add_argument('destino', type=Path)
    args = parser.parse_args()
    extrair(args.executavel, args.configuracao, args.destino)

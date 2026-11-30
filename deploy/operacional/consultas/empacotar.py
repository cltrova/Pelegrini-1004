"""Gera duas cópias da R19 a partir do executável e manifesto canônicos da R18."""
import argparse
import hashlib
import os
import shutil
import json
import sys
import subprocess
from pathlib import Path


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('r18', type=Path)
    parser.add_argument('construtor', type=Path, help='Diretório do construtor R18 (build_candidate.py)')
    parser.add_argument('destino', type=Path)
    args = parser.parse_args()
    src = Path(__file__).parent
    manifest = json.loads((args.r18 / 'manifest_R18.json').read_text())
    expected = {'teste': '075ca46bbe891cec874e6a6951d968d3acd891d8ac56981dcdfbe7243a10643d',
                'loopback': 'd7b347b903df99bb83c71ed33e816bacaccfd2b621f713c5183c642a60a08d1e'}
    if manifest['candidate_sha256'] != expected['teste'] or manifest['loopback_sha256'] != expected['loopback']:
        raise ValueError('O manifesto não corresponde à R18 verificada')
    sql = (src / 'eventos.sql').read_text()
    addon = f'EVENTOS_R19 = {sql!r}\n' + (src / 'acelerar.py').read_text()
    args.destino.mkdir(parents=True, exist_ok=True)
    output = {'release': 'pelegrini-produtividade-chevrolet-20261130-r19', 'base_sha256': expected['teste']}
    for target, sha in expected.items():
        original = args.r18 / f'api_sql_server_R18_{target}.exe'
        destino = args.destino / f'api_sql_server_R19_{target}.exe'
        with original.open('rb') as entrada:
            if hashlib.file_digest(entrada, 'sha256').hexdigest() != sha:
                raise ValueError('Executável de origem divergente')
        # O processo termina e libera a memória antes da segunda compilação.
        subprocess.run([sys.executable, __file__, '--compilar', str(args.construtor.resolve()), str(original), str(destino)],
                       input=addon, text=True, check=True)
        with destino.open('rb') as saida:
            output['candidate_sha256' if target == 'teste' else 'loopback_sha256'] = hashlib.file_digest(saida,'sha256').hexdigest()
    base = args.r18 / 'api_sql_server_R18_teste.exe'
    bins = {target: args.destino / f'api_sql_server_R19_{target}.exe' for target in expected}
    prefixos = []
    for arquivo in bins.values():
        with base.open('rb') as antigo, arquivo.open('rb') as novo:
            prefixo = 0
            while bloco := antigo.read(1024 * 1024):
                candidato = novo.read(len(bloco))
                if candidato != bloco:
                    prefixo += next((i for i,(a,b) in enumerate(zip(bloco,candidato)) if a != b), len(candidato))
                    break
                prefixo += len(bloco)
        prefixos.append(prefixo)
    output['prefix_bytes'] = min(prefixos)
    for target, arquivo in bins.items():
        with arquivo.open('rb') as exe, (args.destino / f'R19-{target}.parte').open('wb') as parte:
            exe.seek(output['prefix_bytes'], os.SEEK_SET)
            shutil.copyfileobj(exe, parte)
    for nome in ('Preparar-Executavel.ps1','Validar-Consultas.ps1','Instalar-Consultas.ps1'):
        shutil.copy2(src / nome, args.destino / nome)
    views = (args.r18 / 'views_R18_teste.yaml').read_bytes()
    output['yaml_sha256'] = hashlib.sha256(views).hexdigest()
    if output['yaml_sha256'] != 'ac889b0801c6af3994503616d2edaf0a5bd03c00a4728085dceb24ebc05b3e4e':
        raise ValueError('Configuração divergente')
    (args.destino / 'views_R19_teste.yaml').write_bytes(views)
    (args.destino / 'manifest_R19.json').write_text(json.dumps(output, indent=2)+'\n')


if __name__ == '__main__':
    if sys.argv[1:2] == ['--compilar']:
        _, _, construtor, original, destino = sys.argv
        sys.path.insert(0, construtor)
        from build_candidate import build
        binary, audit = build(Path(original).read_bytes(), sys.stdin.read())
        if not audit['launcher_preserved'] or audit['changed_modules'] != ['core.modules.operacional.api']:
            raise RuntimeError('Conteúdo inesperado no executável')
        Path(destino).write_bytes(binary)
    else:
        main()

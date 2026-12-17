export function empresaExpedicao(empresa: string | null | undefined, filial: string | null | undefined) {
  if (empresa === '1004' && filial === 'transmissao') return '1004';
  if ((empresa === '1004' || empresa === '10041') && filial === 'chevrolet') return '10041';
  return null;
}

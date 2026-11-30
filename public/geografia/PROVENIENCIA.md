# Malhas cartográficas do Pelegrini

## Brasil

A fonte cartográfica do Brasil é a Malha Municipal Digital 2025 do IBGE. A edição tem referência territorial de 30 de abril de 2025 e é distribuída em coordenadas geográficas SIRGAS 2000. O IBGE disponibiliza a malha sob licença compatível com Creative Commons BY 4.0, com crédito à fonte e indicação da generalização. [Publicação do IBGE](https://www.ibge.gov.br/geociencias/organizacao-do-territorio/malhas-territoriais/15774-malhas.html?edicao=46228) · [Nota metodológica do IBGE, p. 11](https://biblioteca.ibge.gov.br/visualizacao/livros/liv102268.pdf#page=11)

| Arquivo oficial | SHA-256 | Derivado |
| --- | --- | --- |
| [BR_Regioes_2025.zip](https://geoftp.ibge.gov.br/organizacao_do_territorio/malhas_territoriais/malhas_municipais/municipio_2025/Brasil/BR_Regioes_2025.zip) | `02349e4f4567354215903c6bd2b56c3b93f1edd17065b1d70efde5bada5138de` | 5 regiões em `brasil.json` |
| [BR_UF_2025.zip](https://geoftp.ibge.gov.br/organizacao_do_territorio/malhas_territoriais/malhas_municipais/municipio_2025/Brasil/BR_UF_2025.zip) | `cdbbf05f79153802cbfa74d0c29814cd76a9c0b925aea910c9f04dffc28e6167` | 27 UFs em `brasil.json` |
| [BR_Municipios_2025.zip](https://geoftp.ibge.gov.br/organizacao_do_territorio/malhas_territoriais/malhas_municipais/municipio_2025/Brasil/BR_Municipios_2025.zip) | `840bbe6f73726ef9d1460ce49fdfe01a278935c41180d3c893e25ca21db083bd` | 27 arquivos em `municipios/<UF>.json`, agrupados por `SIGLA_UF` |

A coleção municipal inclui os 5.573 geocódigos da edição, distribuídos entre 5.569 municípios, Brasília, Fernando de Noronha e as duas áreas estaduais operacionais do RS. Os nomes e geocódigos vêm de `NM_MUN` e `CD_MUN`. As duas áreas operacionais são desenhadas como referência e ficam fora do catálogo comercial.

## Mundo

Made with Natural Earth. Admin 0 – Countries, escala 1:50 milhões, versão 5.1.1. Os dados são de domínio público e representam fronteiras de fato adotadas pela fonte. [Natural Earth Admin 0](https://www.naturalearthdata.com/downloads/50m-cultural-vectors/50m-admin-0-countries-2/) · [Termos de uso](https://www.naturalearthdata.com/about/terms-of-use/)

O arquivo `paises.json` deriva de [ne_50m_admin_0_countries.zip](https://naturalearth.s3.amazonaws.com/50m_cultural/ne_50m_admin_0_countries.zip), SHA-256 `5fed433373581fa648920435f937d95f2d3c0200e067409c6478dcdf1b853139`. Ele traz os 242 polígonos administrativos da fonte. Cada chave usa `ISO_A2` e, quando esse campo falta, `ISO_A2_EH` se tiver um código ISO alpha-2 distinto. As seis feições sem código próprio têm `key: null` e aparecem como referência geográfica. O mapa cruza as chaves recebidas e a tabela conserva seus próprios registros.

## Preparação e formato

Os anéis dos shapefiles foram reprojetados para quilômetros no plano SVG, com o eixo vertical apontando para baixo. O Brasil usa Albers de área equivalente, com paralelos de 5°S e 32°S, meridiano central de 54°W e latitude de origem de 15°S. O mundo usa Equal Earth com meridiano central de 0°. A preparação simplificou as fronteiras compartilhadas com GEOS 3.13.1 por camada e, para municípios, por UF. As tolerâncias de simplificação são 1,15 km para estados e regiões, 0,52 km para municípios e 6 km para Admin 0. As malhas resultantes são generalizadas para visualização temática.

Cada arquivo municipal contém `{ state, features }`. Uma feição tem `{ key, label, path, bounds, anchor }`. O campo opcional `operational: true` identifica as duas áreas operacionais do RS. O atributo SVG `d` vem de `path`. A ordem de `bounds` é `[esquerda, topo, direita, base]` e a de `anchor` é `[x, y]`.

Para catálogo ou exportação, `fetchMunicipalityCatalog(uf)`, exportada de `GeoMap.tsx`, retorna `Promise<readonly { key: string; label: string }[]>` usando a mesma malha local. O carregamento do mapa e do catálogo utiliza os arquivos estáticos da aplicação.

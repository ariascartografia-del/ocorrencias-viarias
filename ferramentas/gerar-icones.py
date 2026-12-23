"""Gera icons/ti.woff2 só com os ícones Tabler usados em index.html.

A fonte completa tem 865 KB; a reduzida, poucos KB. Rode depois de usar um
ícone novo (class="ti ti-nome") e faça o commit do resultado:

    pip install fonttools brotli
    python ferramentas/gerar-icones.py

Atualiza também o bloco de CSS entre os marcadores ICONES nos dois HTML.
Ícones: Tabler Icons (licença MIT), https://tabler.io/icons
"""
import io, re, sys, urllib.request
from pathlib import Path
from fontTools import subset
from fontTools.ttLib import TTFont

BASE = 'https://cdn.jsdelivr.net/npm/@tabler/icons-webfont@3.19.0/dist/'
RAIZ = Path(__file__).resolve().parent.parent

def baixar(caminho):
    return urllib.request.urlopen(BASE + caminho, timeout=60).read()

html = (RAIZ / 'index.html').read_bytes().decode('utf-8')
corpo = re.sub(r'/\* ICONES-INICIO.*?ICONES-FIM \*/', '', html, flags=re.S)
usados = set(re.findall(r'\bti-([a-z0-9-]*[a-z0-9])', corpo))
# nomes montados no código: ti ti-${cond?'nome':'nome'}
for expr in re.findall(r'ti-\$\{([^}]*)\}', corpo):
    usados |= {n for n in re.findall(r"'([a-z0-9-]+)'", expr) if n not in ('buraco', 'afunda', 'protu')}

codigos = dict(re.findall(r'\.ti-([a-z0-9-]+):before\{content:"\\([0-9a-f]+)"\}', baixar('tabler-icons.min.css').decode()))
faltam = sorted(usados - codigos.keys())
if faltam:
    sys.exit(f'Ícones que não existem no Tabler: {faltam}')

fonte = TTFont(io.BytesIO(baixar('fonts/tabler-icons.woff2')))
for tabela in ('GSUB', 'GPOS', 'GDEF'):   # ligaduras: não usamos, e a GSUB desta versão vem com defeito
    if tabela in fonte:
        del fonte[tabela]
op = subset.Options()
op.flavor = 'woff2'
s = subset.Subsetter(op)
s.populate(unicodes=[int(codigos[n], 16) for n in usados])
s.subset(fonte)
fonte.flavor = 'woff2'
fonte.save(RAIZ / 'icons' / 'ti.woff2')

regras = '\n'.join(f'.ti-{n}:before{{content:"\\{codigos[n]}"}}' for n in sorted(usados))
bloco = ('/* ICONES-INICIO (gerado por ferramentas/gerar-icones.py) */\n'
         "@font-face{font-family:'tabler-icons';src:url('/icons/ti.woff2') format('woff2');font-display:block}\n"
         ".ti{font-family:'tabler-icons'!important;font-style:normal;font-weight:400;line-height:1;"
         'text-transform:none;-webkit-font-smoothing:antialiased}\n'
         f'{regras}\n/* ICONES-FIM */')
for nome in ('index.html', 'ocorrencias_viarias.html'):
    p = RAIZ / nome
    t = p.read_bytes().decode('utf-8')
    t, n = re.subn(r'/\* ICONES-INICIO.*?ICONES-FIM \*/', lambda _: bloco.replace('\n', '\r\n'), t, flags=re.S)
    assert n == 1, f'marcadores ICONES não encontrados em {nome}'
    p.write_bytes(t.encode('utf-8'))
print(f"{len(usados)} ícones, {(RAIZ / 'icons' / 'ti.woff2').stat().st_size / 1024:.1f} KB")

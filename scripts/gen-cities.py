"""Gera www/data/cities.txt, a lista de cidades usada na busca por local.

Uso: python -I scripts/gen-cities.py <pasta com os arquivos do GeoNames> [saída]
Arquivos, de https://download.geonames.org/export/dump/ (licença CC BY 4.0):
cities5000.zip, BR.zip, admin1CodesASCII.txt, admin2Codes.txt e alternateNamesV2.zip.

No mundo entram as cidades com 5 mil habitantes ou mais; no Brasil, todos os municípios. Distritos e bairros entram só como
pontos a mais, com o nome da cidade a que pertencem.
Os nomes em português vêm antes do original ("Nova Iorque|Nova York|New York").
"""
import io
import math
import os
import sys
import unicodedata
import zipfile

SEATS = {'PPLC', 'PPLA', 'PPLA2'}
BIG_CITY = 300000
# Grafias usadas no Brasil que o GeoNames não traz
ALSO = {'Nova Iorque': ['Nova York']}
RENAME = {'BR.07': 'Distrito Federal'}
# Centro de Roma: sem um ponto deste lado do rio, sairia como Vaticano
MORE_POINTS = {'3169070': ('41.895', '12.473')}


def rows(folder, name):
    with zipfile.ZipFile(os.path.join(folder, name + '.zip')) as z:
        with z.open(name + '.txt') as f:
            for line in io.TextIOWrapper(f, 'utf-8'):
                yield line.rstrip('\n').split('\t')


def distance(a, b):
    north = float(a[4]) - float(b[4])
    east = (float(a[5]) - float(b[5])) * math.cos(math.radians(float(b[4])))
    return 111.2 * math.hypot(north, east)


def city_of_district(places):
    """id do distrito -> a cidade grande de que faz parte (Westminster -> Londres, Manhattan -> Nova York).

    O alcance de cada cidade vem da população, supondo 10 mil habitantes por km².
    """
    big = {}
    for r in places:
        if int(r[14] or 0) >= BIG_CITY:
            big.setdefault((r[8], r[10]), []).append(r)
    owner = {}
    for r in places:
        for q in sorted(big.get((r[8], r[10]), []), key=lambda q: -int(q[14])):
            people = int(q[14])
            if q is not r and people >= 3 * int(r[14] or 0) and distance(r, q) < math.sqrt(people / 10000 / math.pi):
                owner[r[0]] = q
                break
    return owner


def plain(name):
    text = unicodedata.normalize('NFD', name.lower())
    return ''.join(c for c in text if c.isalnum())


def misplaced(r, seat, near):
    """Longe da própria sede e colada na de outro município: é erro de cadastro, não um bairro."""
    far = distance(r, seat)
    return far > 150 or (far > 25 and near is not None and near is not seat and far > 6 * distance(r, near))


def brazil(folder):
    """(sedes, extras): um ponto por município e os bairros e localidades em que a sede mais próxima é a de outro.

    O nome é sempre o do município, da lista oficial; a posição da sede é a da localidade de mesmo nome.
    """
    names = {}
    with open(os.path.join(folder, 'admin2Codes.txt'), encoding='utf-8') as f:
        for line in f:
            code, name, _, _ = line.rstrip('\n').split('\t')
            if code.startswith('BR.'):
                names[tuple(code.split('.')[1:3])] = name
    places = [r for r in rows(folder, 'BR') if r[6] == 'P' and r[7] not in ('PPLH', 'PPLQ', 'PPLW')]
    # Capitais podem vir sem o código do município
    codes = {(k[0], plain(n)): k for k, n in names.items()}
    best = {}
    for r in places:
        if not r[11] and r[7] in SEATS:
            r[11] = codes.get((r[10], plain(r[1])), ('', ''))[1]
        key = (r[10], r[11])
        if key in names:
            score = (plain(r[1]) == plain(names[key]), r[7] in SEATS, int(r[14] or 0))
            if key not in best or score > best[key][0]:
                best[key] = (score, r)
    seats = {key: r[:1] + [names[key]] + r[2:] for key, (_, r) in best.items()}

    # Só entram as localidades que, pelo ponto mais próximo, cairiam em outro município. Cada uma que entra pode
    # desviar uma vizinha: repete até todas caírem no próprio
    cells, extra = {}, []

    def add(r, seat):
        y, x = float(r[4]), float(r[5])
        cells.setdefault((math.floor(y * 4), math.floor(x * 4)), []).append((y, x, seat))

    def nearest(r):
        y, x = float(r[4]), float(r[5])
        cy, cx, shrink = math.floor(y * 4), math.floor(x * 4), math.cos(math.radians(y))
        best, seat = 1e9, None
        # Amplia a procura até o achado estar mais perto que a borda do que foi visto
        for ring in range(1, 5):
            for dy in range(-ring, ring + 1):
                for dx in range(-ring, ring + 1):
                    if ring > 1 and max(abs(dy), abs(dx)) < ring:
                        continue
                    for py, px, owner in cells.get((cy + dy, cx + dx), ()):
                        d = (py - y) ** 2 + ((px - x) * shrink) ** 2
                        if d < best:
                            best, seat = d, owner
            if best < (ring * .25 * shrink) ** 2:
                break
        return seat

    for seat in seats.values():
        add(seat, seat)
    waiting = [(r, seats[(r[10], r[11])]) for r in places if (r[10], r[11]) in seats]
    waiting = [(r, seat) for r, seat in waiting if r[0] != seat[0] and not misplaced(r, seat, nearest(r))]
    while True:
        wrong = [(r, seat) for r, seat in waiting if nearest(r) is not seat]
        if not wrong:
            break
        for r, seat in wrong:
            add(r, seat)
        extra += wrong
        taken = {r[0] for r, _ in wrong}
        waiting = [(r, seat) for r, seat in waiting if r[0] not in taken]
    return list(seats.values()), extra


def portuguese(folder, ids):
    """id -> nomes em português, o preferido do Brasil primeiro."""
    found = {}
    for r in rows(folder, 'alternateNamesV2'):
        if len(r) < 4 or r[2] not in ('pt', 'pt-BR') or r[1] not in ids:
            continue
        # 6 = coloquial, 7 = histórico
        if any(r[i:i + 1] == ['1'] for i in (6, 7)):
            continue
        found.setdefault(r[1], []).append(((r[2] == 'pt-BR', r[4:5] == ['1']), r[3]))
    return {k: list(dict.fromkeys(n for _, n in sorted(v, key=lambda x: x[0], reverse=True))) for k, v in found.items()}


def main():
    folder = sys.argv[1]
    out = sys.argv[2] if len(sys.argv) > 2 else os.path.join('www', 'data', 'cities.txt')
    places = [r for r in rows(folder, 'cities5000') if r[8] != 'BR' and r[7] != 'PPLX']
    owner = city_of_district(places)
    for r in [r for r in places if r[0] in MORE_POINTS]:
        places.append(r[:4] + list(MORE_POINTS[r[0]]) + r[6:])
    seats, extra = brazil(folder)
    owner.update((r[0], seat) for r, seat in extra)
    places += seats + [r for r, _ in extra]
    regions = {}
    with open(os.path.join(folder, 'admin1CodesASCII.txt'), encoding='utf-8') as f:
        for line in f:
            code, name, _, gid = line.rstrip('\n').split('\t')
            regions[code] = (gid, RENAME.get(code, name))
    pt = portuguese(folder, {r[0] for r in places} | {g for g, _ in regions.values()})

    def label(gid, name, country):
        # No Brasil o nome original já está em português
        others = [] if country == 'BR' else pt.get(gid, [])
        extra = [x for n in others for x in ALSO.get(n, [])]
        return '|'.join(dict.fromkeys(others + extra + [name]))

    used, lines = {}, []
    for r in sorted(places, key=lambda r: (r[8], r[10], r[1])):
        code = r[8] + '.' + r[10]
        region = ''
        if code in regions:
            if code not in used:
                used[code] = (len(used), label(*regions[code], r[8]))
            region = str(used[code][0])
        city = owner.get(r[0], r)
        lines.append('\t'.join([r[8], region, '%.3f' % float(r[4]), '%.3f' % float(r[5]), label(city[0], city[1], city[8])]))
    with open(out, 'w', encoding='utf-8', newline='\n') as f:
        f.write('# GeoNames (geonames.org), CC BY 4.0. Gerado por scripts/gen-cities.py\n')
        for _, name in sorted(used.values()):
            f.write('R\t' + name + '\n')
        f.write('\n'.join(lines) + '\n')
    br = sum(1 for x in lines if x.startswith('BR\t'))
    print(len(lines), 'pontos,', br, 'no Brasil,', len(seats), 'municípios,', len(used), 'regiões,', os.path.getsize(out), 'bytes')


main()

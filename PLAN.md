# Limpeza Inteligente (análise offline)

Tela que sugere fotos para excluir, com análise feita só no aparelho. Nada é apagado automaticamente.

## Regras fixas

- Sem rede: nenhuma permissão, API externa ou modelo baixado. A CSP de `www/js/boot.js` continua igual.
- A Pasta oculta (`src === 'hidden'`) e as pastas de `state.lock.folders` **nunca** são analisadas nem listadas,
  mesmo depois de desbloqueadas. Também ficam fora a Lixeira e os arquivos abertos por outro app.
- Com o app bloqueado ou no modo "escolher para outro app", a tela não existe e a varredura para.
- A exclusão passa só por `moveToTrash()`, sempre por toque do usuário. Nada vem pré-marcado.
- Favoritos nunca entram como sugestão. Em cada grupo a melhor foto nunca é marcada por "Selecionar sugeridas".
- Sem emojis; componentes, temas e fontes já existentes.

## O que o código atual oferece (inspeção da Etapa 1)

- Lista única em `state.items` (`app.js`); `active()` já tira lixeira, ocultos e pastas bloqueadas trancadas.
- Item: `id`, `src`, `type`, `name`, `date`, `mod`, `album`, `path` (só Android), `w`, `h`, `size` (não vem no iOS).
- Miniaturas: web = blob `item.thumb` (menor lado 420); Android = `/_dv_thumb/image/{id}?m=&s=` (mesma origem,
  canvas não fica "tainted"); iOS = `NM.loadThumbs()` (arquivo 384 px).
- Álbuns nativos já normalizados em `native.js`: `Downloads`, `Screenshots`, `WhatsApp`, `Câmera`.
- Exclusão: `moveToTrash()` (lixeira do sistema no Android 11+, "Apagados" no iOS, lixeira do app no resto).
- IndexedDB `dreamview` v2 (`db.js`): `media`, `meta`, `folders`.
- Nenhuma mudança no plugin nativo é necessária.

## Arquitetura

| Arquivo | Papel |
|---|---|
| `www/js/cleanup-math.js` (novo) | Funções puras: dHash, Hamming, Laplaciana, histograma, agrupamento. Roda no worker e no Node |
| `www/js/cleanup-worker.js` (novo) | Recebe pixels em cinza e devolve as métricas |
| `www/js/smart-cleanup-engine.js` (novo) | Fila, lotes, cancelamento, cache, heurísticas. Não toca no DOM da tela |
| `www/js/db.js` | Versão 3: stores `analysis` e `ignored` |
| `www/js/app.js` | Rota `#/limpeza`, filtro de privacidade, ligação com exclusão e visualizador |
| `www/index.html`, `www/css/styles.css` | Entrada no Menu Iniciar, ícone SVG, estilos |
| `www/sw.js` | Novos arquivos no `SHELL` e versão do cache |

Decisões:

- **Decodificação na thread principal, cálculo no worker.** A miniatura é desenhada num canvas pequeno e só os
  pixels em cinza são transferidos. Evita depender de `OffscreenCanvas` (WebView antiga, iOS anterior ao 16.4).
  Sem worker disponível, as mesmas funções rodam na thread principal em lotes.
- **O motor recebe a lista já filtrada** por `app.js`; ele não lê `state` nem o bloqueio.
- **Scripts carregados sob demanda** (como `samples.js`), para não pesar na abertura.
- **Cache `analysis`:** `id` do item; chave de validade `size|mod|w|h` + versão do algoritmo. Guarda hash,
  nitidez, luminância e SHA-256 quando houver. Entradas de itens que sumiram, foram ocultados ou estão em
  pasta bloqueada são apagadas na varredura seguinte e ao abrir a tela. Sem miniaturas no cache.
- **Store `ignored`:** `id` do item ("Ignorar sugestão").
- **Só fotos** (`type === 'image'`). Vídeos e GIFs ficam fora desta versão.

## Critérios (calibrados na Etapa 2; valores em `LIMITS`, `cleanup-math.js`)

| Categoria | Regra |
|---|---|
| Parecidas | dHash 64 bits na horizontal e na vertical, Hamming <= 8, cor média e proporção próximas; sequência (até 10 s) aceita <= 12. Cada foto é comparada com a que fica, nunca em cadeia |
| Cópia idêntica | mesmo tamanho em bytes e mesmo SHA-256. No iOS não há `size` na lista: aparece como "Parecida" |
| Melhor do grupo | favorita/ignorada, sem defeito, resolução, nitidez, tamanho, fora de Downloads, mais antiga |
| Antigas | Downloads, WhatsApp e capturas com mais de N dias: 30, 60 (padrão), 90, 180 |
| Qualidade | borrada (variância da Laplaciana por bloco, relativa ao contraste), escura, estourada |
| Outras | comprovante/temporário antigo (só pelo nome ou pasta, sem OCR), maior lado até 480 px |

- Capturas de tela só são agrupadas se forem idênticas, e não são julgadas por foco nem exposição.
- Calibração: 37 papéis de parede do Windows e variações. Nenhum original sinalizado, nenhuma imagem diferente
  agrupada. Desfoque leve passa sem aviso de propósito. Falta conferir com fotos reais de celular.

Cuidados:

- Na web, `albumFor()` joga nomes desconhecidos em `Downloads`. A importação passará a marcar esse palpite
  (`guessedAlbum`) e ele não conta como download. Importações antigas não têm a marca.
- `date` é a data da foto, não a do download; a idade usa a mais recente entre `date` e `mod`.
- Espaço a liberar: soma de `size`; no iOS usa `NM.details()` só nas sugeridas e mostra como estimativa.
- iOS com iCloud: gerar miniatura pode fazer o sistema baixar o original (já acontece hoje na galeria).
- iOS tem um álbum por item no app: foto em vários álbuns segue o mesmo critério de bloqueio da galeria atual.

## Etapas

### [x] Etapa 1: Inspeção e plano (Sonnet, médio)
- [x] Ler `www/` e `plugins/dream-media/`
- [x] Criar `PLAN.md`

### [x] Etapa 2: Motor de análise (Opus, alto)
- [x] `cleanup-math.js`, `cleanup-worker.js`, `smart-cleanup-engine.js`
- [x] `db.js` v3 (`analysis`, `ignored`) sem perder os dados da v2
- [x] Teste das funções puras em `scripts/test-cleanup.js` (Node)
- [x] Motor rodado no Chromium e no WebKit: banco v2 para v3, cache, cancelamento, bloqueio no meio da varredura, sem worker

### [x] Etapa 3: Integração, privacidade e exclusão (Sonnet, médio)
- [x] Motor carregado sob demanda e incluído no `sw.js` (cache v9)
- [x] `importFiles()` grava `guessedAlbum` e `w`/`h` (fotos pequenas: o motor lê o tamanho do próprio arquivo)
- [x] `scan()` só com a galeria inteira (`state.complete`), sem Pasta oculta, pastas com bloqueio e Lixeira
- [x] Cache apagado ao excluir, ocultar e bloquear pasta; varredura cancelada ao trancar o app
- [x] Exclusão por `cleanupDelete()` -> `moveToTrash()`, até 500 por vez
- [x] Testado no navegador e num Android simulado (cópia temporária do app). Falta aparelho real

API para a tela (seção "Limpeza Inteligente" do `app.js`): `cleanupReady()`, `cleanupScan(onProgress)`,
`cleanupCancel()`, `cleanupResults(dias)`, `cleanupDelete(ids)`, `SmartCleanup.ignore/unignore`.

### [x] Etapa 4: Interface (Sonnet, médio)
- [x] Cartão em Álbuns, item no Menu Iniciar, rota `#/limpeza`
- [x] Filtros: Parecidas (em grupos), Antigas (30/60/90/180 dias), Borradas e escuras, Outras
- [x] Progresso com Cancelar, espaço estimado, motivo em cada foto
- [x] Visualizador, seleção, "Selecionar sugeridas", "Ignorar" / restaurar, "Excluir selecionadas" com aviso de grupo inteiro
- [x] Testado no navegador em formato de celular, temas claro e escuro

### [x] Etapa 5: Testes e revisão (Sonnet, médio)
- [x] 3.000 fotos no navegador: 3.000 ImageBitmap abertos e fechados, ObjectURLs estáveis ao reanalisar, heap ~7 MB,
      maior travada 66 ms, primeira análise ~34 s (Chromium sem tela neste PC)
- [x] Galeria vazia, tudo bloqueado, modo "escolher", motor que não carrega, cancelamento, upgrade do banco (v2 -> v3)
- [x] Sem mudança em `android/`, `ios/` ou `plugins/`; nenhuma permissão ou chamada de rede nova
- [x] `sw.js` e README
- [ ] Android e iPhone reais (a cargo do usuário)

## Pendências conhecidas

- Calibrar os limites com fotos reais de celular (`LIMITS` em `cleanup-math.js`).
- Excluir mais de 500 de uma vez exige repetir a seleção.
- Os grupos não são guardados: ao reabrir o app é preciso tocar em "Analisar galeria" (usa o cache).

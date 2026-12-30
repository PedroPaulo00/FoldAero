# FoldAero

Galeria de fotos, vídeos e GIFs com a estética Windows XP / Vista / 7, para Android e iPhone (Capacitor).
Um app da AquariusFresh Labs, de código aberto: as mídias são lidas e organizadas no próprio aparelho e
nunca são enviadas para nenhum servidor.

## Estrutura

- `www/`: o app (HTML, CSS e JS puros). Também roda no navegador, com importação manual de arquivos.
- `plugins/dream-media/`: plugin nativo que lê a galeria do aparelho (MediaStore no Android, Photos no iOS),
  gera miniaturas, renomeia, move e copia entre pastas, usa a lixeira do sistema, mantém a pasta oculta,
  salva cópias editadas e abre vídeos no player nativo (Media3 / AVPlayer).
- `android/`, `ios/`: projetos nativos gerados pelo Capacitor.
- `scripts/gen-icons.ps1`: regenera ícones e telas de abertura a partir de `www/assets/logo.png`.

O identificador interno continua `com.dreamview.gallery` para que as atualizações instalem por cima das versões
anteriores sem perder favoritos, pastas e cores.

## Arquivos do aparelho

No app nativo, pastas e exclusão alteram os arquivos de verdade:

- **Android 11+:** "Excluir" usa a lixeira do sistema, que apaga sozinha depois de 30 dias. O Android pede
  confirmação para mover e excluir; no Android 12+ dá para dispensá-la no Menu Iniciar.
- **Android 10 ou anterior:** sem lixeira do sistema, o item fica marcado no app até ser excluído de vez.
- **iPhone:** pastas são álbuns do app Fotos e "Excluir" manda para "Apagados".
- **Pasta oculta:** os arquivos ficam no armazenamento privado do app, fora do backup. Desinstalar o app os apaga.
- **Localização:** a permissão de localização de mídia serve para ocultar e copiar o arquivo original intacto (sem ela o Android
  zera o GPS gravado na foto) e para a busca por cidade, se ela for ligada. O app só a pede nesses momentos. Cópias editadas saem sem
  localização.
- **Pastas vazias:** as criadas no app continuam aparecendo em Álbuns quando ficam vazias, e podem ser excluídas.
  As demais pastas do aparelho só aparecem enquanto têm arquivos.

## Privacidade

O app não acessa a internet: as permissões de rede são retiradas no manifesto, e só compartilhar envia um arquivo, pelo
app que a pessoa escolher (o mesmo vale para papel de parede, foto de contato e "Editar com"). Os dados do app ficam fora do backup do Android e da transferência entre aparelhos.

No Android, com a Pasta oculta aberta, a tela não pode ser capturada nem gravada, e o app aparece em branco nos recentes. No iPhone,
essa proteção não existe.

A busca por cidade vem desligada. Ao ligar, o app lê as coordenadas gravadas nas fotos e nos vídeos e as guarda só no próprio
aparelho; "Desligar" apaga o que foi guardado. A Pasta oculta, as pastas trancadas e a Lixeira nunca são lidas, e o que é
ocultado, trancado ou excluído tem as coordenadas apagadas. No Android, a mesma permissão de localização de mídia já servia
para manter o arquivo intacto ao copiar.

## Favoritos

No Android 11 ou mais novo, a estrela usa os favoritos do próprio sistema, que outras galerias também leem. Os marcados em versões
anteriores continuam valendo no app, e a aba Favoritos oferece enviá-los ao Android.

## Limpeza Inteligente

Em Álbuns ou no Menu Iniciar. Sugere fotos e vídeos para excluir: cópias e parecidas, downloads e capturas antigos, borradas,
escuras ou estouradas, comprovantes antigos (reconhecidos só pelo nome ou pasta) e de baixa resolução. A análise usa
contas simples sobre miniaturas, no próprio aparelho, sem modelo baixado e sem rede. Guarda apenas números, nunca
imagens.

Nada é apagado sozinho: a exclusão é sempre escolhida por você e vai para a Lixeira de costume. A Pasta oculta e as
pastas com bloqueio não são analisadas. Vídeos entram como cópia
idêntica, parecido (mesma imagem e duração), gravação de tela ou download antigo, e vídeo grande (100 MB ou mais); no iPhone, sem o
tamanho dos arquivos, só parecidos e antigos. GIFs ficam de fora. Testes das contas: `node scripts/test-cleanup.js`.

## Grade

No Android, fotos novas ou excluídas em outros apps aparecem sozinhas com o app aberto; no iPhone, ao voltar para o app. Em listas
longas, uma alça surge na borda direita durante a rolagem: arraste-a para correr pelas datas.

## Ordenar, filtrar e buscar

Um botão na barra de comandos ordena por data, nome ou tamanho e filtra por fotos, vídeos, GIFs, capturas de tela ou favoritos.
A ordem fica salva; o filtro vale só para a tela em que foi aplicado. A busca reconhece nome, tipo, álbum ou pasta e período.
No iPhone não há ordem por tamanho.

Com "Buscar também por cidade", a busca aceita cidade, estado e país ("Maringá", "Paraná", "Reino Unido"), e as cidades mais
frequentes viram botões. A lista (`www/data/cities.txt`, do [GeoNames](https://www.geonames.org), CC BY 4.0) vai dentro do app, sem
internet: os municípios do Brasil, com milhares de bairros e localidades para acertar perto das divisas, e as cidades com 5 mil
habitantes ou mais no resto do mundo. A foto fica com o lugar conhecido mais próximo, a até 80 km, então junto de uma divisa ainda
pode sair a cidade vizinha. No Android valem fotos e vídeos; no navegador, fotos JPEG; no iPhone ainda não há essa busca. Para atualizar a lista: `scripts/gen-cities.py`.
Testes: `node scripts/test-places.js`.

## Álbuns

Toque longo numa pasta (ou "Organizar") para fixá-la no topo, escolher a capa e a cor, mudar a ordem ou tirá-la da lista. Em "Organizar", os
álbuns também são arrastados pela alça. Ocultar da lista não apaga nem protege nada: as fotos continuam na aba Geral.

## Visualizador

Fotos e vídeos abrem em tela cheia, sem as barras. Um toque mostra ou esconde as barras do app e as do sistema; elas não
somem sozinhas. O app acompanha a rotação automática do aparelho, em pé e deitado. Deslizar para baixo fecha, e a tira de miniaturas leva direto a outra foto. As cores seguem o tema da galeria. No Android, o vídeo usa o player
próprio (Media3), com anterior e próximo: tocar troca de vídeo e segurar anda pelo vídeo. No iPhone, o player é o do sistema.

No player do Android, o botão de opções traz velocidade (0,5× a 2×), legendas e faixa de áudio. Além das legendas embutidas, dá para
escolher um arquivo SRT, VTT ou SSA; legendas antigas em Windows-1252 saem com os acentos certos. Deslizar na metade esquerda ajusta
o brilho (só naquela tela) e na direita, o volume. A janela flutuante não abre para itens da Pasta oculta nem de pastas bloqueadas,
e com ela aberta o tempo do bloqueio do app continua contando. No navegador há velocidade, legendas SRT/VTT e janela flutuante.

Ainda nas opções do player, "Quadro atual como foto" salva a imagem que está na tela em tamanho original, e "Cortar vídeo" grava um
trecho em arquivo novo, sem recomprimir: a qualidade é a mesma, mas o início se ajusta ao quadro-chave mais próximo e o local da
gravação não vai para a cópia. O corte aceita MP4 (H.264, HEVC, com som AAC) e WebM; outros formatos são recusados com aviso. No
navegador dá para salvar o quadro, não cortar. No iPhone, nenhum dos dois.

Vídeos `.avi` funcionam no Android com imagem em DivX 4+/Xvid, H.264 ou Motion JPEG (este decodificado pelo próprio app). DivX 3 e
MS-MPEG4 dependem de um codec que os aparelhos não trazem: o player avisa. O iPhone e o navegador não reproduzem `.avi`.

## Fotos especiais

O app reconhece estas fotos pelo próprio arquivo, sem internet: `www/js/special.js` lê só alguns trechos dele. No Android, os selos da
grade vêm do índice do sistema (Android 11+), sem abrir foto nenhuma.

- **Em movimento** (Google, Samsung e o antigo MicroVideo): o botão "Movimento" toca o vídeo guardado dentro da foto. Alguns celulares
  gravam esse vídeo em HEVC, que nem todo navegador abre. As da Samsung sem marcação no índice ganham o selo depois de abertas.
- **360° e panorama:** as que trazem essa informação abrem em uma visão que se arrasta e amplia (`www/js/panorama.js`, WebGL).
  Panorama comum de celular, sem essa marca, continua sendo uma foto larga.
- **Ultra HDR:** "Ver em HDR" abre a foto com o brilho estendido. Precisa de Android 14+ e de tela HDR; sem isso o botão não aparece.
- **Rajadas:** fotos da mesma rajada, reconhecidas pelo nome do arquivo e na mesma pasta, viram um bloco só em Geral e nos álbuns.
  Marcar o bloco marca todas; contagens e exclusões consideram cada foto. No visualizador, "Rajada" abre todas e "Manter só esta" manda
  as outras para a Lixeira, sempre com confirmação e sem levar as favoritas. Para ver tudo solto, desligue em "Ordenar e filtrar".

No Android, girar um JPEG e corrigir a data não tocam no vídeo, no HDR nem no 360°. Salvar por cima pelo editor grava a imagem de novo e
perde isso; o app avisa antes. No iPhone, só as rajadas com nome reconhecível são agrupadas. Testes: `node scripts/test-special.js`.

## Edição e data

O editor recorta, gira, espelha, redimensiona e ajusta cores, com desfazer e refazer por etapas. Ao salvar, escolha entre criar uma cópia
ou substituir o original (JPEG e PNG); os dados da câmera e o local são mantidos. No visualizador, "Girar" mostra "Salvar giro": em
JPEG só a marca de orientação muda, sem recomprimir a imagem. Em Detalhes, "Corrigir data" grava a data no próprio arquivo (JPEG, PNG
e WebP). No iPhone, só a cópia editada está disponível.

## Widgets

No Android, "Widgets" no Menu Iniciar (abaixo de "Escolher tema") põe uma foto, um vídeo ou um GIF na tela inicial, em 1×1, 2×1, 2×2 ou
4×2; depois, as bordas se arrastam para mudar o tamanho. Dá para escolher o encaixe (preencher ou ajustar), o fundo (transparente, vidro de
qualquer cor, branco ou preto), o zoom, a posição e o brilho glossy. PNG e GIF transparentes continuam transparentes. Tocar no widget abre a mídia
no app; para configurar de novo, use a tela "Widgets" ou o toque longo na tela inicial.

O Android não toca vídeo em widgets: o app grava até 60 quadros prontos (`WidgetRenderer.java`) e a tela inicial os alterna. Por isso o vídeo
repete um trecho de até 6 segundos, sem som. O vidro é uma cor translúcida, sem desfocar o papel de parede. As contas do desenho se repetem na
prévia (`www/js/widgets.js`): mude as duas juntas.

Itens da Pasta oculta e de pastas bloqueadas não podem ser usados. Se a foto for excluída, ocultada ou trancada, o widget se esvazia; quando isso
acontece por outro app, na próxima vez que o FoldAero for aberto. Não há widgets no iPhone nem no navegador.

## Bloqueio

PIN, senha ou biometria, para abrir o app, para cada pasta e para a Pasta oculta. O verificador fica em um arquivo
privado, fora do backup, assinado por uma chave do Keystore (Keychain no iPhone). Não há recuperação: sem o segredo e
sem biometria, os itens protegidos ficam inacessíveis, e reinstalar o app apaga a Pasta oculta. Pastas bloqueadas
somem de dentro do FoldAero, mas os arquivos continuam visíveis em outros apps; só a Pasta oculta os esconde de verdade.

## Escolher para outro app

No Android, o FoldAero atende pedidos `PICK` e `GET_CONTENT` de outros apps. O Photo Picker do sistema, usado por muitos
apps novos, não aceita galerias de terceiros.

## Android (APK)

Requer JDK 21 e Android SDK (36).

```
npm install
npx cap sync android
cd android
gradlew.bat assembleRelease
```

O APK fica em `android/app/build/outputs/apk/release/app-release.apk`. Sem chave própria, ele é assinado com a chave
local de desenvolvimento e instala por cima das versões anteriores.

Se o projeto mudar de pasta, rode `npm install` de novo: o link do plugin em `node_modules` guarda o caminho antigo, e o
build recusa continuar sem o plugin.

## Google Play

A Play Store pede um App Bundle assinado com a chave de lançamento:

1. Crie a chave (uma vez só, e guarde fora do repositório):
   `keytool -genkeypair -v -keystore foldaero-release.jks -alias foldaero -keyalg RSA -keysize 4096 -validity 10000`
2. Copie `android/keystore.properties.example` para `android/keystore.properties` e preencha. Esse arquivo não vai para o Git.
3. Gere o pacote com `npm run bundle`. Ele fica em `android/app/build/outputs/bundle/release/app-release.aab`.

Instalações feitas pelo APK de desenvolvimento têm outra assinatura: quem tiver uma delas precisa desinstalar antes de
instalar pela Play Store, e a Pasta oculta é apagada junto. Exporte os itens antes.

## iPhone

Precisa de um Mac com Xcode:

```
npm install
npx cap sync ios
npx cap open ios
```

No Xcode, escolha o seu time de assinatura (Signing & Capabilities) e rode no aparelho.

## Navegador

Sirva a pasta `www/` por HTTP (ex.: `python -m http.server 8080 --directory www`).

## Fonte

O app usa a Frutiger se ela estiver instalada no aparelho. Ela é comercial e não acompanha o app: a alternativa embutida é a
Open Sans, sob a licença SIL OFL (`www/assets/fonts/OFL.txt`).

## Licença

Código aberto sob a licença MIT. Veja [LICENSE](LICENSE).
Repositório: https://github.com/PedroPaulo00/FoldAero

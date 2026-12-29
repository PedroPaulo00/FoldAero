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
- **Localização:** a permissão de localização de mídia serve só para ocultar e copiar o arquivo original intacto.
  Sem ela o Android zera o GPS gravado na foto. O app só a pede nesses momentos, não lê nem mostra esse dado.
- **Pastas vazias:** as criadas no app continuam aparecendo em Álbuns quando ficam vazias, e podem ser excluídas.
  As demais pastas do aparelho só aparecem enquanto têm arquivos.

## Privacidade

O app não acessa a internet: as permissões de rede são retiradas no manifesto, e só compartilhar envia um arquivo, pelo
app que a pessoa escolher. Os dados do app ficam fora do backup do Android e da transferência entre aparelhos.

## Limpeza Inteligente

Em Álbuns ou no Menu Iniciar. Sugere fotos para excluir: cópias e parecidas, downloads e capturas antigos, borradas,
escuras ou estouradas, comprovantes antigos (reconhecidos só pelo nome ou pasta) e de baixa resolução. A análise usa
contas simples sobre miniaturas, no próprio aparelho, sem modelo baixado e sem rede. Guarda apenas números, nunca
imagens.

Nada é apagado sozinho: a exclusão é sempre escolhida por você e vai para a Lixeira de costume. A Pasta oculta e as
pastas com bloqueio não são analisadas. Vídeos e GIFs ficam de fora. Testes das contas: `node scripts/test-cleanup.js`.

## Visualizador

Fotos e vídeos abrem em tela cheia, sem as barras. Um toque mostra ou esconde as barras do app e as do sistema; elas não
somem sozinhas. O app acompanha a rotação automática do aparelho, em pé e deitado. As cores seguem o tema da galeria. No Android, o vídeo usa o player
próprio (Media3), com anterior e próximo: tocar troca de vídeo e segurar anda pelo vídeo. No iPhone, o player é o do sistema.

Vídeos `.avi` funcionam no Android com imagem em DivX 4+/Xvid, H.264 ou Motion JPEG (este decodificado pelo próprio app). DivX 3 e
MS-MPEG4 dependem de um codec que os aparelhos não trazem: o player avisa. O iPhone e o navegador não reproduzem `.avi`.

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

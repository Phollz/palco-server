# Servidor do Palco

Sinalização, a página de assistir e chamar (compilada, em `public/`) e o site: **Início** (`/`), **Baixar App**
(`/download`) e **Transmitir Tela** (`/host`).

> `site/` (inclui `viewer.css`, o ajuste visual de `/watch` e `/call`), `webhost/`, `src/web-viewer.ts`, `src/site.ts` e `src/downloads.ts` não vêm do monorepo. Se esta pasta for publicada de novo a
> partir dele, traga-os antes, ou serão apagados.

## Downloads (Render › Environment)

| Variável | O que é |
|---|---|
| `DOWNLOAD_WINDOWS_INSTALLER_URL` | `.exe` instalável |
| `DOWNLOAD_WINDOWS_PORTABLE_URL` | `.exe` ou `.zip` portátil |
| `DOWNLOAD_ANDROID_URL` | `.apk` |
| `GITHUB_RELEASES_REPO` | opcional, `dono/nome` de um repositório **público**: usa a última release (guardada por 10 min) |

As variáveis de URL vencem a release e só aceitam `https`. O prefixo `VITE_` também vale. Sem link, o botão fica
como **Em breve**. Na release, os arquivos são reconhecidos pelo nome: `Palco-Setup-1.0.0.exe`,
`Palco-Portable-1.0.0.exe` e qualquer `.apk`. Um `.exe` sem essa indicação é ignorado.

O instalador 0.6.1 que já está no ramo `instaladores` pode ser usado assim:

```
DOWNLOAD_WINDOWS_INSTALLER_URL=https://media.githubusercontent.com/media/Phollz/palco-server/instaladores/Palco-0.6.1-instalador.exe
```

### `electron-builder` (no monorepo, em `desktop/package.json`)

Para gerar as duas versões com nomes distintos:

```json
"win": { "target": ["nsis", "portable"] },
"nsis": { "artifactName": "Palco-Setup-${version}.exe" },
"portable": { "artifactName": "Palco-Portable-${version}.exe" }
```

## Testar a transmissão pelo navegador

```bash
npm ci && npm run build && npm start
```

Abra `http://localhost:8787/host`, escolha a tela e, em outra janela, entre em `http://localhost:8787/watch` com o
código. Os dois lados mostram os mesmos quatro emojis (em quem assiste, no botão de segurança da conexão).

`npm test` roda os testes. `npm run e2e` repete o fluxo acima em Chromium, com o servidor no ar e o Playwright
instalado.

O que o `/host` ainda não tem em relação ao app de Windows: arquivos no chat, marcações e desenhos na tela.

## Testar a transmissão pelo Android

Instale o app (repositório `Phollz/palco`, pasta `mobile/`) e toque em **Transmitir Tela**, ou entre numa chamada e
use o mesmo botão. O servidor precisa estar com esta versão, por causa de `/host` e do worklet de áudio.

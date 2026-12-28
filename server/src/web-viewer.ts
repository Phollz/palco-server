import { existsSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import express, { type Express, type Response } from 'express';

/** O mesmo caminho serve para src/ (desenvolvimento) e dist/ (produção). */
const DEFAULT_ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'public');

export const CONTENT_SECURITY_POLICY = [
  "default-src 'none'",
  // O filtro de ruído da chamada é WebAssembly; isto libera só ele, e nenhum script de texto.
  "script-src 'self' 'wasm-unsafe-eval'",
  "style-src 'self'",
  "img-src 'self' data:",
  "media-src 'self' blob: mediastream:",
  "connect-src 'self'",
  "manifest-src 'self'",
  "base-uri 'none'",
  "form-action 'none'",
  "frame-ancestors 'none'",
].join('; ');

/** O visual e a volta ao Início entram aqui: public/ é refeita pelo build da página e perderia a edição. */
const STYLE = '<link rel="stylesheet" href="/site/viewer.css" />';
const NAV = '<nav class="site-nav" aria-label="Principal"><a href="/">Início</a><a href="/download">Baixar App</a></nav>';
/** O app Android abre esta mesma página e tem a própria navegação. */
const inApp = (userAgent: string): boolean => userAgent.includes('; wv)');

/** Página para assistir pelo navegador. O código da sala é lido pela própria página, no endereço. */
export const serveWebViewer = (http: Express, root = DEFAULT_ROOT): void => {
  const page = path.join(root, 'watch.html');

  const sendPage = (response: Response, userAgent: string): void => {
    if (!existsSync(page)) {
      response.status(503).type('text/plain').send('Viewer Web não compilado. Rode "npm run build:server" na raiz do projeto.');
      return;
    }
    response.set({
      'Content-Security-Policy': CONTENT_SECURITY_POLICY,
      // O endereço contém o código da sala: ele não pode vazar para outros sites nem para buscadores.
      'Referrer-Policy': 'no-referrer',
      'X-Robots-Tag': 'noindex',
    });
    const html = readFileSync(page, 'utf8').replace('</head>', `${STYLE}</head>`);
    response.type('html').send(inApp(userAgent) ? html : html.replace('</body>', `${NAV}</body>`));
  };

  http.get(['/watch', '/watch/:roomCode', '/call', '/call/:roomCode'], (request, response) => sendPage(response, request.get('user-agent') ?? ''));
  // Instalar na tela inicial: o manifesto e os ícones têm sempre o mesmo nome, então valem por um dia só.
  // O cabeçalho vai à mão porque o padrão deste servidor é não guardar nada, e `maxAge` não passa por cima dele.
  const oneDay = (response: Response): Response => response.set('Cache-Control', 'public, max-age=86400');
  http.get('/manifest.webmanifest', (_request, response) => oneDay(response).type('application/manifest+json').sendFile('manifest.webmanifest', { root, cacheControl: false }));
  http.use('/icons', express.static(path.join(root, 'icons'), { index: false, redirect: false, setHeaders: (response) => void oneDay(response as Response) }));
  // O nome de cada arquivo muda junto com o conteúdo, então pode ficar guardado para sempre.
  http.use('/assets', express.static(path.join(root, 'assets'), {
    index: false,
    redirect: false,
    setHeaders: (response) => response.setHeader('Cache-Control', 'public, max-age=31536000, immutable'),
  }));
};

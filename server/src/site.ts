import { createRequire } from 'node:module';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import express, { type Express, type Response } from 'express';
import type { Downloads } from './downloads.js';
import { CONTENT_SECURITY_POLICY } from './web-viewer.js';

/** Vale de src/ (desenvolvimento) e de dist/ (produção). */
const ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');

/** Início, Baixar App e Transmitir Tela. Ficam fora de public/, que é refeita pelo build da página de assistir. */
export const serveSite = (http: Express, downloads: () => Promise<Downloads>): void => {
  const site = path.join(ROOT, 'site');
  const page = (file: string) => (_request: unknown, response: Response) => {
    response.set({ 'Content-Security-Policy': CONTENT_SECURITY_POLICY, 'Referrer-Policy': 'no-referrer' });
    // O app Android pergunta se este servidor já tem a página de transmitir.
    if (file === 'host.html') response.set('Access-Control-Allow-Origin', '*');
    response.sendFile(file, { root: site, cacheControl: false });
  };
  http.get('/', page('home.html'));
  http.get('/download', page('download.html'));
  http.get('/host', page('host.html'));
  http.get('/site/site.css', (_request, response) => response.sendFile('site.css', { root: site, cacheControl: false }));
  http.get('/site/viewer.css', (_request, response) => response.sendFile('viewer.css', { root: site, cacheControl: false }));
  // A página compilada também procura o worklet na raiz (o app Android o usa na chamada).
  http.get('/pcm-ring-buffer-processor.js', (_request, response) => response.sendFile('pcm-ring-buffer-processor.js', { root: site, cacheControl: false }));
  const qrcode = path.join(path.dirname(createRequire(import.meta.url).resolve('qrcode-generator')), 'qrcode.mjs');
  http.get('/site/js/webhost/vendor-qrcode.js', (_request, response) => response.type('text/javascript').sendFile(qrcode, { cacheControl: false }));
  http.use('/site/js', express.static(path.join(ROOT, 'dist', 'site-js'), { index: false, redirect: false, cacheControl: false }));
  http.get('/api/downloads', (_request, response, next) => {
    downloads().then((found) => response.json(found), next);
  });
};

import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { start, type Running } from './helpers.js';

let running: Running;
beforeAll(async () => {
  running = await start({ downloads: async () => ({ installer: null, portable: null, android: { url: 'https://example.com/p.apk' } }) });
});
afterAll(() => running.app.close());

const get = (address: string) => fetch(running.http + address, { redirect: 'manual' });

describe('site', () => {
  it('Início e Baixar App são abas separadas, ligadas uma à outra', async () => {
    const [home, download] = [await (await get('/')).text(), await (await get('/download')).text()];
    expect(home).toContain('href="/download"');
    expect(home).toMatch(/href="\/" aria-current="page"/);
    expect(download).toMatch(/href="\/download" aria-current="page"/);
    expect(download).toContain('href="/">Início');
    for (const address of ['/host', '/watch', '/call']) expect(home).toContain(`href="${address}"`);
  });
  it('os botões nascem como "Em breve", sem link nenhum', async () => {
    const page = await (await get('/download')).text();
    expect(page.match(/data-download aria-disabled="true"/g)).toHaveLength(3);
    expect(page).not.toMatch(/data-download[^>]*href=/);
  });
  it('a página compilada ganha o estilo e a volta ao Início, menos a navegação dentro do app', async () => {
    const page = await (await get('/watch')).text();
    expect(page).toContain('href="/site/viewer.css"');
    expect(page).toContain('class="site-nav"');
    const app = await (await fetch(`${running.http}/call`, { headers: { 'User-Agent': 'Mozilla/5.0 (Linux; Android 15; wv)' } })).text();
    expect(app).not.toContain('class="site-nav"');
    expect((await get('/site/viewer.css')).status).toBe(200);
  });
  it('as páginas novas levam a mesma política de segurança', async () => {
    for (const address of ['/', '/download', '/host']) {
      const response = await get(address);
      expect(response.status).toBe(200);
      expect(response.headers.get('content-security-policy')).toContain("default-src 'none'");
    }
  });
  it('serve o estilo, o worklet, o QR e /api/downloads', async () => {
    for (const address of ['/site/site.css', '/pcm-ring-buffer-processor.js', '/site/js/webhost/vendor-qrcode.js']) expect((await get(address)).status).toBe(200);
    expect(await (await get('/api/downloads')).json()).toEqual({ installer: null, portable: null, android: { url: 'https://example.com/p.apk' } });
  });
});

/**
 * O host do navegador (/host) contra a página de quem assiste (/watch), em Chromium, num servidor já rodando.
 *   npm run build && PORT=8787 npm start   (em outro terminal)   npm run e2e
 * Precisa do Playwright instalado.
 */
const assert = require('node:assert/strict');
const { chromium } = require('playwright');

const URL_ = process.env.PALCO_URL ?? 'http://localhost:8787';
const until = async (what, check) => {
  for (let i = 0; i < 100; i++) {
    if (await check()) return console.log('ok -', what);
    await new Promise((r) => setTimeout(r, 200));
  }
  throw new Error(`falhou: ${what}`);
};
const video = (page) => page.evaluate(() => [...document.querySelectorAll('video')].map((v) => ({ w: v.videoWidth, h: v.videoHeight, t: v.currentTime }))[0]);

(async () => {
  const browser = await chromium.launch({
    args: ['--use-fake-ui-for-media-stream', '--use-fake-device-for-media-stream', '--auto-select-desktop-capture-source=Entire screen'],
  });
  const errors = [];
  try {
    const open = async (options) => {
      const page = await (await browser.newContext(options)).newPage();
      page.on('pageerror', (e) => errors.push(e.message));
      page.on('console', (m) => m.type() === 'error' && errors.push(m.text()));
      return page;
    };
    const host = await open({ viewport: { width: 1280, height: 800 } });
    const viewer = await open({ viewport: { width: 1280, height: 800 } });
    await host.goto(`${URL_}/host`);
    await host.fill('#nickname', 'Dona');
    await host.fill('#password', 'segredo');
    await host.click('#start');
    await until('sala criada com código', async () => /^[A-Z2-9]{4}-[A-Z2-9]{4}$/.test(await host.locator('#code').innerText()));
    const code = await host.locator('#code').innerText();

    await viewer.goto(`${URL_}/watch/${code}`);
    await viewer.locator('input[id$=nickname]').fill('Visita');
    await viewer.locator('input[type=password]').fill('segredo');
    await viewer.locator('button[type=submit]').click();
    await host.getByRole('button', { name: 'Aceitar' }).click();
    await until('quem assiste recebe vídeo', async () => ((await video(viewer))?.w ?? 0) > 0);
    await until('o tempo do vídeo anda', async () => (await video(viewer)).t > 1);

    await until('os emojis de verificação aparecem no host', async () => (await host.locator('.seal').first().innerText()).trim().split(' ').length >= 4);
    const mine = (await host.locator('.seal').first().innerText()).replace(/\s/g, '');
    await viewer.locator('[data-action=seal]').first().click();
    await until('e são os mesmos de quem assiste', async () => {
      const text = (await viewer.locator('#seal-popover').innerHTML()).replace(/<[^>]+>/g, '').replace(/\s/g, '');
      return [...new Intl.Segmenter().segment(mine)].every(({ segment }) => text.includes(segment));
    });
    await viewer.keyboard.press('Escape');

    await viewer.locator('#toggle-chat').click();
    await viewer.getByPlaceholder('Escreva uma mensagem').fill('oi daqui');
    await viewer.keyboard.press('Enter');
    await until('chat: quem assiste → host', async () => (await host.locator('#messages').innerText()).includes('Visita: oi daqui'));
    await host.fill('#message', 'oi de volta <b>x</b>');
    await host.locator('#send button').click();
    await until('chat: host → quem assiste, como texto', async () => (await viewer.locator('body').innerText()).includes('oi de volta <b>x</b>'));

    await host.click('#pause');
    await until('pausar avisa quem assiste', async () => /pausad/i.test(await viewer.locator('body').innerText()));
    await host.click('#pause');
    await until('retomar tira o aviso', async () => !/transmissão pausada/i.test(await viewer.locator('body').innerText()));

    await host.click('#switch');
    const before = (await video(viewer)).t;
    await until('trocar de tela mantém o vídeo', async () => (await video(viewer)).t > before + 1);

    await host.click('#show-qr');
    assert.match(await host.locator('#qr').getAttribute('src'), /^data:image\/gif/);
    console.log('ok - QR Code gerado');
    await until('mostra o envio em Mbps', async () => /[1-9,]\S* Mbps/.test(await host.locator('#upload').innerText()));
    await host.screenshot({ path: process.env.SHOT ?? 'e2e-host.png', fullPage: true });

    await host.getByRole('button', { name: 'Expulsar' }).click();
    await until('expulsar remove da lista', async () => (await host.locator('#viewers li').count()) === 0);
    await until('e avisa quem foi expulso', async () => /removeu|expuls|tirou/i.test(await viewer.locator('body').innerText()));

    await host.click('#lock');
    await viewer.goto(`${URL_}/watch/${code}`);
    await viewer.locator('input[id$=nickname]').fill('Visita');
    await viewer.locator('input[type=password]').fill('segredo');
    await viewer.locator('button[type=submit]').click();
    await until('sala trancada recusa', async () => /trancada/i.test(await viewer.locator('body').innerText()));

    await host.click('#stop');
    await until('parar volta ao formulário', async () => host.locator('#setup').isVisible());

    // Entrada automática, sem senha: só o código basta.
    const old = await host.locator('#code').innerText();
    await host.fill('#password', '');
    await host.check('#auto-start');
    await host.click('#start');
    await until('nova sala', async () => {
      const next = await host.locator('#code').innerText();
      return /^\w{4}-\w{4}$/.test(next) && next !== old;
    });
    assert.equal(await host.locator('#auto').isChecked(), true);
    await viewer.goto(`${URL_}/watch/${await host.locator('#code').innerText()}`);
    await viewer.locator('input[id$=nickname]').fill('Direto');
    await viewer.locator('button[type=submit]').click();
    await until('entra sem ninguém aceitar', async () => ((await video(viewer))?.w ?? 0) > 0);
    assert.equal(await host.getByRole('button', { name: 'Aceitar' }).count(), 0);
    await host.click('#stop');
    assert.deepEqual(errors, []);
    console.log('ok - sem erros no console');
  } finally {
    if (errors.length) console.log(errors);
    await browser.close();
  }
})().catch((e) => {
  console.error(e.message);
  process.exit(1);
});

import { describe, expect, it, vi } from 'vitest';
import { classifyAsset, createDownloads } from '../src/downloads.js';

const release = (names: string[], tag = 'v1.2.0') =>
  new Response(JSON.stringify({ tag_name: tag, assets: names.map((name) => ({ name, size: 10_485_760, browser_download_url: `https://example.com/${name}` })) }));

describe('classifyAsset', () => {
  it('separa instalável, portátil e APK sem confundir os dois .exe', () => {
    expect(classifyAsset('Palco-Setup-1.2.0.exe')).toBe('installer');
    expect(classifyAsset('Palco-0.6.1-instalador.exe')).toBe('installer');
    expect(classifyAsset('Palco-Installer.exe')).toBe('installer');
    expect(classifyAsset('Palco-Portable-1.2.0.exe')).toBe('portable');
    expect(classifyAsset('Palco-1.2.0-portable-win.zip')).toBe('portable');
    expect(classifyAsset('Palco-1.2.0-arm64.apk')).toBe('android');
  });
  it('não adivinha: .exe sem indicação, fontes e metadados ficam de fora', () => {
    for (const name of ['Palco-1.2.0.exe', 'Palco-Setup-1.2.0.exe.blockmap', 'latest.yml', 'source.zip', 'elevate.exe']) expect(classifyAsset(name)).toBeNull();
  });
});

describe('createDownloads', () => {
  it('sem configuração, nada tem link e nada é buscado', async () => {
    const fetcher = vi.fn();
    expect(await createDownloads({}, fetcher as never)()).toEqual({ installer: null, portable: null, android: null });
    expect(fetcher).not.toHaveBeenCalled();
  });
  it('a variável explícita (com ou sem VITE_) vence a release, e só vale https', async () => {
    const downloads = createDownloads(
      { DOWNLOAD_WINDOWS_INSTALLER_URL: 'https://a.example/x.exe', VITE_DOWNLOAD_ANDROID_URL: 'https://a.example/x.apk', DOWNLOAD_WINDOWS_PORTABLE_URL: 'javascript:alert(1)' },
      vi.fn() as never,
    );
    expect(await downloads()).toEqual({ installer: { url: 'https://a.example/x.exe' }, portable: null, android: { url: 'https://a.example/x.apk' } });
  });
  it('lê a última release, com versão e tamanho, e guarda por 10 minutos', async () => {
    let time = 0;
    const fetcher = vi.fn(async () => release(['Palco-Portable-1.2.0.exe', 'Palco-Setup-1.2.0.exe', 'Palco.apk']));
    const downloads = createDownloads({ GITHUB_RELEASES_REPO: 'dono/repo' }, fetcher as never, () => time);
    const first = await downloads();
    expect(first.installer).toEqual({ url: 'https://example.com/Palco-Setup-1.2.0.exe', version: '1.2.0', sizeMb: 10 });
    expect(first.portable?.url).toContain('Portable');
    expect(first.android?.url).toContain('.apk');
    time = 9 * 60_000;
    await downloads();
    expect(fetcher).toHaveBeenCalledTimes(1);
    time = 11 * 60_000;
    await downloads();
    expect(fetcher).toHaveBeenCalledTimes(2);
  });
  it('GitHub fora do ar ou repositório inválido: "em breve", sem erro', async () => {
    const down = createDownloads({ GITHUB_RELEASES_REPO: 'dono/repo' }, (async () => new Response('', { status: 404 })) as never);
    expect((await down()).installer).toBeNull();
    const fetcher = vi.fn();
    await createDownloads({ GITHUB_RELEASES_REPO: '../../etc' }, fetcher as never)();
    expect(fetcher).not.toHaveBeenCalled();
  });
});

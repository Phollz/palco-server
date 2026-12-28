/** Os links da aba "Baixar App": variáveis de ambiente, ou a última release do GitHub. */
export type Platform = 'installer' | 'portable' | 'android';
export type Download = { url: string; version?: string; sizeMb?: number };
export type Downloads = Record<Platform, Download | null>;

const CACHE_MS = 10 * 60_000;
const VARIABLES: Record<Platform, string> = {
  installer: 'DOWNLOAD_WINDOWS_INSTALLER_URL',
  portable: 'DOWNLOAD_WINDOWS_PORTABLE_URL',
  android: 'DOWNLOAD_ANDROID_URL',
};

/** Os dois do Windows terminam em `.exe`: só o nome os separa, e na dúvida o arquivo fica de fora. */
export const classifyAsset = (name: string): Platform | null => {
  if (/\.apk$/i.test(name)) return 'android';
  const portable = /port[aá](ble|til)/i.test(name);
  if (portable && /\.(exe|zip)$/i.test(name)) return 'portable';
  if (!portable && /(setup|install|instalador).*\.exe$/i.test(name)) return 'installer';
  return null;
};

const none = (): Downloads => ({ installer: null, portable: null, android: null });

const httpsUrl = (value: string | undefined): string | null => {
  try {
    const url = new URL(value?.trim() ?? '');
    return url.protocol === 'https:' ? url.href : null;
  } catch {
    return null;
  }
};

type Release = { tag_name?: unknown; assets?: { name?: unknown; size?: unknown; browser_download_url?: unknown }[] };

const latestRelease = async (repo: string, fetcher: typeof fetch): Promise<Downloads> => {
  const found = none();
  const response = await fetcher(`https://api.github.com/repos/${repo}/releases/latest`, {
    headers: { Accept: 'application/vnd.github+json', 'User-Agent': 'palco-server' },
    signal: AbortSignal.timeout(8_000),
  });
  if (!response.ok) throw new Error(`GitHub respondeu ${response.status}`);
  const release = (await response.json()) as Release;
  const version = typeof release.tag_name === 'string' ? release.tag_name.replace(/^v/i, '') : undefined;
  for (const asset of release.assets ?? []) {
    const platform = typeof asset.name === 'string' ? classifyAsset(asset.name) : null;
    const url = typeof asset.browser_download_url === 'string' ? httpsUrl(asset.browser_download_url) : null;
    if (!platform || !url || found[platform]) continue;
    const sizeMb = typeof asset.size === 'number' ? Math.round(asset.size / 1_048_576) : undefined;
    found[platform] = { url, ...(version && { version }), ...(sizeMb && { sizeMb }) };
  }
  return found;
};

export const createDownloads = (env: NodeJS.ProcessEnv, fetcher: typeof fetch = fetch, now: () => number = Date.now): (() => Promise<Downloads>) => {
  const repo = /^[\w.-]+\/[\w.-]+$/.exec(env.GITHUB_RELEASES_REPO?.trim() ?? '')?.[0];
  const valid = repo && !repo.split('/').some((part) => part === '.' || part === '..') ? repo : null;
  let cache: { at: number; body: Promise<Downloads> } | null = null;
  const fromRelease = (): Promise<Downloads> => {
    if (!valid) return Promise.resolve(none());
    // A falha também fica guardada: sem isso, cada visita gastaria a cota da API do GitHub.
    if (!cache || now() - cache.at >= CACHE_MS) cache = { at: now(), body: latestRelease(valid, fetcher).catch(none) };
    return cache.body;
  };
  return async () => {
    const found = { ...(await fromRelease()) };
    for (const platform of Object.keys(VARIABLES) as Platform[]) {
      const url = httpsUrl(env[VARIABLES[platform]] ?? env[`VITE_${VARIABLES[platform]}`]);
      if (url) found[platform] = { url };
    }
    return found;
  };
};

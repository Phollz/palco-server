import type { Config } from './config.js';
import { silentLogger, type Logger } from './log.js';
import type { IceResponse, IceServer } from './protocol.js';

/** Cobre uma sessão longa: a credencial vencida derruba o relay no meio do jogo. */
const CLOUDFLARE_TTL_SECONDS = 24 * 60 * 60;

type CloudflareReply = { iceServers?: { urls?: unknown; username?: unknown; credential?: unknown } | unknown[] };

const readCloudflare = (reply: CloudflareReply): IceServer[] => {
  const entries = Array.isArray(reply.iceServers) ? reply.iceServers : [reply.iceServers];
  return entries.flatMap((entry): IceServer[] => {
    if (typeof entry !== 'object' || entry === null) return [];
    const { urls, username, credential } = entry as Record<string, unknown>;
    // A porta 53 é bloqueada pelos navegadores e só atrasa a coleta de candidatos.
    const usable = (Array.isArray(urls) ? urls : [urls]).filter(
      (url): url is string => typeof url === 'string' && /^turns?:/.test(url) && !/:53(\?|$)/.test(url),
    );
    if (usable.length === 0 || typeof username !== 'string' || typeof credential !== 'string') return [];
    return [{ urls: usable, username, credential }];
  });
};

/** Monta a lista ICE. Se a Cloudflare falhar, segue com o que houver em vez de derrubar a sala. */
export const buildIceServers = async (config: Config, fetcher: typeof fetch = fetch, log: Logger = silentLogger): Promise<IceResponse> => {
  const iceServers: IceServer[] = [];
  if (config.stunUrls.length > 0) iceServers.push({ urls: config.stunUrls });
  if (config.staticTurn) iceServers.push(config.staticTurn);

  if (config.cloudflareTurn) {
    const { keyId, apiToken } = config.cloudflareTurn;
    try {
      const response = await fetcher(
        `https://rtc.live.cloudflare.com/v1/turn/keys/${encodeURIComponent(keyId)}/credentials/generate-ice-servers`,
        {
          method: 'POST',
          headers: { Authorization: `Bearer ${apiToken}`, 'Content-Type': 'application/json' },
          body: JSON.stringify({ ttl: CLOUDFLARE_TTL_SECONDS }),
          signal: AbortSignal.timeout(5_000),
        },
      );
      if (!response.ok) throw new Error(`HTTP ${response.status}`);
      iceServers.push(...readCloudflare((await response.json()) as CloudflareReply));
    } catch (error) {
      log.error('turn.cloudflare-falhou', { motivo: error instanceof Error ? error.message : 'erro' });
    }
  }

  const hasTurn = iceServers.some((server) => server.urls.some((url) => /^turns?:/.test(url)));
  return { iceServers, hasTurn };
};

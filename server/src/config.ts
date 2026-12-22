import type { IceServer } from './protocol.js';

export type Config = {
  port: number;
  /** Cabeçalho em que a hospedagem informa o IP de quem conecta, ou null sem proxy na frente. */
  clientIpHeader: string | null;
  stunUrls: string[];
  staticTurn: IceServer | null;
  cloudflareTurn: { keyId: string; apiToken: string } | null;
};

const list = (value: string | undefined): string[] =>
  (value ?? '').split(',').map((item) => item.trim()).filter(Boolean);

const integer = (name: string, value: string | undefined, fallback: number, min: number, max: number): number => {
  if (value === undefined || value.trim() === '') return fallback;
  const parsed = Number(value);
  if (!Number.isInteger(parsed) || parsed < min || parsed > max) {
    throw new Error(`${name} precisa ser um número inteiro entre ${min} e ${max}.`);
  }
  return parsed;
};

/** O navegador recusa a lista inteira se um endereço estiver malformado, e ninguém conectaria. */
const isTurnUrl = (url: string): boolean => {
  const port = /^turns?:(?:\[[\da-f:]+\]|[a-z\d.-]+)(?::(\d{1,5}))?(?:\?transport=(?:udp|tcp))?$/i.exec(url);
  return port !== null && (port[1] === undefined || (Number(port[1]) >= 1 && Number(port[1]) <= 65_535));
};

export const loadConfig = (env: NodeJS.ProcessEnv): Config => {
  const stunUrls = list(env.STUN_URLS ?? 'stun:stun.l.google.com:19302');
  if (stunUrls.some((url) => !/^stuns?:/.test(url))) throw new Error('STUN_URLS só aceita endereços stun: ou stuns:.');

  const turnUrls = list(env.TURN_URLS);
  const username = env.TURN_USERNAME?.trim();
  const credential = env.TURN_CREDENTIAL?.trim();
  const wrong = turnUrls.find((url) => !isTurnUrl(url));
  if (wrong) throw new Error(`TURN_URLS tem um endereço inválido: ${wrong}. Exemplo: turn:relay.exemplo.com:3478?transport=udp`);
  if (turnUrls.length > 0 && (!username || !credential)) {
    throw new Error('TURN_URLS exige também TURN_USERNAME e TURN_CREDENTIAL.');
  }

  const keyId = env.CLOUDFLARE_TURN_KEY_ID?.trim();
  const apiToken = env.CLOUDFLARE_TURN_API_TOKEN?.trim();
  if (Boolean(keyId) !== Boolean(apiToken)) {
    throw new Error('Preencha CLOUDFLARE_TURN_KEY_ID e CLOUDFLARE_TURN_API_TOKEN juntos.');
  }

  return {
    port: integer('PORT', env.PORT, 8787, 0, 65_535),
    clientIpHeader: env.CLIENT_IP_HEADER?.trim().toLowerCase() || null,
    stunUrls,
    staticTurn: turnUrls.length > 0 && username && credential ? { urls: turnUrls, username, credential } : null,
    cloudflareTurn: keyId && apiToken ? { keyId, apiToken } : null,
  };
};

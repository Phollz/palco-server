/**
 * Contrato entre o app e o servidor de sinalização.
 * Este arquivo é idêntico em server/src/protocol.ts e desktop/src/shared/protocol.ts;
 * um teste do desktop falha se os dois divergirem.
 */

export const MAX_VIEWERS = 5;
export const MAX_PASSWORD_LENGTH = 64;
export const MAX_NICKNAME_LENGTH = 24;
export const MAX_SDP_LENGTH = 48_000;
export const MAX_CANDIDATE_LENGTH = 1_024;
/** Sem I, O, 0 e 1, que se confundem na leitura. 32 símbolos = 40 bits em 8 caracteres. */
export const CODE_ALPHABET = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
export const CODE_PATTERN = /^[A-HJ-NP-Z2-9]{4}-[A-HJ-NP-Z2-9]{4}$/;

export type IceCandidateData = {
  candidate: string;
  sdpMid: string | null;
  sdpMLineIndex: number | null;
  usernameFragment: string | null;
};

export type SignalData =
  | { kind: 'offer'; sdp: string }
  | { kind: 'answer'; sdp: string }
  | { kind: 'ice'; candidate: IceCandidateData }
  /** O viewer pede ao host um novo restartIce(). */
  | { kind: 'restart' };

export type ClientMessage =
  | { type: 'create-room'; password: string | null; maxViewers: number }
  | { type: 'join-room'; code: string; password: string | null; nickname: string }
  | { type: 'approve'; viewerId: string }
  | { type: 'reject'; viewerId: string }
  | { type: 'kick'; viewerId: string }
  | { type: 'set-paused'; paused: boolean }
  /** Sala trancada não recebe pedidos novos; quem já entrou ou já espera continua. */
  | { type: 'set-locked'; locked: boolean }
  | { type: 'signal'; to: string | null; data: SignalData }
  /** Primeira mensagem de uma conexão nova: assume o lugar de uma que caiu. */
  | { type: 'resume'; token: string }
  /** Só pede um pong: é como o app descobre uma conexão que morreu em silêncio. */
  | { type: 'ping' }
  | { type: 'leave' };

export type RoomClosedReason = 'host-ended' | 'host-disconnected';
export type RejectReason = 'host' | 'timeout';

export type ErrorCode =
  | 'bad-message'
  /** A sala não existe mais, ou quem caiu demorou demais para voltar. */
  | 'resume-failed'
  | 'rate-limited'
  | 'invalid-credentials'
  | 'room-full'
  | 'room-locked'
  | 'not-allowed'
  | 'server-busy';

export type RoomMember = { viewerId: string; nickname: string; approved: boolean };

export type ServerMessage =
  | { type: 'room-created'; code: string; maxViewers: number; hasPassword: boolean; iceToken: string; resumeToken: string }
  | { type: 'join-pending'; resumeToken: string }
  | { type: 'join-approved'; viewerId: string; paused: boolean; iceToken: string }
  | { type: 'join-rejected'; reason: RejectReason }
  /** O host voltou: quem está na sala agora, para ele acertar a lista dele. */
  | { type: 'host-resumed'; members: RoomMember[] }
  /** O viewer voltou. `iceToken` só vem se ele já foi aceito, talvez enquanto estava fora. */
  | { type: 'viewer-resumed'; viewerId: string; paused: boolean; iceToken: string | null }
  /** Para o host: esse viewer caiu e voltou, e pode ter perdido uma oferta no caminho. */
  | { type: 'viewer-back'; viewerId: string }
  | { type: 'pong' }
  | { type: 'kicked' }
  | { type: 'room-closed'; reason: RoomClosedReason }
  | { type: 'join-request'; viewerId: string; nickname: string }
  | { type: 'viewer-left'; viewerId: string }
  | { type: 'paused'; paused: boolean }
  | { type: 'signal'; from: string; data: SignalData }
  | { type: 'error'; code: ErrorCode; retryAfterSeconds?: number };

export type IceServer = { urls: string[]; username?: string; credential?: string };
export type IceResponse = { iceServers: IceServer[]; hasTurn: boolean };

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value);

/** Rejeita campos desconhecidos: o formato aceito é exatamente o declarado. */
const hasOnly = (value: Record<string, unknown>, keys: readonly string[]): boolean =>
  Object.keys(value).length === keys.length && keys.every((key) => Object.hasOwn(value, key));

const isText = (value: unknown, max: number, min = 1): value is string =>
  typeof value === 'string' && value.length >= min && value.length <= max;

const isToken = (value: unknown): value is string => typeof value === 'string' && /^[\w-]{43}$/.test(value);

const isId = (value: unknown): value is string => typeof value === 'string' && /^[a-f0-9]{16}$/.test(value);

/** Remove caracteres de controle e invisíveis usados para forjar nomes. */
export const cleanNickname = (value: string): string =>
  value.replace(/[\p{C}\p{Zl}\p{Zp}]/gu, '').replace(/\s+/g, ' ').trim().slice(0, MAX_NICKNAME_LENGTH);

export const normalizeCode = (value: string): string => {
  const raw = value.toUpperCase().replace(/[^A-Z0-9]/g, '').slice(0, 8);
  return raw.length > 4 ? `${raw.slice(0, 4)}-${raw.slice(4)}` : raw;
};

const parsePassword = (value: unknown): string | null | undefined => {
  if (value === null) return null;
  return isText(value, MAX_PASSWORD_LENGTH) ? value : undefined;
};

export const parseSignal = (value: unknown): SignalData | null => {
  if (!isRecord(value)) return null;
  switch (value.kind) {
    case 'offer':
    case 'answer':
      if (!hasOnly(value, ['kind', 'sdp']) || !isText(value.sdp, MAX_SDP_LENGTH)) return null;
      return value.sdp.startsWith('v=0') ? { kind: value.kind, sdp: value.sdp } : null;
    case 'ice': {
      if (!hasOnly(value, ['kind', 'candidate']) || !isRecord(value.candidate)) return null;
      const c = value.candidate;
      if (!hasOnly(c, ['candidate', 'sdpMid', 'sdpMLineIndex', 'usernameFragment'])) return null;
      if (!isText(c.candidate, MAX_CANDIDATE_LENGTH, 0)) return null;
      if (c.sdpMid !== null && !isText(c.sdpMid, 32, 0)) return null;
      if (c.usernameFragment !== null && !isText(c.usernameFragment, 256, 0)) return null;
      const line = c.sdpMLineIndex;
      if (line !== null && !(typeof line === 'number' && Number.isInteger(line) && line >= 0 && line < 32)) return null;
      return {
        kind: 'ice',
        candidate: {
          candidate: c.candidate,
          sdpMid: c.sdpMid,
          sdpMLineIndex: line,
          usernameFragment: c.usernameFragment,
        },
      };
    }
    case 'restart':
      return hasOnly(value, ['kind']) ? { kind: 'restart' } : null;
    default:
      return null;
  }
};

/** Converte texto recebido em mensagem válida, ou null se fugir do contrato. */
export const parseClientMessage = (text: string): ClientMessage | null => {
  let value: unknown;
  try {
    value = JSON.parse(text);
  } catch {
    return null;
  }
  if (!isRecord(value)) return null;

  switch (value.type) {
    case 'create-room': {
      if (!hasOnly(value, ['type', 'password', 'maxViewers'])) return null;
      const password = parsePassword(value.password);
      const max = value.maxViewers;
      if (password === undefined) return null;
      if (typeof max !== 'number' || !Number.isInteger(max) || max < 1 || max > MAX_VIEWERS) return null;
      return { type: 'create-room', password, maxViewers: max };
    }
    case 'join-room': {
      if (!hasOnly(value, ['type', 'code', 'password', 'nickname'])) return null;
      const password = parsePassword(value.password);
      if (password === undefined || typeof value.code !== 'string' || !CODE_PATTERN.test(value.code)) return null;
      if (!isText(value.nickname, MAX_NICKNAME_LENGTH * 4)) return null;
      const nickname = cleanNickname(value.nickname);
      return nickname ? { type: 'join-room', code: value.code, password, nickname } : null;
    }
    case 'approve':
    case 'reject':
    case 'kick':
      if (!hasOnly(value, ['type', 'viewerId']) || !isId(value.viewerId)) return null;
      return { type: value.type, viewerId: value.viewerId };
    case 'set-paused':
      if (!hasOnly(value, ['type', 'paused']) || typeof value.paused !== 'boolean') return null;
      return { type: 'set-paused', paused: value.paused };
    case 'set-locked':
      if (!hasOnly(value, ['type', 'locked']) || typeof value.locked !== 'boolean') return null;
      return { type: 'set-locked', locked: value.locked };
    case 'signal': {
      if (!hasOnly(value, ['type', 'to', 'data'])) return null;
      if (value.to !== null && !isId(value.to)) return null;
      const data = parseSignal(value.data);
      return data ? { type: 'signal', to: value.to, data } : null;
    }
    case 'resume':
      return hasOnly(value, ['type', 'token']) && isToken(value.token) ? { type: 'resume', token: value.token } : null;
    case 'ping':
    case 'leave':
      return hasOnly(value, ['type']) ? { type: value.type } : null;
    default:
      return null;
  }
};

const ERROR_CODES: readonly string[] = [
  'bad-message', 'resume-failed', 'rate-limited', 'invalid-credentials', 'room-full', 'room-locked', 'not-allowed', 'server-busy',
] satisfies ErrorCode[];

const parseMember = (value: unknown): RoomMember | null => {
  if (!isRecord(value) || !isId(value.viewerId) || typeof value.nickname !== 'string' || typeof value.approved !== 'boolean') return null;
  return { viewerId: value.viewerId, nickname: cleanNickname(value.nickname) || 'Sem nome', approved: value.approved };
};

/**
 * O outro sentido. Campos a mais são ignorados de propósito: um servidor mais novo pode mandar algo que
 * este app ainda não conhece, e isso não é motivo para derrubar a transmissão.
 */
export const parseServerMessage = (text: string): ServerMessage | null => {
  let value: unknown;
  try {
    value = JSON.parse(text);
  } catch {
    return null;
  }
  if (!isRecord(value)) return null;
  const { type } = value;
  switch (type) {
    case 'room-created': {
      const { code, maxViewers, hasPassword, iceToken, resumeToken } = value;
      if (typeof code !== 'string' || !CODE_PATTERN.test(code) || typeof hasPassword !== 'boolean') return null;
      if (typeof maxViewers !== 'number' || !Number.isInteger(maxViewers) || maxViewers < 1 || maxViewers > MAX_VIEWERS) return null;
      return isToken(iceToken) && isToken(resumeToken) ? { type, code, maxViewers, hasPassword, iceToken, resumeToken } : null;
    }
    case 'join-pending':
      return isToken(value.resumeToken) ? { type, resumeToken: value.resumeToken } : null;
    case 'join-approved': {
      const { viewerId, paused, iceToken } = value;
      return isId(viewerId) && typeof paused === 'boolean' && isToken(iceToken) ? { type, viewerId, paused, iceToken } : null;
    }
    case 'viewer-resumed': {
      const { viewerId, paused, iceToken } = value;
      if (!isId(viewerId) || typeof paused !== 'boolean') return null;
      return iceToken === null || isToken(iceToken) ? { type, viewerId, paused, iceToken } : null;
    }
    case 'host-resumed': {
      if (!Array.isArray(value.members)) return null;
      return { type, members: value.members.map(parseMember).filter((member) => member !== null) };
    }
    case 'join-rejected':
      return { type, reason: value.reason === 'timeout' ? 'timeout' : 'host' };
    case 'room-closed':
      return { type, reason: value.reason === 'host-ended' ? 'host-ended' : 'host-disconnected' };
    case 'join-request': {
      const member = parseMember({ ...value, approved: false });
      return member && { type, viewerId: member.viewerId, nickname: member.nickname };
    }
    case 'viewer-left':
    case 'viewer-back':
      return isId(value.viewerId) ? { type, viewerId: value.viewerId } : null;
    case 'paused':
      return typeof value.paused === 'boolean' ? { type, paused: value.paused } : null;
    case 'signal': {
      const data = parseSignal(value.data);
      return data && isId(value.from) ? { type, from: value.from, data } : null;
    }
    case 'error': {
      if (typeof value.code !== 'string' || !ERROR_CODES.includes(value.code)) return null;
      const seconds = value.retryAfterSeconds;
      const code = value.code as ErrorCode;
      return typeof seconds === 'number' && Number.isFinite(seconds) ? { type, code, retryAfterSeconds: seconds } : { type, code };
    }
    case 'kicked':
    case 'pong':
      return { type };
    default:
      return null;
  }
};

/** A configuração de rede vai direto para o RTCPeerConnection, que lança erro com um endereço malformado. */
export const parseIceResponse = (value: unknown): IceResponse | null => {
  if (!isRecord(value) || !Array.isArray(value.iceServers)) return null;
  const iceServers = value.iceServers.flatMap((entry: unknown): IceServer[] => {
    if (!isRecord(entry) || !Array.isArray(entry.urls)) return [];
    const urls = entry.urls.filter((url: unknown): url is string => typeof url === 'string' && /^(stun|turn)s?:[^\s]+$/.test(url));
    if (urls.length === 0) return [];
    const { username, credential } = entry;
    return [typeof username === 'string' && typeof credential === 'string' ? { urls, username, credential } : { urls }];
  });
  return { iceServers, hasTurn: iceServers.some((server) => server.urls.some((url) => /^turns?:/.test(url))) };
};

/**
 * Contrato entre o app e o servidor de sinalização.
 * Este arquivo é idêntico em server/src/protocol.ts e desktop/src/shared/protocol.ts;
 * um teste do desktop falha se os dois divergirem.
 */

export const MAX_VIEWERS = 5;
/** Chamada de áudio: cada pessoa fala direto com todas as outras, e mais que isto pesaria na internet de quem fala. */
export const MAX_PARTICIPANTS = 8;
/** Depois de aparar as pontas. */
export const MAX_CHAT_LENGTH = 500;
export const CHAT_HISTORY = 50;
/** Mensagens que cada pessoa pode mandar a cada `CHAT_WINDOW_MS`. */
export const CHAT_BURST = 5;
export const CHAT_WINDOW_MS = 5_000;
/** Marcações na tela que cada pessoa pode fazer a cada `MARK_WINDOW_MS`. */
export const MARK_BURST = 2;
export const MARK_WINDOW_MS = 1_000;
/** Pacotes de desenho que cada pessoa pode mandar a cada `INK_WINDOW_MS`. */
export const INK_BURST = 20;
export const INK_WINDOW_MS = 1_000;
/** Pontos em um pacote, e em um traço inteiro. Quem segue desenhando começa outro traço no mesmo lugar. */
export const MAX_INK_BATCH = 32;
export const MAX_STROKE_POINTS = 512;
/** Um arquivo oferecido no chat. Os bytes nunca passam pelo servidor: aqui só se combina o que é e quem tem. */
export const MAX_FILE_BYTES = 250 * 1024 * 1024;
export const MAX_FILE_NAME_LENGTH = 120;
/** Arquivos que cada pessoa pode oferecer a cada `OFFER_WINDOW_MS`, e manter oferecidos ao mesmo tempo. */
export const OFFER_BURST = 10;
export const OFFER_WINDOW_MS = 10_000;
export const MAX_OPEN_OFFERS = 30;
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
  /** Pede ao outro lado uma rota nova. */
  | { kind: 'restart' }
  /** Numa chamada, só um lado de cada par oferece. O outro pede uma oferta nova com isto. */
  | { kind: 'renegotiate' };

/** O que cada pessoa escolhe receber, sem mexer no vídeo das outras: original, até 720p ou até 480p. */
export type ViewQuality = 'original' | 'economy' | 'light';

/** O que se conta de um arquivo antes de alguém querer baixar. `transferId`: escolhido por quem oferece. */
export type FileInfo = { transferId: string; name: string; size: number; mimeType: string; sha256: string };

/**
 * `extras`, `file:*`, `ink*` e o `veiled` de `set-paused` chegaram na 0.6.0, e só vão para quem respondeu com `extras`.
 * `view-quality`, `set-marks` e `mark` chegaram na 0.5.0. Um servidor anterior expulsa quem manda o que ele não
 * conhece: o app só usa as três depois de ver `tools` (quem transmite) ou `marks` (quem assiste) na resposta dele.
 */
export type ClientMessage =
  /** `nickname`: como o host aparece no chat. O app 0.3.0 não manda. */
  | { type: 'create-room'; password: string | null; maxViewers: number; nickname?: string }
  | { type: 'create-call'; password: string | null; nickname: string; maxParticipants: number; autoApprove: boolean }
  | { type: 'join-call'; code: string; password: string | null; nickname: string }
  | { type: 'join-room'; code: string; password: string | null; nickname: string }
  | { type: 'approve'; viewerId: string }
  | { type: 'reject'; viewerId: string }
  | { type: 'kick'; viewerId: string }
  /** `veiled`: foi o escudo de privacidade que pausou, e não a pessoa. */
  | { type: 'set-paused'; paused: boolean; veiled?: boolean }
  /** Este app conhece as mensagens da 0.6.0. */
  | { type: 'extras' }
  | ({ type: 'file:offer' } & FileInfo)
  /** Quem ofereceu voltou atrás. */
  | { type: 'file:withdraw'; transferId: string }
  /** Mais um pedaço de um traço: x, y, x, y… de 0 a 1. `stroke`: qual traço desta pessoa. */
  | { type: 'ink'; stroke: number; points: number[] }
  /** Quem transmite apaga os desenhos de todos. */
  | { type: 'ink:clear' }
  /** Sala trancada não recebe pedidos novos; quem já entrou ou já espera continua. */
  | { type: 'set-locked'; locked: boolean }
  /** Só na chamada: quem acerta o código e a senha entra sem esperar. */
  | { type: 'set-auto-approve'; on: boolean }
  | { type: 'call-status'; muted: boolean; deafened: boolean }
  /** Uma transmissão por chamada. `replace` toma o lugar da que estiver no ar. */
  | { type: 'share'; on: boolean; replace: boolean }
  | { type: 'chat:send'; text: string }
  | { type: 'view-quality'; view: ViewQuality }
  /** Quem transmite deixa, ou não, apontarem lugares na tela. */
  | { type: 'set-marks'; on: boolean }
  /** Um lugar da imagem, de 0 a 1 em cada direção, sem contar as barras pretas em volta. */
  | { type: 'mark'; x: number; y: number }
  | { type: 'signal'; to: string | null; data: SignalData }
  /** Primeira mensagem de uma conexão nova: assume o lugar de uma que caiu. */
  | { type: 'resume'; token: string }
  /** Só pede um pong: é como o app descobre uma conexão que morreu em silêncio. */
  | { type: 'ping' }
  | { type: 'leave' };

export type RoomClosedReason = 'host-ended' | 'host-disconnected';
export type RejectReason = 'host' | 'timeout';

export type RoomKind = 'live' | 'call';

export type ErrorCode =
  | 'bad-message'
  | 'chat-rate-limited'
  | 'chat-invalid'
  /** Outra pessoa já transmite nesta chamada. */
  | 'share-busy'
  | 'share-rate-limited'
  /** A sala não existe mais, ou quem caiu demorou demais para voltar. */
  | 'resume-failed'
  | 'rate-limited'
  | 'invalid-credentials'
  | 'room-full'
  | 'room-locked'
  | 'not-allowed'
  | 'server-busy';

export type ChatEvent = 'joined' | 'left' | 'share-started' | 'share-stopped';
/** Tudo aqui é preenchido pelo servidor; de quem escreve, só vem o texto. */
export type ChatEntry =
  | { kind: 'message'; id: string; at: number; senderId: string; senderName: string; text: string }
  /** `gone`: quem ofereceu saiu ou desistiu, e não há mais de quem baixar. */
  | { kind: 'file'; id: string; at: number; senderId: string; senderName: string; file: FileInfo; gone: boolean }
  | { kind: 'event'; id: string; at: number; event: ChatEvent; name: string };

/** `online`: false enquanto a pessoa está fora do ar, dentro do prazo para voltar. */
export type CallMember = {
  id: string;
  nickname: string;
  muted: boolean;
  deafened: boolean;
  online: boolean;
  view: ViewQuality;
  /** O app desta pessoa conhece as mensagens da 0.6.0. */
  extras?: true;
};
/** A chamada inteira, do ponto de vista de quem recebe. Vai de novo a cada mudança: não há diferença a acumular. */
export type CallRoom = {
  code: string;
  self: string;
  owner: string;
  hasPassword: boolean;
  maxParticipants: number;
  locked: boolean;
  autoApprove: boolean;
  /** Quem transmite a tela agora. */
  sharer: string | null;
  /** O servidor entende as mensagens da 0.5.0. */
  tools: boolean;
  /** O servidor entende as da 0.6.0. */
  extras?: true;
  /** Se quem transmite deixa apontar na tela. null: o app dessa pessoa é antigo e não conhece as mensagens da 0.5.0. */
  marks: boolean | null;
  members: CallMember[];
  /** Quem espera na porta. Só o dono recebe. */
  waiting: { id: string; nickname: string }[];
  iceToken: string;
};

export type RoomMember = { viewerId: string; nickname: string; approved: boolean; view: ViewQuality };

export type ServerMessage =
  | { type: 'room-created'; code: string; maxViewers: number; hasPassword: boolean; iceToken: string; resumeToken: string; tools: boolean; extras?: true }
  | { type: 'join-pending'; resumeToken: string }
  /** `marks`: como em `CallRoom`. `extras`: o servidor e o app do host entendem as mensagens da 0.6.0. */
  | { type: 'join-approved'; viewerId: string; paused: boolean; veiled?: true; iceToken: string; marks: boolean | null; extras?: true }
  | { type: 'join-rejected'; reason: RejectReason }
  /** O host voltou: quem está na sala agora, para ele acertar a lista dele. */
  | { type: 'host-resumed'; members: RoomMember[] }
  /** O viewer voltou. `iceToken` só vem se ele já foi aceito, talvez enquanto estava fora. */
  | { type: 'viewer-resumed'; viewerId: string; paused: boolean; veiled?: true; iceToken: string | null; marks: boolean | null; extras?: true }
  | ({ type: 'call-room' } & CallRoom)
  /** Quem acabou de entrar ou voltar recebe a conversa guardada; depois, uma entrada por vez. */
  /** `self`: o id de quem recebe, para reconhecer as próprias mensagens. */
  | { type: 'chat:history'; self: string; entries: ChatEntry[] }
  | { type: 'chat:message'; entry: ChatEntry }
  /** Ninguém mais baixa estes. Para quem acabou de oferecer, quer dizer que o servidor recusou. */
  | { type: 'file:gone'; transferIds: string[] }
  /** Esta pessoa caiu e voltou, e pode ter perdido uma oferta no caminho. */
  | { type: 'viewer-back'; viewerId: string }
  | { type: 'pong' }
  | { type: 'kicked' }
  | { type: 'room-closed'; reason: RoomClosedReason }
  | { type: 'join-request'; viewerId: string; nickname: string }
  | { type: 'viewer-left'; viewerId: string }
  | { type: 'paused'; paused: boolean; veiled?: true }
  | { type: 'view-quality'; viewerId: string; view: ViewQuality }
  | { type: 'marks'; on: boolean }
  | { type: 'mark'; from: string; name: string; x: number; y: number }
  | { type: 'ink'; from: string; name: string; stroke: number; points: number[] }
  | { type: 'ink:clear' }
  | { type: 'signal'; from: string; data: SignalData }
  /** `kind`: o código e a senha estão certos, mas a sala é do outro tipo. */
  | { type: 'error'; code: ErrorCode; retryAfterSeconds?: number; kind?: RoomKind };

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

/** Uma posição na imagem: de uma borda à outra. */
const isFraction = (value: unknown): value is number => typeof value === 'number' && value >= 0 && value <= 1;

const VIEW_QUALITIES: readonly unknown[] = ['original', 'economy', 'light'] satisfies ViewQuality[];
const isView = (value: unknown): value is ViewQuality => VIEW_QUALITIES.includes(value);
/** Um servidor ou um app anterior não diz: vale a original. */
const parseView = (value: unknown): ViewQuality => (isView(value) ? value : 'original');
const parseMarks = (value: unknown): boolean | null => (typeof value === 'boolean' ? value : null);

const isId = (value: unknown): value is string => typeof value === 'string' && /^[a-f0-9]{16}$/.test(value);

const isCount = (value: unknown, max: number): value is number => typeof value === 'number' && Number.isInteger(value) && value >= 0 && value <= max;

/** Um pedaço de traço: pares de x e y, todos dentro da imagem. */
const isInk = (value: unknown): value is number[] =>
  Array.isArray(value) && value.length >= 2 && value.length <= MAX_INK_BATCH * 2 && value.length % 2 === 0 && value.every(isFraction);

const MAX_STROKE_ID = 0xffff;

/** Remove caracteres de controle e invisíveis usados para forjar nomes. */
export const cleanNickname = (value: string): string =>
  value.replace(/[\p{C}\p{Zl}\p{Zp}]/gu, '').replace(/\s+/g, ' ').trim().slice(0, MAX_NICKNAME_LENGTH);

/** Tira caracteres de controle e os que invertem a direção do texto. A quebra de linha fica. */
export const cleanChatText = (value: string): string =>
  value.replace(/\r\n?/g, '\n').replace(/[^\P{Cc}\n]|[\u202A-\u202E\u2066-\u2069]/gu, '').trim();

/** Nomes que o Windows guarda para aparelhos, com qualquer extensão. */
const RESERVED_NAME = /^(con|prn|aux|nul|com\d|lpt\d)(\.|$)/i;

/**
 * Um nome que vira arquivo no PC de outra pessoa: sem pasta, sem caractere que o Windows recusa, e sem os invisíveis
 * que trocam a ordem das letras e fazem um programa parecer uma foto. null: não sobrou nome nenhum.
 */
export const cleanFileName = (value: string): string | null => {
  const last = value.split(/[\\/]/).at(-1) ?? '';
  const name = last.replace(/[\p{C}\p{Zl}\p{Zp}]/gu, '').replace(/[<>:"|?*]/g, '_').replace(/\s+/g, ' ').trim().replace(/[. ]+$/, '');
  if (!name) return null;
  const safe = RESERVED_NAME.test(name) ? `_${name}` : name;
  if (safe.length <= MAX_FILE_NAME_LENGTH) return safe;
  // O fim diz o que o arquivo é, e não pode sumir no corte.
  const dot = safe.lastIndexOf('.');
  const extension = dot > 0 && safe.length - dot <= 16 ? safe.slice(dot) : '';
  return safe.slice(0, MAX_FILE_NAME_LENGTH - extension.length).trimEnd() + extension;
};

const parseFile = (value: Record<string, unknown>): FileInfo | null => {
  const { transferId, name, size, mimeType, sha256 } = value;
  if (!isId(transferId) || !isText(name, MAX_FILE_NAME_LENGTH * 4) || !isCount(size, MAX_FILE_BYTES) || size === 0) return null;
  if (!isText(mimeType, 100, 0) || !/^[\w.+/-]*$/.test(mimeType) || typeof sha256 !== 'string' || !/^[a-f0-9]{64}$/.test(sha256)) return null;
  const clean = cleanFileName(name);
  return clean ? { transferId, name: clean, size, mimeType, sha256 } : null;
};

export const normalizeCode = (value: string): string => {
  const raw = value.toUpperCase().replace(/[^A-Z0-9]/g, '').slice(0, 8);
  return raw.length > 4 ? `${raw.slice(0, 4)}-${raw.slice(4)}` : raw;
};

const parseNickname = (value: unknown): string | null => (isText(value, MAX_NICKNAME_LENGTH * 4) ? cleanNickname(value) || null : null);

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
    case 'renegotiate':
      return hasOnly(value, ['kind']) ? { kind: value.kind } : null;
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
      const named = value.nickname !== undefined;
      if (!hasOnly(value, ['type', 'password', 'maxViewers', ...(named ? ['nickname'] : [])])) return null;
      const nickname = named ? parseNickname(value.nickname) : null;
      const password = parsePassword(value.password);
      const max = value.maxViewers;
      if (password === undefined) return null;
      if (typeof max !== 'number' || !Number.isInteger(max) || max < 1 || max > MAX_VIEWERS) return null;
      return { type: 'create-room', password, maxViewers: max, ...(nickname && { nickname }) };
    }
    case 'create-call': {
      if (!hasOnly(value, ['type', 'password', 'nickname', 'maxParticipants', 'autoApprove'])) return null;
      const password = parsePassword(value.password);
      const nickname = parseNickname(value.nickname);
      const max = value.maxParticipants;
      if (password === undefined || !nickname || typeof value.autoApprove !== 'boolean') return null;
      if (typeof max !== 'number' || !Number.isInteger(max) || max < 2 || max > MAX_PARTICIPANTS) return null;
      return { type: 'create-call', password, nickname, maxParticipants: max, autoApprove: value.autoApprove };
    }
    case 'join-room':
    case 'join-call': {
      if (!hasOnly(value, ['type', 'code', 'password', 'nickname'])) return null;
      const password = parsePassword(value.password);
      if (password === undefined || typeof value.code !== 'string' || !CODE_PATTERN.test(value.code)) return null;
      const nickname = parseNickname(value.nickname);
      return nickname ? { type: value.type, code: value.code, password, nickname } : null;
    }
    case 'approve':
    case 'reject':
    case 'kick':
      if (!hasOnly(value, ['type', 'viewerId']) || !isId(value.viewerId)) return null;
      return { type: value.type, viewerId: value.viewerId };
    case 'set-paused':
      if (typeof value.paused !== 'boolean') return null;
      if (value.veiled === undefined) return hasOnly(value, ['type', 'paused']) ? { type: 'set-paused', paused: value.paused } : null;
      if (!hasOnly(value, ['type', 'paused', 'veiled']) || typeof value.veiled !== 'boolean') return null;
      return { type: 'set-paused', paused: value.paused, veiled: value.veiled };
    case 'file:offer': {
      const file = hasOnly(value, ['type', 'transferId', 'name', 'size', 'mimeType', 'sha256']) ? parseFile(value) : null;
      return file && { type: 'file:offer', ...file };
    }
    case 'file:withdraw':
      return hasOnly(value, ['type', 'transferId']) && isId(value.transferId) ? { type: 'file:withdraw', transferId: value.transferId } : null;
    case 'ink':
      if (!hasOnly(value, ['type', 'stroke', 'points']) || !isCount(value.stroke, MAX_STROKE_ID) || !isInk(value.points)) return null;
      return { type: 'ink', stroke: value.stroke, points: value.points };
    case 'set-locked':
      if (!hasOnly(value, ['type', 'locked']) || typeof value.locked !== 'boolean') return null;
      return { type: 'set-locked', locked: value.locked };
    case 'set-auto-approve':
      if (!hasOnly(value, ['type', 'on']) || typeof value.on !== 'boolean') return null;
      return { type: 'set-auto-approve', on: value.on };
    case 'call-status':
      if (!hasOnly(value, ['type', 'muted', 'deafened']) || typeof value.muted !== 'boolean' || typeof value.deafened !== 'boolean') return null;
      return { type: 'call-status', muted: value.muted, deafened: value.deafened };
    case 'share':
      if (!hasOnly(value, ['type', 'on', 'replace']) || typeof value.on !== 'boolean' || typeof value.replace !== 'boolean') return null;
      return { type: 'share', on: value.on, replace: value.replace };
    case 'chat:send':
      // O tamanho certo é conferido na sala, com um aviso: só o absurdo é tratado como abuso.
      return hasOnly(value, ['type', 'text']) && isText(value.text, MAX_CHAT_LENGTH * 8, 0) ? { type: 'chat:send', text: value.text } : null;
    case 'view-quality':
      return hasOnly(value, ['type', 'view']) && isView(value.view) ? { type: 'view-quality', view: value.view } : null;
    case 'set-marks':
      return hasOnly(value, ['type', 'on']) && typeof value.on === 'boolean' ? { type: 'set-marks', on: value.on } : null;
    case 'mark':
      return hasOnly(value, ['type', 'x', 'y']) && isFraction(value.x) && isFraction(value.y) ? { type: 'mark', x: value.x, y: value.y } : null;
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
    case 'extras':
    case 'ink:clear':
      return hasOnly(value, ['type']) ? { type: value.type } : null;
    default:
      return null;
  }
};

const ERROR_CODES: readonly string[] = [
  'bad-message', 'resume-failed', 'rate-limited', 'invalid-credentials', 'room-full', 'room-locked', 'not-allowed', 'server-busy',
  'chat-rate-limited', 'chat-invalid', 'share-busy', 'share-rate-limited',
] satisfies ErrorCode[];

/** Só aparece quando vale: assim, o que vem de um servidor anterior continua com a forma de sempre. */
const parseExtras = (value: Record<string, unknown>): { extras?: true } => (value.extras === true ? { extras: true } : {});
const parseVeiled = (value: Record<string, unknown>): { veiled?: true } => (value.veiled === true ? { veiled: true } : {});

const parseMember = (value: unknown): RoomMember | null => {
  if (!isRecord(value) || !isId(value.viewerId) || typeof value.nickname !== 'string' || typeof value.approved !== 'boolean') return null;
  return { viewerId: value.viewerId, nickname: cleanNickname(value.nickname) || 'Sem nome', approved: value.approved, view: parseView(value.view) };
};

const parseCallMember = (value: unknown): CallMember | null => {
  if (!isRecord(value) || !isId(value.id) || typeof value.nickname !== 'string') return null;
  return { id: value.id, nickname: cleanNickname(value.nickname) || 'Sem nome', muted: value.muted === true, deafened: value.deafened === true, online: value.online !== false, view: parseView(value.view), ...parseExtras(value) };
};

const parseCallRoom = (value: Record<string, unknown>): CallRoom | null => {
  const { code, self, owner, sharer, maxParticipants, iceToken, members, waiting } = value;
  if (typeof code !== 'string' || !CODE_PATTERN.test(code) || !isId(self) || !isId(owner) || !isToken(iceToken)) return null;
  if (typeof maxParticipants !== 'number' || !Array.isArray(members) || !Array.isArray(waiting)) return null;
  return {
    code,
    self,
    owner,
    hasPassword: value.hasPassword === true,
    maxParticipants,
    locked: value.locked === true,
    autoApprove: value.autoApprove === true,
    sharer: isId(sharer) ? sharer : null,
    tools: value.tools === true,
    ...parseExtras(value),
    marks: parseMarks(value.marks),
    members: members.map(parseCallMember).filter((member) => member !== null),
    waiting: waiting.map(parseCallMember).flatMap((member) => (member ? [{ id: member.id, nickname: member.nickname }] : [])),
    iceToken,
  };
};

const CHAT_EVENTS: readonly string[] = ['joined', 'left', 'share-started', 'share-stopped'] satisfies ChatEvent[];

const parseChatEntry = (value: unknown): ChatEntry | null => {
  if (!isRecord(value) || !isId(value.id) || typeof value.at !== 'number' || !Number.isFinite(value.at)) return null;
  const { kind, id, at } = value;
  if (kind === 'message') {
    if (!isId(value.senderId) || typeof value.senderName !== 'string' || !isText(value.text, MAX_CHAT_LENGTH)) return null;
    return { kind, id, at, senderId: value.senderId, senderName: cleanNickname(value.senderName) || 'Sem nome', text: value.text };
  }
  if (kind === 'file') {
    const file = isRecord(value.file) ? parseFile(value.file) : null;
    if (!file || !isId(value.senderId) || typeof value.senderName !== 'string') return null;
    return { kind, id, at, senderId: value.senderId, senderName: cleanNickname(value.senderName) || 'Sem nome', file, gone: value.gone === true };
  }
  if (kind !== 'event' || typeof value.event !== 'string' || !CHAT_EVENTS.includes(value.event) || typeof value.name !== 'string') return null;
  return { kind, id, at, event: value.event as ChatEvent, name: cleanNickname(value.name) || 'Sem nome' };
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
      return isToken(iceToken) && isToken(resumeToken) ? { type, code, maxViewers, hasPassword, iceToken, resumeToken, tools: value.tools === true, ...parseExtras(value) } : null;
    }
    case 'join-pending':
      return isToken(value.resumeToken) ? { type, resumeToken: value.resumeToken } : null;
    case 'join-approved': {
      const { viewerId, paused, iceToken } = value;
      return isId(viewerId) && typeof paused === 'boolean' && isToken(iceToken) ? { type, viewerId, paused, iceToken, marks: parseMarks(value.marks), ...parseVeiled(value), ...parseExtras(value) } : null;
    }
    case 'viewer-resumed': {
      const { viewerId, paused, iceToken } = value;
      if (!isId(viewerId) || typeof paused !== 'boolean') return null;
      return iceToken === null || isToken(iceToken) ? { type, viewerId, paused, iceToken, marks: parseMarks(value.marks), ...parseVeiled(value), ...parseExtras(value) } : null;
    }
    case 'host-resumed': {
      if (!Array.isArray(value.members)) return null;
      return { type, members: value.members.map(parseMember).filter((member) => member !== null) };
    }
    case 'call-room': {
      const room = parseCallRoom(value);
      return room && { type, ...room };
    }
    case 'chat:history':
      if (!Array.isArray(value.entries) || !isId(value.self)) return null;
      return { type, self: value.self, entries: value.entries.map(parseChatEntry).filter((entry) => entry !== null) };
    case 'chat:message': {
      const entry = parseChatEntry(value.entry);
      return entry && { type, entry };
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
      return typeof value.paused === 'boolean' ? { type, paused: value.paused, ...parseVeiled(value) } : null;
    case 'file:gone':
      return Array.isArray(value.transferIds) ? { type, transferIds: value.transferIds.filter(isId) } : null;
    case 'ink':
      if (!isId(value.from) || typeof value.name !== 'string' || !isCount(value.stroke, MAX_STROKE_ID) || !isInk(value.points)) return null;
      return { type, from: value.from, name: cleanNickname(value.name) || 'Sem nome', stroke: value.stroke, points: value.points };
    case 'view-quality':
      return isId(value.viewerId) && isView(value.view) ? { type, viewerId: value.viewerId, view: value.view } : null;
    case 'marks':
      return typeof value.on === 'boolean' ? { type, on: value.on } : null;
    case 'mark':
      if (!isId(value.from) || typeof value.name !== 'string' || !isFraction(value.x) || !isFraction(value.y)) return null;
      return { type, from: value.from, name: cleanNickname(value.name) || 'Sem nome', x: value.x, y: value.y };
    case 'signal': {
      const data = parseSignal(value.data);
      return data && isId(value.from) ? { type, from: value.from, data } : null;
    }
    case 'error': {
      if (typeof value.code !== 'string' || !ERROR_CODES.includes(value.code)) return null;
      const seconds = value.retryAfterSeconds;
      const code = value.code as ErrorCode;
      const { kind } = value;
      return {
        type,
        code,
        ...(typeof seconds === 'number' && Number.isFinite(seconds) && { retryAfterSeconds: seconds }),
        ...((kind === 'live' || kind === 'call') && { kind }),
      };
    }
    case 'kicked':
    case 'pong':
    case 'ink:clear':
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

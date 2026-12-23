import { createHash, randomBytes, randomInt, timingSafeEqual } from 'node:crypto';
import { CHAT_HISTORY, CODE_ALPHABET, type ChatEntry, type RoomKind, type ServerMessage, type ViewQuality } from './protocol.js';

export type Peer = { id: string; send: (message: ServerMessage) => void };
/** `extras`: o app desta pessoa disse que conhece as mensagens da 0.6.0. */
export type Viewer = Peer & { nickname: string; approved: boolean; askedAt: number; muted: boolean; deafened: boolean; view: ViewQuality; extras: boolean };

type PasswordHash = { salt: Buffer; hash: Buffer };

export type Room = {
  /** Identifica a sala nos registros do servidor, onde o código não pode aparecer. */
  id: string;
  createdAt: number;
  code: string;
  kind: RoomKind;
  /** Quem criou a sala. Na chamada, ele também está em `viewers`, já aprovado, e o posto passa adiante se ele sair. */
  host: Peer & { nickname: string; extras: boolean };
  password: PasswordHash | null;
  maxViewers: number;
  paused: boolean;
  /** Pausada pelo escudo de privacidade de quem transmite. */
  veiled: boolean;
  locked: boolean;
  autoApprove: boolean;
  sharer: string | null;
  /** Se quem transmite deixa apontar na tela. null até o app dessa pessoa dizer: os anteriores à 0.5.0 nunca dizem. */
  marks: boolean | null;
  viewers: Map<string, Viewer>;
  /** Só na memória, e só as últimas: some junto com a sala. */
  chat: ChatEntry[];
  /** Quem ofereceu cada arquivo que ainda dá para baixar. Os arquivos em si nunca passam por aqui. */
  files: Map<string, string>;
  /** false quando quem transmite usa o app 0.3.0, que não mostra o chat: ninguém pode falar sozinho sem saber. */
  hasChat: boolean;
};

type RoomOptions = Pick<Room, 'kind' | 'host' | 'maxViewers' | 'autoApprove' | 'hasChat'> & { password: string | null };

/** Pedidos aguardando ao mesmo tempo, para ninguém inundar a tela do host. */
export const MAX_PENDING = 8;
/** Cabe uma casa com alguns amigos, e uma pessoa só não ocupa a fila inteira. */
export const MAX_PENDING_PER_IP = 3;

export const newId = (): string => randomBytes(8).toString('hex');
export const newToken = (): string => randomBytes(32).toString('base64url');

const digest = (password: string, salt: Buffer): Buffer => createHash('sha256').update(salt).update(password).digest();

/** SHA-256 com sal aleatório. O texto puro nunca é guardado. */
export const hashPassword = (password: string): PasswordHash => {
  const salt = randomBytes(16);
  return { salt, hash: digest(password, salt) };
};

export const checkPassword = (stored: PasswordHash | null, given: string | null): boolean => {
  if (!stored) return true;
  return timingSafeEqual(stored.hash, digest(given ?? '', stored.salt));
};

export const generateCode = (): string => {
  const pick = () => Array.from({ length: 4 }, () => CODE_ALPHABET[randomInt(CODE_ALPHABET.length)]).join('');
  return `${pick()}-${pick()}`;
};

export class RoomStore {
  private readonly rooms = new Map<string, Room>();

  constructor(private readonly maxRooms = 500) {}

  create({ password, ...options }: RoomOptions): Room | null {
    if (this.rooms.size >= this.maxRooms) return null;
    let code = generateCode();
    while (this.rooms.has(code)) code = generateCode();
    const room: Room = {
      id: randomBytes(3).toString('hex'),
      createdAt: Date.now(),
      code,
      ...options,
      password: password ? hashPassword(password) : null,
      paused: false,
      veiled: false,
      locked: false,
      sharer: null,
      marks: null,
      viewers: new Map(),
      chat: [],
      files: new Map(),
    };
    this.rooms.set(code, room);
    return room;
  }

  find(code: string): Room | undefined {
    return this.rooms.get(code);
  }

  destroy(room: Room): void {
    this.rooms.delete(room.code);
    room.viewers.clear();
    room.chat.length = 0;
    room.files.clear();
  }

  all(): Room[] {
    return [...this.rooms.values()];
  }
}

type NewEntry = ChatEntry extends infer E ? (E extends ChatEntry ? Omit<E, 'id' | 'at'> : never) : never;

export const remember = (room: Room, entry: NewEntry): ChatEntry => {
  const saved: ChatEntry = { ...entry, id: newId(), at: Date.now() };
  room.chat.push(saved);
  if (room.chat.length > CHAT_HISTORY) room.chat.shift();
  return saved;
};

/** Quem participa de verdade: nunca quem ainda espera na porta. */
export const audience = (room: Room): Peer[] => [...(room.kind === 'live' ? [room.host] : []), ...[...room.viewers.values()].filter((v) => v.approved)];

/**
 * Na transmissão, quem assiste só tem conexão com o host: o arquivo de um espectador não chegaria aos outros, e oferecer
 * a eles seria mentira. Na chamada, todos falam direto com todos.
 */
export const canSee = (room: Room, personId: string, entry: ChatEntry): boolean =>
  entry.kind !== 'file' || room.kind === 'call' || [entry.senderId, personId].includes(room.host.id) || personId === entry.senderId;

export const approvedCount = (room: Room): number => [...room.viewers.values()].filter((v) => v.approved).length;
export const pendingCount = (room: Room): number => room.viewers.size - approvedCount(room);

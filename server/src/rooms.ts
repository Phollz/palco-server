import { createHash, randomBytes, randomInt, timingSafeEqual } from 'node:crypto';
import { CHAT_HISTORY, CODE_ALPHABET, type ChatEntry, type RoomKind, type ServerMessage } from './protocol.js';

export type Peer = { id: string; send: (message: ServerMessage) => void };
export type Viewer = Peer & { nickname: string; approved: boolean; askedAt: number; muted: boolean; deafened: boolean };

type PasswordHash = { salt: Buffer; hash: Buffer };

export type Room = {
  /** Identifica a sala nos registros do servidor, onde o código não pode aparecer. */
  id: string;
  createdAt: number;
  code: string;
  kind: RoomKind;
  /** Quem criou a sala. Na chamada, ele também está em `viewers`, já aprovado, e o posto passa adiante se ele sair. */
  host: Peer & { nickname: string };
  password: PasswordHash | null;
  maxViewers: number;
  paused: boolean;
  locked: boolean;
  autoApprove: boolean;
  sharer: string | null;
  viewers: Map<string, Viewer>;
  /** Só na memória, e só as últimas: some junto com a sala. */
  chat: ChatEntry[];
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
      locked: false,
      sharer: null,
      viewers: new Map(),
      chat: [],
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

export const approvedCount = (room: Room): number => [...room.viewers.values()].filter((v) => v.approved).length;
export const pendingCount = (room: Room): number => room.viewers.size - approvedCount(room);

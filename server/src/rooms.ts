import { createHash, randomBytes, randomInt, timingSafeEqual } from 'node:crypto';
import { CODE_ALPHABET, type ServerMessage } from './protocol.js';

export type Peer = { id: string; send: (message: ServerMessage) => void };
export type Viewer = Peer & { nickname: string; approved: boolean; askedAt: number };

type PasswordHash = { salt: Buffer; hash: Buffer };

export type Room = {
  /** Identifica a sala nos registros do servidor, onde o código não pode aparecer. */
  id: string;
  createdAt: number;
  code: string;
  host: Peer;
  password: PasswordHash | null;
  maxViewers: number;
  paused: boolean;
  locked: boolean;
  viewers: Map<string, Viewer>;
};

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

  create(host: Peer, password: string | null, maxViewers: number): Room | null {
    if (this.rooms.size >= this.maxRooms) return null;
    let code = generateCode();
    while (this.rooms.has(code)) code = generateCode();
    const room: Room = {
      id: randomBytes(3).toString('hex'),
      createdAt: Date.now(),
      code,
      host,
      password: password ? hashPassword(password) : null,
      maxViewers,
      paused: false,
      locked: false,
      viewers: new Map(),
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
  }

  all(): Room[] {
    return [...this.rooms.values()];
  }
}

export const approvedCount = (room: Room): number => [...room.viewers.values()].filter((v) => v.approved).length;
export const pendingCount = (room: Room): number => room.viewers.size - approvedCount(room);

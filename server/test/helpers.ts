import type { AddressInfo } from 'node:net';
import { WebSocket } from 'ws';
import { createApp, type App, type AppOptions } from '../src/app.js';
import { loadConfig } from '../src/config.js';
import type { ClientMessage, ServerMessage } from '../src/protocol.js';

export type Running = { app: App; http: string; ws: string };

export const start = async (options: AppOptions = {}, env: NodeJS.ProcessEnv = {}): Promise<Running> => {
  const app = createApp(loadConfig({ PORT: '0', ...env }), options);
  await new Promise<void>((resolve) => app.server.listen(0, '127.0.0.1', resolve));
  const { port } = app.server.address() as AddressInfo;
  return { app, http: `http://127.0.0.1:${port}`, ws: `ws://127.0.0.1:${port}/ws` };
};

export class Client {
  readonly received: ServerMessage[] = [];
  closeCode: number | null = null;
  private readonly wakeups = new Set<() => void>();

  private constructor(readonly socket: WebSocket) {
    socket.on('message', (data) => {
      this.received.push(JSON.parse(data.toString()) as ServerMessage);
      this.wake();
    });
    socket.on('close', (code) => {
      this.closeCode = code;
      this.wake();
    });
    socket.on('error', () => undefined);
  }

  static async open(url: string, headers: Record<string, string> = {}): Promise<Client> {
    const socket = new WebSocket(url, { headers });
    const client = new Client(socket);
    await new Promise<void>((resolve, reject) => {
      socket.once('open', resolve);
      socket.once('error', reject);
    });
    return client;
  }

  private wake(): void {
    for (const wakeup of [...this.wakeups]) wakeup();
  }

  send(message: ClientMessage): void {
    this.socket.send(JSON.stringify(message));
  }

  private async until<T>(probe: () => T | undefined, label: string): Promise<T> {
    const deadline = Date.now() + 2_000;
    for (;;) {
      const found = probe();
      if (found !== undefined) return found;
      const left = deadline - Date.now();
      if (left <= 0) throw new Error(`Tempo esgotado esperando ${label}. Recebido: ${JSON.stringify(this.received)}`);
      await new Promise<void>((resolve) => {
        const done = () => {
          clearTimeout(timer);
          this.wakeups.delete(done);
          resolve();
        };
        const timer = setTimeout(done, left);
        this.wakeups.add(done);
      });
    }
  }

  /** Retira da fila a próxima mensagem desse tipo. */
  next<T extends ServerMessage['type']>(type: T): Promise<Extract<ServerMessage, { type: T }>> {
    return this.until(() => {
      const index = this.received.findIndex((message) => message.type === type);
      return index < 0 ? undefined : (this.received.splice(index, 1)[0] as Extract<ServerMessage, { type: T }>);
    }, type);
  }

  /** O que sobrou na fila, sem a conversa, que chega a qualquer momento. */
  beyondChat(): ServerMessage[] {
    return this.received.filter(({ type }) => !type.startsWith('chat:'));
  }

  closed(): Promise<number> {
    return this.until(() => this.closeCode ?? undefined, 'fechamento');
  }

  /** Vai e volta ao servidor: tudo o que foi enviado antes já foi processado. */
  async flush(): Promise<void> {
    await new Promise<void>((resolve) => {
      this.socket.once('pong', () => resolve());
      this.socket.ping();
    });
  }
}

export const createRoom = async (url: string, password: string | null = null, maxViewers = 5) => {
  const host = await Client.open(url);
  host.send({ type: 'create-room', password, maxViewers });
  return { host, room: await host.next('room-created') };
};

export const requestJoin = async (url: string, code: string, nickname = 'Ana', password: string | null = null) => {
  const viewer = await Client.open(url);
  viewer.send({ type: 'join-room', code, password, nickname });
  return viewer;
};

/** Uma chamada com o dono dentro. Cada pessoa nova recebe o retrato da sala. */
export const createCall = async (url: string, { password = null as string | null, max = 8, autoApprove = true } = {}) => {
  const owner = await Client.open(url);
  owner.send({ type: 'create-call', password, nickname: 'Dona', maxParticipants: max, autoApprove });
  const { resumeToken } = await owner.next('join-pending');
  return { owner, resumeToken, room: await owner.next('call-room') };
};

export const joinCall = async (url: string, code: string, nickname: string, password: string | null = null) => {
  const client = await Client.open(url);
  client.send({ type: 'join-call', code, password, nickname });
  return client;
};

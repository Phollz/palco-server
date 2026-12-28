import { parseServerMessage, type ChatEntry, type ClientMessage, type ErrorCode, type IceResponse, type ServerMessage } from '../src/protocol.js';
import { allowances } from './core/bandwidth.js';
import { PRESETS, type PresetId } from './core/presets.js';
import { emptyRoom, reduce, type RoomAction, type RoomState } from './core/room.js';
import type { Emoji } from './core/sas.js';
import { Peer, type Video } from './peer.js';

export type HostOptions = { nickname: string; password: string | null; maxViewers: number; preset: PresetId; motion: boolean; capMbps: number };

export type HostState = {
  phase: 'starting' | 'live' | 'ended';
  code: string;
  room: RoomState;
  paused: boolean;
  locked: boolean;
  autoApprove: boolean;
  hasPassword: boolean;
  online: boolean;
  chat: ChatEntry[];
  emojis: Record<string, Emoji[]>;
  uploadMbps: number;
  notice: string;
};

const ERRORS: Record<ErrorCode, string> = {
  'bad-message': 'O servidor recusou o pedido. A página pode estar desatualizada: recarregue.',
  'chat-rate-limited': 'Muitas mensagens de uma vez. Espere um pouco.',
  'chat-invalid': 'Esta mensagem está vazia ou passa de 500 caracteres.',
  'share-busy': 'Outra pessoa já está transmitindo.',
  'share-rate-limited': 'Espere um pouco antes de transmitir de novo.',
  'resume-failed': 'A sala não existe mais no servidor.',
  'rate-limited': 'Muitas tentativas. Espere um pouco e tente de novo.',
  'invalid-credentials': 'Código ou senha incorretos.',
  'room-full': 'A sala está cheia.',
  'room-locked': 'A sala está trancada.',
  'not-allowed': 'O servidor não permitiu essa ação.',
  'server-busy': 'O servidor está lotado. Tente mais tarde.',
};

/** O servidor guarda o lugar de quem cai por 60 s. */
const RESUME_WINDOW_MS = 55_000;
const ICE_REFRESH_MS = 30 * 60_000;

/** A sala de quem transmite pelo navegador: sinalização, quem assiste e a tela enviada. */
export class Host {
  state: HostState;
  private socket: WebSocket | null = null;
  private readonly peers = new Map<string, Peer>();
  private rtc: RTCConfiguration = {};
  private iceToken = '';
  private resumeToken = '';
  private lostAt = 0;
  private timers: ReturnType<typeof setInterval>[] = [];
  private sent = 0;

  constructor(
    private readonly options: HostOptions,
    private stream: MediaStream,
    private readonly onChange: (state: HostState) => void,
    private readonly server: string = location.origin,
  ) {
    this.state = {
      phase: 'starting', code: '', room: emptyRoom(options.maxViewers), paused: false, locked: false, autoApprove: false,
      hasPassword: options.password !== null, online: true, chat: [], emojis: {}, uploadMbps: 0, notice: '',
    };
    this.watchStream();
    this.connect();
  }

  get tracks(): { video: MediaStreamTrack; audio: MediaStreamTrack | null } {
    return { video: this.stream.getVideoTracks()[0]!, audio: this.stream.getAudioTracks()[0] ?? null };
  }

  approve(id: string): void {
    const request = this.state.room.requests.find((each) => each.id === id);
    if (!request) return;
    this.apply({ type: 'admit', id });
    if (!this.state.room.viewers.some((viewer) => viewer.id === id)) return this.patch({ notice: ERRORS['room-full'] });
    this.send({ type: 'approve', viewerId: id });
    const { video, audio } = this.tracks;
    this.peers.set(
      id,
      new Peer({
        rtc: this.rtc,
        video,
        audio,
        params: this.paramsFor(id),
        paused: this.state.paused,
        send: (data) => this.send({ type: 'signal', to: id, data }),
        onLink: (link) => this.apply({ type: 'link', id, link }),
        onEmojis: (emojis) => this.patch({ emojis: { ...this.state.emojis, [id]: emojis } }),
      }),
    );
    this.rebalance();
  }

  reject(id: string): void {
    this.send({ type: 'reject', viewerId: id });
    this.apply({ type: 'gone', id });
  }

  kick(id: string): void {
    // Quem foi expulso ainda sabe o código: com a entrada automática ligada, voltaria sozinho.
    if (this.state.autoApprove) this.patch({ autoApprove: false, notice: 'Desliguei a entrada automática para a pessoa não voltar sozinha.' });
    this.send({ type: 'kick', viewerId: id });
    this.drop(id);
  }

  setPaused(paused: boolean): void {
    for (const track of this.stream.getTracks()) track.enabled = !paused;
    this.patch({ paused });
    this.send({ type: 'set-paused', paused });
    for (const peer of this.peers.values()) peer.setPaused(paused);
  }

  setLocked(locked: boolean): void {
    this.patch({ locked });
    this.send({ type: 'set-locked', locked });
  }

  /** Só com senha: sem ela, qualquer um com o código entraria sem você ver. */
  setAutoApprove(on: boolean): void {
    this.patch({ autoApprove: on && this.state.hasPassword });
    if (this.state.autoApprove) for (const { id } of this.state.room.requests) this.approve(id);
  }

  chat(text: string): boolean {
    return this.send({ type: 'chat:send', text });
  }

  replaceStream(next: MediaStream): void {
    const old = this.stream;
    this.stream = next;
    this.watchStream();
    for (const track of next.getTracks()) track.enabled = !this.state.paused;
    for (const peer of this.peers.values()) peer.replace(this.tracks.video, this.tracks.audio);
    for (const track of old.getTracks()) track.stop();
    this.patch({ notice: '' });
  }

  end(notice = ''): void {
    if (this.state.phase === 'ended') return;
    this.send({ type: 'leave' });
    for (const timer of this.timers) clearInterval(timer);
    for (const peer of this.peers.values()) peer.close();
    this.peers.clear();
    for (const track of this.stream.getTracks()) track.stop();
    this.patch({ phase: 'ended', notice });
    this.socket?.close(1000);
  }

  private watchStream(): void {
    const stream = this.stream;
    stream.getVideoTracks()[0]?.addEventListener('ended', () => {
      if (stream !== this.stream || this.state.phase === 'ended') return;
      this.setPaused(true);
      this.patch({ notice: 'A captura da tela parou. Escolha outra tela ou encerre.' });
    });
  }

  private connect(): void {
    const socket = new WebSocket(`${this.server.replace(/^http/, 'ws')}/ws`);
    this.socket = socket;
    socket.onopen = () => {
      if (this.resumeToken) {
        this.send({ type: 'resume', token: this.resumeToken });
        return;
      }
      const { password, maxViewers, nickname } = this.options;
      this.send({ type: 'create-room', password, maxViewers, nickname });
    };
    socket.onmessage = ({ data }) => {
      const message = parseServerMessage(String(data));
      if (message) void this.receive(message);
    };
    socket.onclose = () => {
      if (this.socket !== socket || this.state.phase === 'ended') return;
      if (this.state.phase === 'starting') return this.end('Não foi possível falar com o servidor.');
      this.lostAt ||= Date.now();
      if (Date.now() - this.lostAt > RESUME_WINDOW_MS) return this.end('A conexão com o servidor caiu, e a sala foi encerrada.');
      this.patch({ online: false });
      setTimeout(() => this.state.phase !== 'ended' && this.connect(), 2_000);
    };
  }

  private send(message: ClientMessage): boolean {
    if (this.socket?.readyState !== WebSocket.OPEN) return false;
    this.socket.send(JSON.stringify(message));
    return true;
  }

  private async receive(message: ServerMessage): Promise<void> {
    switch (message.type) {
      case 'room-created':
        this.iceToken = message.iceToken;
        this.resumeToken = message.resumeToken;
        try {
          await this.refreshIce();
        } catch {
          return this.end('O servidor não entregou a configuração de rede. Tente de novo.');
        }
        this.send({ type: 'set-marks', on: false });
        this.timers = [
          setInterval(() => void this.measure(), 1_000),
          setInterval(() => void this.refreshIce().catch(() => undefined), ICE_REFRESH_MS),
        ];
        this.patch({ phase: 'live', code: message.code });
        break;
      case 'host-resumed': {
        this.lostAt = 0;
        const before = new Set(this.state.room.viewers.map(({ id }) => id));
        this.apply({ type: 'sync', present: message.members });
        for (const id of before) if (!this.state.room.viewers.some((viewer) => viewer.id === id)) this.drop(id);
        this.send({ type: 'set-locked', locked: this.state.locked });
        this.send({ type: 'set-paused', paused: this.state.paused });
        this.patch({ online: true });
        break;
      }
      case 'join-request':
        this.apply({ type: 'request', id: message.viewerId, nickname: message.nickname });
        if (this.state.autoApprove) this.approve(message.viewerId);
        break;
      case 'viewer-left':
        this.drop(message.viewerId);
        break;
      case 'view-quality':
        this.apply({ type: 'view', id: message.viewerId, view: message.view });
        this.rebalance();
        break;
      case 'signal':
        this.peers.get(message.from)?.handle(message.data);
        break;
      case 'chat:history':
        this.patch({ chat: message.entries });
        break;
      case 'chat:message':
        this.patch({ chat: [...this.state.chat, message.entry].slice(-100) });
        break;
      case 'error':
        if (this.state.phase === 'starting' || message.code === 'resume-failed') return this.end(ERRORS[message.code]);
        this.patch({ notice: ERRORS[message.code] });
        break;
    }
  }

  private async refreshIce(): Promise<void> {
    const response = await fetch(`${this.server}/ice`, { headers: { Authorization: `Bearer ${this.iceToken}` }, signal: AbortSignal.timeout(8_000) });
    if (!response.ok) throw new Error(`ice ${response.status}`);
    this.rtc = { iceServers: ((await response.json()) as IceResponse).iceServers };
    for (const peer of this.peers.values()) peer.setServers(this.rtc);
  }

  private paramsFor(id: string): Video {
    const { mbps, fps } = PRESETS[this.options.preset];
    const view = this.state.room.viewers.find((viewer) => viewer.id === id)?.view ?? 'original';
    const bps = allowances(this.state.room.viewers, mbps, this.options.capMbps).get(id) ?? mbps * 1_000_000;
    return { bps, view, fps, motion: this.options.motion };
  }

  private rebalance(): void {
    for (const [id, peer] of this.peers) peer.setParams(this.paramsFor(id));
  }

  private drop(id: string): void {
    this.peers.get(id)?.close();
    this.peers.delete(id);
    this.apply({ type: 'gone', id });
    this.rebalance();
  }

  private async measure(): Promise<void> {
    const total = (await Promise.all([...this.peers.values()].map((peer) => peer.bytesSent()))).reduce((sum, bytes) => sum + bytes, 0);
    this.patch({ uploadMbps: Math.max(0, ((total - this.sent) * 8) / 1_000_000) });
    this.sent = total;
  }

  private apply(action: RoomAction): void {
    this.patch({ room: reduce(this.state.room, action) });
  }

  private patch(change: Partial<HostState>): void {
    this.state = { ...this.state, ...change };
    this.onChange(this.state);
  }
}

import { createServer, type IncomingMessage, type Server } from 'node:http';
import { isIP } from 'node:net';
import express, { type ErrorRequestHandler } from 'express';
import { WebSocketServer, type WebSocket } from 'ws';
import type { Config } from './config.js';
import { createDownloads, type Downloads } from './downloads.js';
import { buildIceServers } from './ice.js';
import { silentLogger, type Logger } from './log.js';
import {
  CHAT_BURST, CHAT_WINDOW_MS, cleanChatText, INK_BURST, INK_WINDOW_MS, MARK_BURST, MARK_WINDOW_MS, MAX_CHAT_LENGTH, MAX_OPEN_OFFERS, MAX_STROKE_POINTS, OFFER_BURST, OFFER_WINDOW_MS, parseClientMessage,
  type ChatEvent, type ClientMessage, type IceResponse, type RoomClosedReason, type ServerMessage,
} from './protocol.js';
import { RateLimiter } from './rate-limit.js';
import { approvedCount, audience, canSee, checkPassword, MAX_PENDING, MAX_PENDING_PER_IP, newId, newToken, pendingCount, remember, RoomStore, type Room } from './rooms.js';
import { serveSite } from './site.js';
import { serveWebViewer } from './web-viewer.js';

const MINUTE = 60_000;
const MAX_PAYLOAD_BYTES = 64 * 1024;
const MAX_CONNECTIONS_PER_IP = 20;
const MAX_ROOM_FAILURES = 40;
const MAX_REFUSALS = 3;
/** Muito abaixo da validade da credencial, para quem recebe ter sempre horas de folga. */
const ICE_REUSE_MS = 10 * MINUTE;
/** Quem para de ler não pode fazer o servidor guardar mensagens sem fim. */
const MAX_UNSENT_BYTES = 1_000_000;
/** Bem antes disso, um viewer que entope o host é quem sai, para a sala não cair por causa dele. */
const MAX_HOST_BACKLOG_BYTES = 256_000;
/** Conexão que não cria nem pede sala nesse prazo é encerrada. */
const IDLE_TIMEOUT_MS = 30_000;
const EXPEL_GRACE_MS = 1_000;
/** Proxies gratuitos derrubam conexões paradas; quem não responde até o próximo ping é desconectado. */
const HEARTBEAT_MS = 25_000;
/** Quem cai tem esse prazo para retomar o lugar. O vídeo é direto entre os PCs e segue enquanto isso. */
const RESUME_GRACE_MS = 60_000;
/** Pedido que ninguém respondeu não ocupa a fila para sempre. */
const PENDING_TIMEOUT_MS = 3 * MINUTE;
/** Fechou a aba ou o app: não é queda, e o lugar dele já pode ir para outra pessoa. */
const GOODBYE_CODES: readonly number[] = [1000, 1001, 1005];

export type AppOptions = {
  limits?: { creates?: number; joins?: number; failures?: number; messagesPerSecond?: number; shares?: number };
  heartbeatMs?: number;
  resumeGraceMs?: number;
  pendingTimeoutMs?: number;
  log?: Logger;
  fetcher?: typeof fetch;
  /** Pasta com o Viewer Web compilado. */
  webRoot?: string;
  /** De onde vêm os links da aba Baixar App. */
  downloads?: () => Promise<Downloads>;
};

/** O lugar de uma pessoa em uma sala. Sobrevive a uma queda de conexão, por um prazo. */
type Session = {
  id: string;
  ip: string;
  /** null enquanto a pessoa está fora, dentro do prazo para voltar. */
  socket: WebSocket | null;
  /** member: participante de uma chamada, inclusive o dono dela. */
  role: 'none' | 'host' | 'viewer' | 'member';
  room: Room | null;
  iceToken: string | null;
  /** Última configuração de rede entregue a esta pessoa. */
  ice?: { at: number; body: Promise<IceResponse> } | undefined;
  resumeToken: string | null;
  /** Quando saíram as últimas mensagens de chat. */
  chatTimes: number[];
  /** Quando saíram as últimas marcações na tela. */
  markTimes: number[];
  /** Quando saíram os últimos pacotes de desenho, e quantos pontos já tem o traço de agora. */
  inkTimes: number[];
  ink: { stroke: number; points: number };
  /** Quando foram oferecidos os últimos arquivos. */
  offerTimes: number[];
  grace: ReturnType<typeof setTimeout> | undefined;
};

/** Uma conexão aberta. Ao retomar, ela troca a sessão vazia com que nasceu pela que tinha caído. */
type Connection = { socket: WebSocket; ip: string; alive: boolean; session: Session; tokens: number; refilledAt: number };

/** Uma casa recebe um bloco IPv6 /64 inteiro: contar por endereço deixaria a mesma pessoa trocar à vontade. */
export const ipKey = (address: string): string => {
  const ip = address.replace(/^::ffff:(?=\d+\.)/i, '').replace(/%.*$/, '');
  if (isIP(ip) !== 6) return ip;
  const [head = '', tail] = new URL(`http://[${ip}]`).hostname.slice(1, -1).split('::');
  const left = head.split(':').filter(Boolean);
  const right = (tail ?? '').split(':').filter(Boolean);
  const zeros = Array<string>(8 - left.length - right.length).fill('0');
  return `${[...left, ...zeros, ...right].slice(0, 4).join(':')}::/64`;
};

/** IP de quem conecta. Só confia no cabeçalho configurado, que a hospedagem precisa sobrescrever. */
export const clientIp = (request: IncomingMessage, trustedHeader: string | null): string => {
  const header = trustedHeader ? request.headers[trustedHeader] : undefined;
  const forwarded = typeof header === 'string' ? header.trim() : '';
  return ipKey(isIP(forwarded) ? forwarded : (request.socket.remoteAddress ?? 'desconhecido'));
};

export type App = { server: Server; close: () => Promise<void> };

export const createApp = (config: Config, options: AppOptions = {}): App => {
  const rooms = new RoomStore();
  const log = options.log ?? silentLogger;
  const connections = new Set<Connection>();
  const sessions = new Map<string, Session>();
  const sessionByIceToken = new Map<string, Session>();
  const sessionByResumeToken = new Map<string, Session>();
  const connectionsByIp = new Map<string, number>();

  const creates = new RateLimiter(options.limits?.creates ?? 20, 10 * MINUTE);
  const joins = new RateLimiter(options.limits?.joins ?? 20, MINUTE);
  const failures = new RateLimiter(options.limits?.failures ?? 8, 10 * MINUTE);
  /** Cada começo e cada fim de transmissão vira um aviso no chat: sem limite, eles apagariam a conversa. */
  const shares = new RateLimiter(options.limits?.shares ?? 6, MINUTE / 2);
  /** Senhas erradas em uma sala, somando todo mundo: só alguém insistindo com muitas conexões chega aqui. */
  const roomFailures = new RateLimiter(MAX_ROOM_FAILURES, 10 * MINUTE);
  /** Quem o host já recusou ou expulsou várias vezes para de poder tocar o aviso dele. */
  const refusals = new RateLimiter(MAX_REFUSALS, 10 * MINUTE);
  const iceRequests = new RateLimiter(60, MINUTE);
  const resumes = new RateLimiter(60, MINUTE);
  const messagesPerSecond = options.limits?.messagesPerSecond ?? 60;
  const burst = messagesPerSecond * 4;

  const http = express();
  http.disable('x-powered-by');
  http.use((_request, response, next) => {
    response.set({ 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff' });
    next();
  });
  http.get('/health', (_request, response) => {
    response.set('Access-Control-Allow-Origin', '*').json({ status: 'ok', app: 'palco' });
  });
  http.options('/ice', (_request, response) => {
    response.set({
      'Access-Control-Allow-Origin': '*',
      'Access-Control-Allow-Headers': 'Authorization',
      'Access-Control-Allow-Methods': 'GET',
      'Access-Control-Max-Age': '600',
    });
    response.sendStatus(204);
  });
  http.get('/ice', async (request, response) => {
    response.set('Access-Control-Allow-Origin', '*');
    const wait = iceRequests.hit(clientIp(request, config.clientIpHeader));
    if (wait > 0) {
      response.status(429).set('Retry-After', String(wait)).json({ error: 'rate-limited' });
      return;
    }
    const token = /^Bearer ([\w-]{43})$/.exec(request.headers.authorization ?? '')?.[1];
    const session = token ? sessionByIceToken.get(token) : undefined;
    if (!session) {
      response.status(401).json({ error: 'unauthorized' });
      return;
    }
    // Cada credencial nova conta na cota do provedor. Pedidos seguidos da mesma pessoa recebem a mesma.
    if (!session.ice || Date.now() - session.ice.at > ICE_REUSE_MS) session.ice = { at: Date.now(), body: buildIceServers(config, options.fetcher, log) };
    const issued = session.ice;
    const body = await issued.body;
    // Sem relay pode ser uma falha passageira do provedor: a próxima tentativa pergunta de novo.
    if (!body.hasTurn && session.ice === issued) session.ice = undefined;
    response.json(body);
  });
  serveSite(http, options.downloads ?? createDownloads(process.env));
  serveWebViewer(http, options.webRoot);
  http.use((_request, response) => {
    response.status(404).json({ error: 'not-found' });
  });
  // A página de erro padrão do Express mostraria pastas do computador a quem abrisse um endereço malformado.
  const onError: ErrorRequestHandler = (error: { status?: unknown }, _request, response, _next) => {
    const status = typeof error.status === 'number' && error.status >= 400 && error.status < 500 ? error.status : 500;
    if (status === 500) log.error('http.erro', { motivo: error instanceof Error ? error.message : 'desconhecido' });
    if (!response.headersSent) response.status(status).json({ error: status === 500 ? 'internal' : 'bad-request' });
  };
  http.use(onError);

  const server = createServer(http);
  // Maior que o do proxy da hospedagem: se o servidor fechasse primeiro, um pedido em trânsito viraria erro 502.
  server.keepAliveTimeout = 120_000;
  server.headersTimeout = 125_000;
  const wss = new WebSocketServer({ server, path: '/ws', maxPayload: MAX_PAYLOAD_BYTES, perMessageDeflate: false });
  // O ws repete aqui os erros do servidor HTTP (ex.: porta ocupada). Quem trata é o index.ts.
  wss.on('error', () => undefined);

  const send = (session: Session, message: ServerMessage): void => {
    const { socket } = session;
    // Fora do ar, nada fica guardado: ao voltar, a pessoa recebe a situação atual da sala.
    if (!socket) return;
    if (socket.bufferedAmount > MAX_UNSENT_BYTES) return socket.terminate();
    if (socket.readyState === socket.OPEN) socket.send(JSON.stringify(message));
  };

  const grantToken = (session: Session): string => {
    if (session.iceToken) sessionByIceToken.delete(session.iceToken);
    const token = newToken();
    session.iceToken = token;
    sessionByIceToken.set(token, session);
    return token;
  };

  const grantResume = (session: Session): string => {
    const token = newToken();
    session.resumeToken = token;
    sessionByResumeToken.set(token, session);
    return token;
  };

  const detach = (session: Session): void => {
    if (session.iceToken) sessionByIceToken.delete(session.iceToken);
    if (session.resumeToken) sessionByResumeToken.delete(session.resumeToken);
    clearTimeout(session.grace);
    session.iceToken = null;
    session.resumeToken = null;
    session.room = null;
    session.role = 'none';
    // Sem sala e sem conexão, não sobrou nada para retomar.
    if (!session.socket) sessions.delete(session.id);
  };

  const announce = (room: Room, event: ChatEvent, name: string): void => {
    if (!room.hasChat) return;
    const entry = remember(room, { kind: 'event', event, name });
    for (const person of audience(room)) person.send({ type: 'chat:message', entry });
  };

  const sendHistory = (session: Session, room: Room): void => {
    if (room.hasChat) send(session, { type: 'chat:history', self: session.id, entries: room.chat.filter((entry) => canSee(room, session.id, entry)) });
  };

  /** Só chega aqui quem já foi aceito na sala. O texto é a única coisa que vem de quem escreve. */
  const chat = (session: Session, room: Room, raw: string): void => {
    if (!room.hasChat) return send(session, { type: 'error', code: 'not-allowed' });
    const text = cleanChatText(raw);
    if (!text || text.length > MAX_CHAT_LENGTH) return send(session, { type: 'error', code: 'chat-invalid' });
    const now = Date.now();
    session.chatTimes = session.chatTimes.filter((at) => now - at < CHAT_WINDOW_MS);
    const [oldest] = session.chatTimes;
    if (oldest !== undefined && session.chatTimes.length >= CHAT_BURST) {
      return send(session, { type: 'error', code: 'chat-rate-limited', retryAfterSeconds: Math.max(1, Math.ceil((oldest + CHAT_WINDOW_MS - now) / 1000)) });
    }
    session.chatTimes.push(now);
    const senderName = room.viewers.get(session.id)?.nickname ?? room.host.nickname;
    const entry = remember(room, { kind: 'message', senderId: session.id, senderName, text });
    for (const person of audience(room)) person.send({ type: 'chat:message', entry });
  };

  /**
   * Alguém apontou um lugar na tela. Quem passa do limite, ou aponta depois de a permissão acabar, só não aparece:
   * são cliques, e não vale um erro.
   */
  const mark = (session: Session, room: Room, x: number, y: number): void => {
    const now = Date.now();
    session.markTimes = session.markTimes.filter((at) => now - at < MARK_WINDOW_MS);
    if (room.marks !== true || room.paused || session.markTimes.length >= MARK_BURST) return;
    session.markTimes.push(now);
    const name = room.viewers.get(session.id)?.nickname ?? '';
    for (const person of audience(room)) person.send({ type: 'mark', from: session.id, name, x, y });
  };

  /** Um pedaço de traço. Como nas marcações, o que passa do limite só não aparece. */
  const ink = (session: Session, room: Room, stroke: number, points: number[]): void => {
    const now = Date.now();
    session.inkTimes = session.inkTimes.filter((at) => now - at < INK_WINDOW_MS);
    if (room.marks !== true || room.paused || session.inkTimes.length >= INK_BURST) return;
    session.inkTimes.push(now);
    if (session.ink.stroke !== stroke) session.ink = { stroke, points: 0 };
    session.ink.points += points.length / 2;
    if (session.ink.points > MAX_STROKE_POINTS) return;
    const name = room.viewers.get(session.id)?.nickname ?? '';
    const people = [...(room.kind === 'live' ? [room.host] : []), ...room.viewers.values()];
    for (const person of people) if (person.extras && person.id !== session.id) person.send({ type: 'ink', from: session.id, name, stroke, points });
  };

  const clearInk = (room: Room): void => {
    for (const viewer of room.viewers.values()) if (viewer.approved && viewer.extras) viewer.send({ type: 'ink:clear' });
  };

  /** Um arquivo no chat: só o nome, o tamanho e o resumo. Os bytes vão direto de um PC para o outro. */
  const offer = (session: Session, room: Room, { type: _type, ...file }: Extract<ClientMessage, { type: 'file:offer' }>): void => {
    if (!room.hasChat) return send(session, { type: 'error', code: 'not-allowed' });
    // Repetida depois de uma queda, por quem não soube se a primeira chegou.
    if (room.files.has(file.transferId)) return;
    const now = Date.now();
    session.offerTimes = session.offerTimes.filter((at) => now - at < OFFER_WINDOW_MS);
    const open = [...room.files.values()].filter((owner) => owner === session.id).length;
    if (session.offerTimes.length >= OFFER_BURST || open >= MAX_OPEN_OFFERS) return send(session, { type: 'file:gone', transferIds: [file.transferId] });
    session.offerTimes.push(now);
    room.files.set(file.transferId, session.id);
    const senderName = room.viewers.get(session.id)?.nickname ?? room.host.nickname;
    const entry = remember(room, { kind: 'file', senderId: session.id, senderName, file, gone: false });
    for (const person of audience(room)) if (canSee(room, person.id, entry)) person.send({ type: 'chat:message', entry });
  };

  /** Sem `transferId`, tudo o que a pessoa ofereceu: ela saiu, e não há mais de quem baixar. */
  const retract = (room: Room, senderId: string, transferId?: string): void => {
    const transferIds = [...room.files].flatMap(([id, owner]) => (owner === senderId && (transferId === undefined || transferId === id) ? [id] : []));
    if (transferIds.length === 0) return;
    for (const id of transferIds) room.files.delete(id);
    for (const entry of room.chat) if (entry.kind === 'file' && transferIds.includes(entry.file.transferId)) entry.gone = true;
    for (const person of audience(room)) person.send({ type: 'file:gone', transferIds });
  };

  /** Manda a cada participante a chamada como ela está agora. */
  const syncCall = (room: Room): void => {
    const people = [...room.viewers.values()];
    const members = people.flatMap(({ id, nickname, approved, muted, deafened, view, extras }) =>
      approved ? [{ id, nickname, muted, deafened, view, online: Boolean(sessions.get(id)?.socket), ...(extras && { extras }) }] : [],
    );
    const waiting = people.flatMap(({ id, nickname, approved }) => (approved ? [] : [{ id, nickname }]));
    for (const { id } of members) {
      const session = sessions.get(id);
      if (!session?.iceToken) continue;
      send(session, {
        type: 'call-room',
        code: room.code,
        self: id,
        owner: room.host.id,
        hasPassword: room.password !== null,
        maxParticipants: room.maxViewers,
        locked: room.locked,
        autoApprove: room.autoApprove,
        sharer: room.sharer,
        tools: true,
        extras: true,
        marks: room.marks,
        members,
        waiting: id === room.host.id ? waiting : [],
        iceToken: session.iceToken,
      });
    }
  };

  /** Põe na chamada quem estava na porta. Devolve false se ela encheu. */
  const admit = (room: Room, id: string): boolean => {
    const viewer = room.viewers.get(id);
    const session = sessions.get(id);
    if (!viewer || !session || viewer.approved) return true;
    if (approvedCount(room) >= room.maxViewers) return false;
    viewer.approved = true;
    grantToken(session);
    syncCall(room);
    sendHistory(session, room);
    announce(room, 'joined', viewer.nickname);
    return true;
  };

  const closeRoom = (room: Room, reason: RoomClosedReason): void => {
    const members = [...room.viewers.values()];
    const host = sessions.get(room.host.id);
    log.info('sala.fechada', { sala: room.id, motivo: reason, pessoas: members.length, minutos: Math.round((Date.now() - room.createdAt) / MINUTE) });
    rooms.destroy(room);
    if (host) detach(host);
    for (const viewer of members) {
      viewer.send({ type: 'room-closed', reason });
      const session = sessions.get(viewer.id);
      if (session) detach(session);
    }
  };

  const removeViewer = (room: Room, viewerId: string, notice: ServerMessage | null): boolean => {
    const viewer = room.viewers.get(viewerId);
    if (!viewer) return false;
    room.viewers.delete(viewerId);
    if (notice) viewer.send(notice);
    const session = sessions.get(viewerId);
    if (session) detach(session);
    if (room.sharer === viewerId) {
      room.sharer = null;
      room.marks = null;
    }
    retract(room, viewerId);
    if (viewer.approved) announce(room, 'left', viewer.nickname);
    return true;
  };

  /** A chamada continua sem quem saiu. Se era o dono, o posto vai para quem está há mais tempo. */
  const leaveCall = (room: Room, id: string, notice: ServerMessage | null): void => {
    removeViewer(room, id, notice);
    const inside = [...room.viewers.values()].filter(({ approved }) => approved);
    if (inside.length === 0) return closeRoom(room, 'host-ended');
    if (room.host.id === id) room.host = inside.find((member) => sessions.get(member.id)?.socket) ?? (inside[0] as Room['host']);
    if (room.autoApprove) for (const viewer of [...room.viewers.values()]) if (!viewer.approved && !admit(room, viewer.id)) break;
    syncCall(room);
  };

  const leave = (session: Session, reason: RoomClosedReason): void => {
    const room = session.room;
    if (!room) return;
    if (session.role === 'member') {
      leaveCall(room, session.id, null);
    } else if (session.role === 'host') {
      closeRoom(room, reason);
    } else {
      removeViewer(room, session.id, null);
      room.host.send({ type: 'viewer-left', viewerId: session.id });
    }
  };

  /** Quem abusa da conexão perde o lugar na hora, sem prazo para voltar. O host, dono da sala, ainda pode retomar. */
  const expel = (session: Session, reason: string): void => {
    log.warn('conexao.expulsa', { papel: session.role, motivo: reason });
    if (session.role === 'viewer' || session.role === 'member') leave(session, 'host-disconnected');
    const { socket } = session;
    socket?.close(1008, reason);
    // Quem não responde ao fechamento seguraria a conexão por mais 30 s.
    setTimeout(() => socket?.terminate(), EXPEL_GRACE_MS).unref();
  };

  const joinRoom = (session: Session, message: Extract<ClientMessage, { type: 'join-room' | 'join-call' }>): void => {
    const room = rooms.find(message.code);
    const key = `${room?.id} ${session.ip}`;
    const wait = joins.hit(session.ip) || (room ? failures.blockedFor(key) || roomFailures.blockedFor(room.id) || refusals.blockedFor(key) : 0);
    if (wait > 0) return send(session, { type: 'error', code: 'rate-limited', retryAfterSeconds: wait });

    // Mesma resposta para código errado e senha errada: não revela quais salas existem.
    if (!room || !checkPassword(room.password, message.password)) {
      // Errar o código não tranca ninguém por 10 minutos: o limite de pedidos por minuto já impede adivinhar.
      if (room) {
        failures.hit(key);
        roomFailures.hit(room.id);
        if (roomFailures.blockedFor(room.id) > 0) log.warn('sala.senhas-erradas', { sala: room.id, limite: MAX_ROOM_FAILURES });
      }
      return send(session, { type: 'error', code: 'invalid-credentials' });
    }
    failures.clear(key);
    if (room.kind !== (message.type === 'join-call' ? 'call' : 'live')) return send(session, { type: 'error', code: 'invalid-credentials', kind: room.kind });
    if (room.locked) return send(session, { type: 'error', code: 'room-locked' });
    const fromSameIp = [...room.viewers.values()].filter(({ id, approved }) => !approved && sessions.get(id)?.ip === session.ip).length;
    if (fromSameIp >= MAX_PENDING_PER_IP) return send(session, { type: 'error', code: 'rate-limited', retryAfterSeconds: 60 });
    if (approvedCount(room) >= room.maxViewers || pendingCount(room) >= MAX_PENDING) {
      return send(session, { type: 'error', code: 'room-full' });
    }
    session.role = room.kind === 'call' ? 'member' : 'viewer';
    session.room = room;
    room.viewers.set(session.id, {
      id: session.id,
      nickname: message.nickname,
      approved: false,
      askedAt: Date.now(),
      muted: false,
      deafened: false,
      view: 'original',
      extras: false,
      send: (outgoing) => send(session, outgoing),
    });
    send(session, { type: 'join-pending', resumeToken: grantResume(session) });
    if (room.kind === 'call') {
      if (room.autoApprove) admit(room, session.id);
      else syncCall(room);
      return;
    }
    room.host.send({ type: 'join-request', viewerId: session.id, nickname: message.nickname });
  };

  const refuse = (room: Room, viewerId: string): void => {
    const ip = sessions.get(viewerId)?.ip;
    if (ip) refusals.hit(`${room.id} ${ip}`);
  };

  /** O que um espectador precisa saber para usar o que chegou na 0.6.0. */
  const forViewer = (room: Room): { veiled?: true; extras?: true } => ({ ...(room.veiled && { veiled: true }), ...(room.host.extras && { extras: true }) });

  const handleHost = (session: Session, room: Room, message: ClientMessage): boolean => {
    switch (message.type) {
      case 'approve': {
        const viewer = room.viewers.get(message.viewerId);
        const target = sessions.get(message.viewerId);
        // O viewer pode ter saído enquanto o host clicava; não é erro.
        if (!viewer || !target || viewer.approved) return true;
        if (approvedCount(room) >= room.maxViewers) {
          send(session, { type: 'error', code: 'room-full' });
          return true;
        }
        viewer.approved = true;
        viewer.send({ type: 'join-approved', viewerId: viewer.id, paused: room.paused, iceToken: grantToken(target), marks: room.marks, ...forViewer(room) });
        sendHistory(target, room);
        announce(room, 'joined', viewer.nickname);
        return true;
      }
      case 'reject':
        if (room.viewers.get(message.viewerId)?.approved === false) {
          refuse(room, message.viewerId);
          removeViewer(room, message.viewerId, { type: 'join-rejected', reason: 'host' });
        }
        return true;
      case 'kick':
        refuse(room, message.viewerId);
        removeViewer(room, message.viewerId, { type: 'kicked' });
        return true;
      case 'set-paused':
        room.paused = message.paused;
        room.veiled = message.paused && message.veiled === true;
        for (const viewer of room.viewers.values()) {
          if (viewer.approved) viewer.send({ type: 'paused', paused: message.paused, ...(room.veiled && { veiled: true }) });
        }
        return true;
      case 'extras':
        room.host.extras = true;
        return true;
      case 'ink:clear':
        clearInk(room);
        return true;
      case 'file:offer':
        offer(session, room, message);
        return true;
      case 'file:withdraw':
        retract(room, session.id, message.transferId);
        return true;
      case 'set-locked':
        room.locked = message.locked;
        return true;
      case 'set-marks':
        if (room.marks === message.on) return true;
        room.marks = message.on;
        for (const viewer of room.viewers.values()) if (viewer.approved) viewer.send({ type: 'marks', on: message.on });
        return true;
      case 'signal': {
        if (message.to === null) return false;
        const viewer = room.viewers.get(message.to);
        if (viewer?.approved) viewer.send({ type: 'signal', from: session.id, data: message.data });
        return true;
      }
      case 'chat:send':
        chat(session, room, message.text);
        return true;
      case 'leave':
        leave(session, 'host-ended');
        return true;
      default:
        return false;
    }
  };

  const handleViewer = (session: Session, room: Room, message: ClientMessage): boolean => {
    if (message.type === 'leave') {
      leave(session, 'host-ended');
      return true;
    }
    // Quem ainda está na sala de espera não fala com o host nem no chat, e ninguém negocia com outro viewer.
    const viewer = room.viewers.get(session.id);
    if (!viewer?.approved) return false;
    if (message.type === 'chat:send') {
      chat(session, room, message.text);
      return true;
    }
    if (message.type === 'mark') {
      mark(session, room, message.x, message.y);
      return true;
    }
    if (message.type === 'ink') {
      ink(session, room, message.stroke, message.points);
      return true;
    }
    if (message.type === 'extras') {
      viewer.extras = true;
      return true;
    }
    if (message.type === 'file:offer') {
      offer(session, room, message);
      return true;
    }
    if (message.type === 'file:withdraw') {
      retract(room, session.id, message.transferId);
      return true;
    }
    if (message.type === 'view-quality') {
      // Guardada: se o host estiver fora do ar agora, ele recebe a escolha ao voltar.
      if (viewer.view !== message.view) room.host.send({ type: 'view-quality', viewerId: session.id, view: message.view });
      viewer.view = message.view;
      return true;
    }
    if (message.type !== 'signal' || message.to !== null) return false;
    if (message.data.kind === 'offer') return false;
    if ((sessions.get(room.host.id)?.socket?.bufferedAmount ?? 0) > MAX_HOST_BACKLOG_BYTES) {
      expel(session, 'too much data');
      return true;
    }
    room.host.send({ type: 'signal', from: session.id, data: message.data });
    return true;
  };

  /** O que só o dono da chamada pode fazer. */
  const handleOwner = (session: Session, room: Room, message: ClientMessage): boolean => {
    switch (message.type) {
      case 'approve':
        if (!admit(room, message.viewerId)) send(session, { type: 'error', code: 'room-full' });
        return true;
      case 'reject':
        if (room.viewers.get(message.viewerId)?.approved === false) {
          refuse(room, message.viewerId);
          leaveCall(room, message.viewerId, { type: 'join-rejected', reason: 'host' });
        }
        return true;
      case 'kick':
        if (message.viewerId === session.id || !room.viewers.has(message.viewerId)) return true;
        refuse(room, message.viewerId);
        // Quem foi expulso continua sabendo o código e voltaria sozinho no clique seguinte.
        room.autoApprove = false;
        leaveCall(room, message.viewerId, { type: 'kicked' });
        return true;
      case 'set-locked':
        room.locked = message.locked;
        syncCall(room);
        return true;
      case 'set-auto-approve':
        room.autoApprove = message.on;
        if (message.on) for (const viewer of [...room.viewers.values()]) if (!viewer.approved && !admit(room, viewer.id)) break;
        syncCall(room);
        return true;
      default:
        return false;
    }
  };

  const handleMember = (session: Session, room: Room, message: ClientMessage): boolean => {
    const member = room.viewers.get(session.id);
    if (message.type === 'leave') {
      leave(session, 'host-ended');
      return true;
    }
    if (!member?.approved) return false;
    switch (message.type) {
      case 'signal': {
        if (message.to === null) return false;
        const target = message.to === session.id ? undefined : room.viewers.get(message.to);
        // A outra pessoa pode ter saído enquanto a mensagem vinha; não é erro.
        if (!target?.approved) return true;
        // Aqui a fila cheia é culpa de quem parou de ler, e não de quem respondeu a ele. A pessoa ainda pode retomar.
        const backlog = sessions.get(target.id)?.socket;
        if (backlog && backlog.bufferedAmount > MAX_HOST_BACKLOG_BYTES) {
          backlog.terminate();
          return true;
        }
        target.send({ type: 'signal', from: session.id, data: message.data });
        return true;
      }
      case 'call-status':
        if (member.muted === message.muted && member.deafened === message.deafened) return true;
        member.muted = message.muted;
        member.deafened = message.deafened;
        syncCall(room);
        return true;
      case 'share': {
        const mine = room.sharer === session.id;
        if (mine === message.on) return true;
        if (message.on && room.sharer && !message.replace) {
          send(session, { type: 'error', code: 'share-busy' });
          return true;
        }
        const pause = message.on ? shares.hit(session.id) : 0;
        if (pause > 0) {
          send(session, { type: 'error', code: 'share-rate-limited', retryAfterSeconds: pause });
          return true;
        }
        room.sharer = message.on ? session.id : null;
        room.marks = null;
        syncCall(room);
        announce(room, message.on ? 'share-started' : 'share-stopped', member.nickname);
        return true;
      }
      case 'chat:send':
        chat(session, room, message.text);
        return true;
      case 'set-marks':
        // A vez pode ter passado para outra pessoa enquanto a mensagem vinha.
        if (room.sharer !== session.id || room.marks === message.on) return true;
        room.marks = message.on;
        syncCall(room);
        return true;
      case 'mark':
        if (room.sharer !== null) mark(session, room, message.x, message.y);
        return true;
      case 'ink':
        if (room.sharer !== null) ink(session, room, message.stroke, message.points);
        return true;
      case 'ink:clear':
        if (room.sharer === session.id) clearInk(room);
        return true;
      case 'extras':
        if (member.extras) return true;
        member.extras = true;
        syncCall(room);
        return true;
      case 'file:offer':
        offer(session, room, message);
        return true;
      case 'file:withdraw':
        retract(room, session.id, message.transferId);
        return true;
      case 'view-quality':
        if (member.view === message.view) return true;
        member.view = message.view;
        syncCall(room);
        return true;
      default:
        return room.host.id === session.id && handleOwner(session, room, message);
    }
  };

  const createRoom = (session: Session, message: Extract<ClientMessage, { type: 'create-room' | 'create-call' }>): void => {
    const wait = creates.hit(session.ip);
    if (wait > 0) return send(session, { type: 'error', code: 'rate-limited', retryAfterSeconds: wait });
    const call = message.type === 'create-call';
    const host = { id: session.id, nickname: message.nickname ?? 'Host', extras: false, send: (outgoing: ServerMessage) => send(session, outgoing) };
    const room = rooms.create({
      kind: call ? 'call' : 'live',
      hasChat: call || message.nickname !== undefined,
      host,
      password: message.password,
      maxViewers: call ? message.maxParticipants : message.maxViewers,
      autoApprove: call && message.autoApprove,
    });
    if (!room) return send(session, { type: 'error', code: 'server-busy' });
    session.role = call ? 'member' : 'host';
    session.room = room;
    log.info('sala.criada', { sala: room.id, tipo: room.kind, limite: room.maxViewers, senha: room.password !== null, abertas: rooms.all().length });
    if (call) {
      room.viewers.set(session.id, { ...host, approved: true, askedAt: Date.now(), muted: false, deafened: false, view: 'original' });
      grantToken(session);
      send(session, { type: 'join-pending', resumeToken: grantResume(session) });
      syncCall(room);
      return sendHistory(session, room);
    }
    send(session, {
      type: 'room-created',
      code: room.code,
      maxViewers: room.maxViewers,
      hasPassword: room.password !== null,
      iceToken: grantToken(session),
      resumeToken: grantResume(session),
      tools: true,
      extras: true,
    });
    remember(room, { kind: 'event', event: 'share-started', name: host.nickname });
    sendHistory(session, room);
  };

  const handle = (session: Session, message: ClientMessage): boolean => {
    if (session.role === 'member' && session.room) return handleMember(session, session.room, message);
    if (session.room) {
      return session.role === 'host'
        ? handleHost(session, session.room, message)
        : handleViewer(session, session.room, message);
    }
    if (message.type === 'create-room' || message.type === 'create-call') {
      createRoom(session, message);
      return true;
    }
    if (message.type === 'join-room' || message.type === 'join-call') {
      joinRoom(session, message);
      return true;
    }
    // Mensagens que cruzaram com o fim da sala (ex.: um candidato ICE atrasado) são ignoradas.
    return true;
  };

  /** Devolve a uma conexão nova o lugar de quem caiu. A antiga pode ainda parecer aberta: ela perde a vez. */
  const resume = (connection: Connection, token: string): void => {
    const { session: fresh, socket } = connection;
    const wait = resumes.hit(connection.ip);
    if (wait > 0) return send(fresh, { type: 'error', code: 'rate-limited', retryAfterSeconds: wait });
    const session = sessionByResumeToken.get(token);
    const room = session?.room;
    if (!session || !room || fresh.room) return send(fresh, { type: 'error', code: 'resume-failed' });

    const previous = session.socket;
    clearTimeout(session.grace);
    sessions.delete(fresh.id);
    session.socket = socket;
    session.ip = connection.ip;
    connection.session = session;
    previous?.terminate();
    log.info('conexao.retomada', { sala: room.id, papel: session.role });

    if (session.role === 'host') {
      const members = [...room.viewers.values()].map(({ id, nickname, approved, view }) => ({ viewerId: id, nickname, approved, view }));
      send(session, { type: 'host-resumed', members });
      return sendHistory(session, room);
    }
    if (session.role === 'member' && room.viewers.get(session.id)?.approved) {
      syncCall(room);
      sendHistory(session, room);
      for (const person of audience(room)) if (person.id !== session.id) person.send({ type: 'viewer-back', viewerId: session.id });
      return;
    }
    const approved = room.viewers.get(session.id)?.approved === true;
    send(session, { type: 'viewer-resumed', viewerId: session.id, paused: room.paused, iceToken: approved ? (session.iceToken ?? grantToken(session)) : null, marks: room.marks, ...forViewer(room) });
    if (!approved) return;
    sendHistory(session, room);
    room.host.send({ type: 'viewer-back', viewerId: session.id });
  };

  /** A conexão caiu sem a pessoa sair: guarda o lugar dela por um prazo. */
  const holdPlace = (session: Session, room: Room): void => {
    log.info('conexao.caiu', { sala: room.id, papel: session.role });
    session.socket = null;
    clearTimeout(session.grace);
    session.grace = setTimeout(() => leave(session, 'host-disconnected'), options.resumeGraceMs ?? RESUME_GRACE_MS);
    session.grace.unref();
    if (room.kind === 'call') syncCall(room);
  };

  const expirePending = (now: number): void => {
    for (const room of rooms.all()) {
      for (const viewer of [...room.viewers.values()]) {
        if (viewer.approved || now - viewer.askedAt < (options.pendingTimeoutMs ?? PENDING_TIMEOUT_MS)) continue;
        removeViewer(room, viewer.id, { type: 'join-rejected', reason: 'timeout' });
        if (room.kind === 'call') syncCall(room);
        else room.host.send({ type: 'viewer-left', viewerId: viewer.id });
      }
    }
  };

  const takeToken = (connection: Connection): boolean => {
    const now = Date.now();
    connection.tokens = Math.min(burst, connection.tokens + ((now - connection.refilledAt) / 1000) * messagesPerSecond);
    connection.refilledAt = now;
    if (connection.tokens < 1) return false;
    connection.tokens -= 1;
    return true;
  };

  wss.on('connection', (socket, request) => {
    // Antes de tudo: sem este ouvinte, uma mensagem inválida derrubaria o processo inteiro.
    // O ws já fecha a conexão com o código certo.
    socket.on('error', () => undefined);
    const ip = clientIp(request, config.clientIpHeader);
    const open = connectionsByIp.get(ip) ?? 0;
    if (open >= MAX_CONNECTIONS_PER_IP) {
      socket.close(1013, 'too many connections');
      return;
    }
    connectionsByIp.set(ip, open + 1);

    const session: Session = {
      id: newId(),
      ip,
      socket,
      role: 'none',
      room: null,
      iceToken: null,
      resumeToken: null,
      chatTimes: [],
      markTimes: [],
      inkTimes: [],
      ink: { stroke: -1, points: 0 },
      offerTimes: [],
      grace: undefined,
    };
    sessions.set(session.id, session);
    const connection: Connection = { socket, ip, alive: true, session, tokens: burst, refilledAt: Date.now() };
    connections.add(connection);
    const idle = setTimeout(() => {
      if (connection.session.role === 'none') socket.close(1000, 'idle');
    }, IDLE_TIMEOUT_MS);

    socket.on('pong', () => {
      connection.alive = true;
    });
    socket.on('message', (data, isBinary) => {
      const { session } = connection;
      // Uma conexão substituída ou expulsa ainda pode ter mensagens na fila; elas já não valem.
      if (session.socket !== socket || socket.readyState !== socket.OPEN) return;
      if (!takeToken(connection)) {
        send(session, { type: 'error', code: 'rate-limited', retryAfterSeconds: 1 });
        expel(session, 'rate limited');
        return;
      }
      const message = isBinary ? null : parseClientMessage(data.toString());
      if (!message) {
        send(session, { type: 'error', code: 'bad-message' });
        expel(session, 'bad message');
        return;
      }
      if (message.type === 'ping') return send(session, { type: 'pong' });
      if (message.type === 'resume') return resume(connection, message.token);
      if (!handle(session, message)) send(session, { type: 'error', code: 'not-allowed' });
    });
    socket.on('close', (code) => {
      clearTimeout(idle);
      connections.delete(connection);
      const { session } = connection;
      if (session.socket === socket) {
        if ((session.role === 'viewer' || session.role === 'member') && GOODBYE_CODES.includes(code)) leave(session, 'host-disconnected');
        if (session.room) {
          holdPlace(session, session.room);
        } else {
          session.socket = null;
          detach(session);
        }
      }
      const left = (connectionsByIp.get(ip) ?? 1) - 1;
      if (left > 0) connectionsByIp.set(ip, left);
      else connectionsByIp.delete(ip);
    });
  });

  const heartbeat = setInterval(() => {
    for (const connection of connections) {
      if (!connection.alive) {
        connection.socket.terminate();
        continue;
      }
      connection.alive = false;
      connection.socket.ping();
    }
    expirePending(Date.now());
    for (const limiter of [creates, joins, failures, shares, roomFailures, refusals, iceRequests, resumes]) limiter.sweep();
  }, options.heartbeatMs ?? HEARTBEAT_MS);
  heartbeat.unref();

  const close = async (): Promise<void> => {
    clearInterval(heartbeat);
    // As salas morrem com o processo, mas o vídeo é direto entre os PCs: os apps seguem sem o servidor.
    for (const session of sessions.values()) clearTimeout(session.grace);
    for (const socket of wss.clients) socket.close(1012, 'server restart');
    wss.close();
    await new Promise<void>((resolve) => {
      server.close(() => resolve());
      setTimeout(() => {
        for (const socket of wss.clients) socket.terminate();
        server.closeAllConnections();
      }, 500).unref();
    });
  };

  return { server, close };
};

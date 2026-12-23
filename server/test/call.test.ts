import { afterEach, describe, expect, it } from 'vitest';
import type { CallRoom } from '../src/protocol.js';
import { Client, createCall, createRoom, joinCall, requestJoin, start, type Running } from './helpers.js';

let running: Running | null = null;
const boot = async (...args: Parameters<typeof start>): Promise<Running> => (running = await start(...args));

afterEach(async () => {
  await running?.app.close();
  running = null;
});

/** O retrato mais novo da chamada, depois de tudo o que já foi enviado. */
const latest = async (client: Client): Promise<CallRoom> => {
  await client.flush();
  const rooms = client.received.filter((message) => message.type === 'call-room');
  const room = rooms.at(-1);
  if (!room) throw new Error('Sem retrato da chamada.');
  return room;
};
const names = ({ members }: CallRoom) => members.map(({ nickname }) => nickname);
const texts = (client: Client) => client.received.flatMap((message) => (message.type === 'chat:message' ? [message.entry.kind === 'event' ? `${message.entry.name} ${message.entry.event}` : message.entry.kind === 'file' ? message.entry.file.name : message.entry.text] : []));

describe('chamada de áudio', () => {
  it('entra sozinho quem tem o código, e todos veem a mesma sala', async () => {
    const { ws, http } = await boot();
    const { owner, room } = await createCall(ws);
    const ana = await joinCall(ws, room.code, 'Ana');
    const seen = await ana.next('call-room');
    expect(names(seen)).toEqual(['Dona', 'Ana']);
    expect(seen).toMatchObject({ owner: room.self, sharer: null, waiting: [], maxParticipants: 8 });
    expect(names(await latest(owner))).toEqual(['Dona', 'Ana']);
    expect((await fetch(`${http}/ice`, { headers: { Authorization: `Bearer ${seen.iceToken}` } })).status).toBe(200);
  });

  it('com sala de espera, só entra quem o dono aceita, e quem espera não vê nem fala nada', async () => {
    const { ws } = await boot();
    const { owner, room } = await createCall(ws, { autoApprove: false });
    const ana = await joinCall(ws, room.code, 'Ana');
    await ana.next('join-pending');
    const { waiting } = await latest(owner);
    expect(waiting.map(({ nickname }) => nickname)).toEqual(['Ana']);
    owner.send({ type: 'chat:send', text: 'segredo da sala' });
    for (const message of [{ type: 'chat:send', text: 'oi' }, { type: 'share', on: true, replace: true }, { type: 'signal', to: room.self, data: { kind: 'restart' } }] as const) {
      ana.send(message);
      expect((await ana.next('error')).code).toBe('not-allowed');
    }
    await owner.flush();
    expect(ana.received).toEqual([]);
    owner.send({ type: 'approve', viewerId: waiting[0]?.id ?? '' });
    expect(names(await ana.next('call-room'))).toEqual(['Dona', 'Ana']);
    // A conversa guardada chega a quem acabou de entrar.
    expect((await ana.next('chat:history')).entries).toMatchObject([{ kind: 'message', senderName: 'Dona', text: 'segredo da sala' }]);
  });

  it('confere a senha, respeita a tranca e não passa do limite', async () => {
    const { ws } = await boot();
    const { owner, room } = await createCall(ws, { password: 'abre-te', max: 2 });
    expect((await (await joinCall(ws, room.code, 'Ana', 'errada')).next('error')).code).toBe('invalid-credentials');
    owner.send({ type: 'set-locked', locked: true });
    await owner.flush();
    expect((await (await joinCall(ws, room.code, 'Ana', 'abre-te')).next('error')).code).toBe('room-locked');
    owner.send({ type: 'set-locked', locked: false });
    await owner.flush();
    await (await joinCall(ws, room.code, 'Ana', 'abre-te')).next('call-room');
    expect((await (await joinCall(ws, room.code, 'Beto', 'abre-te')).next('error')).code).toBe('room-full');
  });

  it('diz quando o código é do outro tipo de sala, mas só a quem acertou a senha', async () => {
    const { ws } = await boot();
    const { room } = await createCall(ws, { password: 'x1' });
    expect(await (await requestJoin(ws, room.code, 'Ana', 'x1')).next('error')).toEqual({ type: 'error', code: 'invalid-credentials', kind: 'call' });
    expect(await (await requestJoin(ws, room.code, 'Ana', 'errada')).next('error')).toEqual({ type: 'error', code: 'invalid-credentials' });
    const { room: live } = await createRoom(ws);
    expect(await (await joinCall(ws, live.code, 'Ana')).next('error')).toMatchObject({ kind: 'live' });
  });

  it('entrega a sinalização só entre quem está dentro', async () => {
    const { ws } = await boot();
    const { owner, room } = await createCall(ws);
    const ana = await joinCall(ws, room.code, 'Ana');
    const { self } = await ana.next('call-room');
    owner.send({ type: 'signal', to: self, data: { kind: 'offer', sdp: 'v=0' } });
    expect((await ana.next('signal')).from).toBe(room.self);
    const { owner: stranger } = await createCall(ws);
    stranger.send({ type: 'signal', to: self, data: { kind: 'offer', sdp: 'v=0' } });
    await stranger.flush();
    await ana.flush();
    expect(ana.received.filter(({ type }) => type === 'signal')).toEqual([]);
  });

  it('só o dono expulsa, e quem saiu assim não volta sozinho', async () => {
    const { ws } = await boot();
    const { owner, room } = await createCall(ws);
    const ana = await joinCall(ws, room.code, 'Ana');
    const { self } = await ana.next('call-room');
    ana.send({ type: 'kick', viewerId: room.self });
    expect((await ana.next('error')).code).toBe('not-allowed');
    owner.send({ type: 'kick', viewerId: self });
    await ana.next('kicked');
    const back = await joinCall(ws, room.code, 'Ana');
    await back.next('join-pending');
    const seen = await latest(owner);
    expect(seen.autoApprove).toBe(false);
    expect(names(seen)).toEqual(['Dona']);
    expect(seen.waiting).toHaveLength(1);
  });

  it('continua sem o dono, passa o posto a quem está há mais tempo e some quando esvazia', async () => {
    const { ws } = await boot();
    const { owner, room } = await createCall(ws);
    const ana = await joinCall(ws, room.code, 'Ana');
    const { self } = await ana.next('call-room');
    const beto = await joinCall(ws, room.code, 'Beto');
    await beto.next('call-room');
    owner.send({ type: 'leave' });
    await owner.flush();
    const seen = await latest(beto);
    expect(seen.owner).toBe(self);
    expect(names(seen)).toEqual(['Ana', 'Beto']);
    ana.send({ type: 'leave' });
    beto.socket.close(1000);
    await beto.closed();
    await ana.flush();
    expect((await (await joinCall(ws, room.code, 'Davi')).next('error')).code).toBe('invalid-credentials');
  });

  it('quem cai volta ao mesmo lugar, e os outros ficam sabendo', async () => {
    const { ws } = await boot();
    const { owner, room, resumeToken } = await createCall(ws);
    const ana = await joinCall(ws, room.code, 'Ana');
    const { self } = await ana.next('call-room');
    owner.socket.terminate();
    await new Promise((resolve) => setTimeout(resolve, 60));
    expect((await latest(ana)).members.find(({ id }) => id === room.self)?.online).toBe(false);
    ana.send({ type: 'call-status', muted: true, deafened: false });
    const back = await Client.open(ws);
    back.send({ type: 'resume', token: resumeToken });
    const seen = await back.next('call-room');
    expect(seen).toMatchObject({ self: room.self, owner: room.self, code: room.code });
    expect(seen.members.find(({ id }) => id === self)?.muted).toBe(true);
    expect((await ana.next('viewer-back')).viewerId).toBe(room.self);
    expect((await latest(ana)).members.every(({ online }) => online)).toBe(true);
  });

  it('permite uma transmissão por vez, e a troca é pedida de propósito', async () => {
    const { ws } = await boot();
    const { owner, room } = await createCall(ws);
    const ana = await joinCall(ws, room.code, 'Ana');
    const { self } = await ana.next('call-room');
    owner.send({ type: 'share', on: true, replace: false });
    await owner.flush();
    expect((await latest(ana)).sharer).toBe(room.self);
    ana.send({ type: 'share', on: true, replace: false });
    expect((await ana.next('error')).code).toBe('share-busy');
    ana.send({ type: 'share', on: true, replace: true });
    await ana.flush();
    expect((await latest(owner)).sharer).toBe(self);
    // A ordem atrasada de quem já perdeu a vez não derruba a transmissão nova.
    owner.send({ type: 'share', on: false, replace: false });
    await owner.flush();
    expect((await latest(owner)).sharer).toBe(self);
    ana.send({ type: 'leave' });
    await ana.flush();
    expect((await latest(owner)).sharer).toBeNull();
    expect(texts(owner)).toEqual(['Ana joined', 'Dona share-started', 'Ana share-started', 'Ana left']);
  });
});

describe('chat', () => {
  it('funciona na transmissão, entre host e viewers aceitos, com os dados do servidor', async () => {
    const { ws } = await boot();
    const host = await Client.open(ws);
    host.send({ type: 'create-room', password: null, maxViewers: 5, nickname: 'Rafa' });
    const room = await host.next('room-created');
    const ana = await requestJoin(ws, room.code, 'Ana');
    await ana.next('join-pending');
    ana.send({ type: 'chat:send', text: 'me deixa entrar' });
    expect((await ana.next('error')).code).toBe('not-allowed');
    host.send({ type: 'approve', viewerId: (await host.next('join-request')).viewerId });
    const { viewerId } = await ana.next('join-approved');
    ana.send({ type: 'chat:send', text: '  olá\r\nvocês\u202E\u0007 👨‍👩‍👧  ' });
    host.send({ type: 'chat:send', text: 'oi' });
    await ana.flush();
    await host.flush();
    const entries = host.received.flatMap((message) => (message.type === 'chat:message' ? [message.entry] : []));
    expect(entries).toMatchObject([
      { kind: 'event', event: 'joined', name: 'Ana' },
      { kind: 'message', senderId: viewerId, senderName: 'Ana', text: 'olá\nvocês 👨‍👩‍👧' },
      { kind: 'message', senderName: 'Rafa', text: 'oi' },
    ]);
    expect(new Set(entries.map(({ id }) => id)).size).toBe(3);
    expect(entries.every(({ at }) => Math.abs(at - Date.now()) < 5_000)).toBe(true);
    // A ordem é a mesma para todos.
    expect(texts(ana)).toEqual(texts(host));
  });

  it('aceita 500 caracteres depois de aparar, recusa vazio e maior sem expulsar ninguém', async () => {
    const { ws } = await boot();
    const { owner } = await createCall(ws);
    owner.send({ type: 'chat:send', text: `  ${'a'.repeat(500)}  ` });
    expect((await owner.next('chat:message')).entry).toMatchObject({ text: 'a'.repeat(500) });
    for (const text of ['a'.repeat(501), '   \n ']) {
      owner.send({ type: 'chat:send', text });
      expect((await owner.next('error')).code).toBe('chat-invalid');
    }
    expect(owner.closeCode).toBeNull();
  });

  it('deixa passar 5 mensagens a cada 5 s por pessoa, e avisa quanto falta', async () => {
    const { ws } = await boot();
    const { owner, room } = await createCall(ws);
    const ana = await joinCall(ws, room.code, 'Ana');
    await ana.next('call-room');
    for (let i = 1; i <= 6; i++) owner.send({ type: 'chat:send', text: `m${i}` });
    const error = await owner.next('error');
    expect(error.code).toBe('chat-rate-limited');
    expect(error.retryAfterSeconds).toBeGreaterThan(0);
    expect(error.retryAfterSeconds).toBeLessThanOrEqual(5);
    ana.send({ type: 'chat:send', text: 'eu ainda posso' });
    await ana.flush();
    expect(texts(ana)).toEqual(['Ana joined', 'm1', 'm2', 'm3', 'm4', 'm5', 'eu ainda posso']);
  });

  it('guarda só as 50 últimas, e apaga tudo com a sala', async () => {
    const { ws } = await boot({ limits: { shares: 100 } });
    const { owner, room } = await createCall(ws, { max: 8 });
    // Entradas e saídas também ocupam o histórico, e não têm limite de mensagens por segundo.
    for (let i = 0; i < 27; i++) {
      owner.send({ type: 'share', on: true, replace: false });
      owner.send({ type: 'share', on: false, replace: false });
    }
    owner.send({ type: 'chat:send', text: 'por último' });
    await owner.flush();
    const ana = await joinCall(ws, room.code, 'Ana');
    const { entries } = await ana.next('chat:history');
    expect(entries).toHaveLength(50);
    expect(entries.at(-1)).toMatchObject({ text: 'por último' });
  });

  it('com o host no app 0.3.0, que não mostra o chat, ninguém fala sozinho sem saber', async () => {
    const { ws } = await boot();
    const { host, room } = await createRoom(ws);
    const ana = await requestJoin(ws, room.code);
    host.send({ type: 'approve', viewerId: (await host.next('join-request')).viewerId });
    await ana.next('join-approved');
    ana.send({ type: 'chat:send', text: 'oi' });
    expect((await ana.next('error')).code).toBe('not-allowed');
    await host.flush();
    expect([...ana.received, ...host.received].filter(({ type }) => type.startsWith('chat:'))).toEqual([]);
  });

  it('começar e parar a transmissão sem parar não apaga a conversa, e parar sempre funciona', async () => {
    const { ws } = await boot();
    const { owner, room } = await createCall(ws);
    const ana = await joinCall(ws, room.code, 'Ana');
    await ana.next('call-room');
    owner.send({ type: 'chat:send', text: 'importante' });
    for (let i = 0; i < 40; i++) {
      ana.send({ type: 'share', on: true, replace: true });
      ana.send({ type: 'share', on: false, replace: false });
    }
    expect(await ana.next('error')).toMatchObject({ code: 'share-rate-limited' });
    const seen = await latest(ana);
    expect(seen.sharer).toBeNull();
    const { entries } = await (await joinCall(ws, room.code, 'Bia')).next('chat:history');
    expect(entries.some((entry) => entry.kind === 'message' && entry.text === 'importante')).toBe(true);
    expect(entries.length).toBeLessThan(20);
  });

  it('quem para de ler derruba a própria conexão, e não a de quem responde a ele', async () => {
    const { ws } = await boot({ limits: { messagesPerSecond: 1_000 } });
    const { owner, room } = await createCall(ws);
    const troll = await joinCall(ws, room.code, 'Troll');
    const { self } = await troll.next('call-room');
    troll.socket.pause();
    const sdp = `v=0${'x'.repeat(47_000)}`;
    let away = false;
    for (let i = 0; i < 400 && !away; i++) {
      owner.send({ type: 'signal', to: self, data: { kind: 'offer', sdp } });
      if (i % 20 === 0) away = (await latest(owner)).members.some(({ id, online }) => id === self && !online);
    }
    expect(away).toBe(true);
    expect(owner.closeCode).toBeNull();
    troll.socket.terminate();
  });
});

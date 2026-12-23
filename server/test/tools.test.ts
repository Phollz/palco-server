import { afterEach, describe, expect, it, vi } from 'vitest';
import { MARK_BURST, MARK_WINDOW_MS, parseClientMessage, parseServerMessage } from '../src/protocol.js';
import { Client, createCall, createRoom, joinCall, requestJoin, start, type Running } from './helpers.js';

let running: Running | null = null;
const boot = async (...args: Parameters<typeof start>): Promise<Running> => (running = await start(...args));

afterEach(async () => {
  vi.useRealTimers();
  await running?.app.close();
  running = null;
});

const marksOf = (client: Client) => client.received.filter((message) => message.type === 'mark');

/** Uma transmissão no ar, com o host de um app que conhece as marcações. */
const live = async (names: string[], marks: boolean | null = true) => {
  const { ws } = await boot();
  const { host, room } = await createRoom(ws);
  if (marks !== null) host.send({ type: 'set-marks', on: marks });
  const viewers = [];
  for (const name of names) {
    const client = await requestJoin(ws, room.code, name);
    const { viewerId } = await host.next('join-request');
    host.send({ type: 'approve', viewerId });
    viewers.push({ client, id: viewerId, approved: await client.next('join-approved') });
  }
  return { ws, host, room, viewers };
};

describe('apontar na tela', () => {
  it('chega ao host e a todos os que assistem, com o nome posto pelo servidor', async () => {
    const { host, room, viewers } = await live(['Ana', 'Bia']);
    const [ana, bia] = viewers;
    expect(room.tools).toBe(true);
    expect(ana?.approved.marks).toBe(true);
    ana?.client.send({ type: 'mark', x: 0.25, y: 1 });
    const expected = { type: 'mark', from: ana?.id, name: 'Ana', x: 0.25, y: 1 };
    expect(await host.next('mark')).toEqual(expected);
    expect(await bia?.client.next('mark')).toEqual(expected);
  });

  it('só aceita posições de 0 a 1, e nada além delas', () => {
    const parse = (message: object) => parseClientMessage(JSON.stringify({ type: 'mark', ...message }));
    expect(parse({ x: 0, y: 1 })).toEqual({ type: 'mark', x: 0, y: 1 });
    for (const bad of [{ x: -0.01, y: 0.5 }, { x: 0.5, y: 1.01 }, { x: '0.5', y: 0.5 }, { x: null, y: 0.5 }, { x: 0.5 }, { x: 0.5, y: 0.5, name: 'Host' }]) expect(parse(bad)).toBeNull();
    // JSON não tem NaN nem infinito, mas aceita um número grande demais para caber.
    expect(parseClientMessage('{"type":"mark","x":1e999,"y":0.5}')).toBeNull();
    expect(parseServerMessage('{"type":"mark","from":"0123456789abcdef","name":"Ana","x":2,"y":0}')).toBeNull();
  });

  it('quem manda uma posição fora da tela é desconectado, e os outros não veem nada', async () => {
    const { host, viewers } = await live(['Ana']);
    viewers[0]?.client.socket.send('{"type":"mark","x":5,"y":0.5}');
    expect((await viewers[0]?.client.next('error'))?.code).toBe('bad-message');
    await host.next('viewer-left');
    expect(marksOf(host)).toEqual([]);
  });

  it('deixa passar 2 por segundo de cada pessoa, sem derrubar quem insiste nem gastar a vez das outras', async () => {
    const { host, viewers } = await live(['Ana', 'Bia']);
    const [ana, bia] = viewers;
    vi.useFakeTimers({ toFake: ['Date'] });
    for (let i = 0; i < 6; i++) ana?.client.send({ type: 'mark', x: i / 10, y: 0.5 });
    await ana?.client.flush();
    bia?.client.send({ type: 'mark', x: 0.9, y: 0.9 });
    await bia?.client.flush();
    await host.flush();
    expect(marksOf(host)).toMatchObject([{ name: 'Ana', x: 0 }, { name: 'Ana', x: 0.1 }, { name: 'Bia', x: 0.9 }]);
    expect(MARK_BURST).toBe(2);
    vi.advanceTimersByTime(MARK_WINDOW_MS);
    ana?.client.send({ type: 'mark', x: 1, y: 1 });
    await ana?.client.flush();
    await host.flush();
    expect(marksOf(host)).toHaveLength(4);
    expect(ana?.client.closeCode).toBeNull();
    expect(ana?.client.received.some(({ type }) => type === 'error')).toBe(false);
  });

  it('quem espera na porta não aponta', async () => {
    const { ws, host, room } = await live(['Ana']);
    const stranger = await requestJoin(ws, room.code, 'Estranho');
    await stranger.next('join-pending');
    stranger.send({ type: 'mark', x: 0.5, y: 0.5 });
    expect((await stranger.next('error')).code).toBe('not-allowed');
    await host.flush();
    expect(marksOf(host)).toEqual([]);
  });

  it('o host desliga e liga a qualquer momento, e todos ficam sabendo', async () => {
    const { host, viewers } = await live(['Ana']);
    const ana = viewers[0]?.client as Client;
    host.send({ type: 'set-marks', on: false });
    expect((await ana.next('marks')).on).toBe(false);
    ana.send({ type: 'mark', x: 0.5, y: 0.5 });
    await ana.flush();
    await host.flush();
    expect(marksOf(host)).toEqual([]);
    host.send({ type: 'set-marks', on: true });
    expect((await ana.next('marks')).on).toBe(true);
    // Só quem transmite decide.
    ana.send({ type: 'set-marks', on: false });
    expect((await ana.next('error')).code).toBe('not-allowed');
  });

  it('com o host num app antigo, quem assiste é avisado de que não há marcações', async () => {
    const { host, viewers } = await live(['Ana'], null);
    expect(viewers[0]?.approved.marks).toBeNull();
    viewers[0]?.client.send({ type: 'mark', x: 0.5, y: 0.5 });
    await viewers[0]?.client.flush();
    await host.flush();
    expect(marksOf(host)).toEqual([]);
  });

  it('na chamada, vale para a tela no ar, e quem decide é quem transmite', async () => {
    const { ws } = await boot();
    const { owner, room } = await createCall(ws);
    const ana = await joinCall(ws, room.code, 'Ana');
    const entered = await ana.next('call-room');
    expect(entered).toMatchObject({ tools: true, marks: null });
    const people = [owner, ana];
    const quiet = async () => {
      for (const person of people) await person.flush();
      const seen = people.flatMap(marksOf);
      for (const person of people) person.received.length = 0;
      return seen;
    };
    // Sem tela no ar, não há onde apontar.
    owner.send({ type: 'mark', x: 0.5, y: 0.5 });
    ana.send({ type: 'share', on: true, replace: false });
    owner.send({ type: 'set-marks', on: true });
    expect(await quiet()).toEqual([]);
    ana.send({ type: 'set-marks', on: true });
    await ana.flush();
    owner.send({ type: 'mark', x: 0.5, y: 0.5 });
    expect(await quiet()).toMatchObject([{ name: 'Dona', from: room.self }, { name: 'Dona' }]);
    // Outra tela começa do zero: a permissão era da anterior.
    owner.send({ type: 'share', on: true, replace: true });
    expect((await ana.next('call-room')).marks).toBeNull();
  });
});

describe('qualidade escolhida por quem assiste', () => {
  it('vai só para o host, uma vez por mudança', async () => {
    const { host, viewers } = await live(['Ana', 'Bia']);
    const [ana, bia] = viewers;
    ana?.client.send({ type: 'view-quality', view: 'light' });
    ana?.client.send({ type: 'view-quality', view: 'light' });
    expect(await host.next('view-quality')).toEqual({ type: 'view-quality', viewerId: ana?.id, view: 'light' });
    await ana?.client.flush();
    await host.flush();
    await bia?.client.flush();
    expect([...host.received, ...(bia?.client.received ?? [])].some(({ type }) => type === 'view-quality')).toBe(false);
    expect(parseClientMessage('{"type":"view-quality","view":"8k"}')).toBeNull();
  });

  it('o host que caiu recebe na volta o que foi escolhido enquanto isso', async () => {
    const { ws, host, room, viewers } = await live(['Ana']);
    host.socket.terminate();
    viewers[0]?.client.send({ type: 'view-quality', view: 'economy' });
    await viewers[0]?.client.flush();
    const back = await Client.open(ws);
    back.send({ type: 'resume', token: room.resumeToken });
    expect((await back.next('host-resumed')).members).toEqual([{ viewerId: viewers[0]?.id, nickname: 'Ana', approved: true, view: 'economy' }]);
  });

  it('na chamada, faz parte do retrato da sala', async () => {
    const { ws } = await boot();
    const { owner, room } = await createCall(ws);
    const ana = await joinCall(ws, room.code, 'Ana');
    await ana.next('call-room');
    await owner.next('call-room');
    ana.send({ type: 'view-quality', view: 'economy' });
    expect((await owner.next('call-room')).members.map(({ nickname, view }) => [nickname, view])).toEqual([['Dona', 'original'], ['Ana', 'economy']]);
  });
});

describe('conversa entre versões', () => {
  it('o que um servidor anterior não diz vira "não tem", e nunca um erro', () => {
    const token = 'a'.repeat(43);
    const approved = parseServerMessage(JSON.stringify({ type: 'join-approved', viewerId: '0123456789abcdef', paused: false, iceToken: token }));
    expect(approved).toMatchObject({ marks: null });
    const created = parseServerMessage(JSON.stringify({ type: 'room-created', code: 'ABCD-EFGH', maxViewers: 5, hasPassword: false, iceToken: token, resumeToken: token }));
    expect(created).toMatchObject({ tools: false });
  });
});

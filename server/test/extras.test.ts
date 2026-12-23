import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanFileName, INK_BURST, INK_WINDOW_MS, MAX_FILE_BYTES, MAX_INK_BATCH, MAX_OPEN_OFFERS, MAX_STROKE_POINTS, OFFER_BURST, OFFER_WINDOW_MS, parseClientMessage, parseServerMessage, type FileInfo } from '../src/protocol.js';
import { Client, createCall, joinCall, requestJoin, start, type Running } from './helpers.js';

let running: Running | null = null;
const boot = async (...args: Parameters<typeof start>): Promise<Running> => (running = await start(...args));

afterEach(async () => {
  vi.useRealTimers();
  await running?.app.close();
  running = null;
});

const id = (n: number): string => n.toString(16).padStart(16, '0');
const file = (n: number, change: Partial<FileInfo> = {}): FileInfo => ({ transferId: id(n), name: `mapa-${n}.zip`, size: 1_000 + n, mimeType: 'application/zip', sha256: 'ab'.repeat(32), ...change });
const inkOf = (client: Client) => client.received.filter((message) => message.type === 'ink');
const filesOf = (client: Client) => client.received.flatMap((message) => (message.type === 'chat:message' && message.entry.kind === 'file' ? [message.entry] : []));
const settle = async (...clients: (Client | undefined)[]) => {
  for (const client of clients) await client?.flush();
};

/** `modern`: o app do host conhece a 0.6.0. */
const live = async (names: string[], { modern = true, chat = true } = {}) => {
  const { ws } = await boot();
  const host = await Client.open(ws);
  host.send({ type: 'create-room', password: null, maxViewers: 5, ...(chat && { nickname: 'Host' }) });
  const room = await host.next('room-created');
  if (modern) host.send({ type: 'extras' });
  host.send({ type: 'set-marks', on: true });
  const viewers = [];
  for (const name of names) {
    const client = await requestJoin(ws, room.code, name);
    const { viewerId } = await host.next('join-request');
    host.send({ type: 'approve', viewerId });
    const approved = await client.next('join-approved');
    if (approved.extras) client.send({ type: 'extras' });
    viewers.push({ client, id: viewerId, approved });
  }
  await settle(host, ...viewers.map(({ client }) => client));
  return { ws, host, room, viewers };
};

describe('compatibilidade', () => {
  it('quem assiste só fica sabendo do que é novo se o app do host também conhece', async () => {
    const modern = await live(['Ana']);
    expect(modern.room.extras).toBe(true);
    expect(modern.viewers[0]?.approved.extras).toBe(true);
    await running?.app.close();
    const old = await live(['Ana'], { modern: false });
    expect(old.viewers[0]?.approved.extras).toBeUndefined();
  });

  it('um app anterior não recebe desenho nenhum', async () => {
    const { host, viewers } = await live(['Ana', 'Bia'], { modern: false });
    const [ana, bia] = viewers;
    ana?.client.send({ type: 'extras' });
    ana?.client.send({ type: 'ink', stroke: 0, points: [0.1, 0.1] });
    await settle(ana?.client, bia?.client, host);
    expect(inkOf(host)).toEqual([]);
    expect(inkOf(bia?.client as Client)).toEqual([]);
  });
});

describe('arquivos no chat', () => {
  it('só os dados do arquivo passam pelo servidor, com o autor posto por ele', async () => {
    const { host, viewers } = await live(['Ana', 'Bia']);
    host.send({ type: 'file:offer', ...file(1) });
    await settle(host, viewers[0]?.client, viewers[1]?.client);
    for (const { client } of viewers) expect(filesOf(client)).toMatchObject([{ kind: 'file', senderName: 'Host', file: file(1), gone: false }]);
  });

  it('na transmissão, a oferta de um espectador só aparece para o host e para ele', async () => {
    const { ws, host, room, viewers } = await live(['Ana', 'Bia']);
    const [ana, bia] = viewers;
    ana?.client.send({ type: 'file:offer', ...file(1) });
    await settle(ana?.client, host, bia?.client);
    expect(filesOf(host)).toMatchObject([{ senderId: ana?.id, senderName: 'Ana' }]);
    expect(filesOf(ana?.client as Client)).toHaveLength(1);
    expect(filesOf(bia?.client as Client)).toEqual([]);
    // Nem quem chega depois fica sabendo.
    host.send({ type: 'file:offer', ...file(2) });
    await settle(host);
    const late = await requestJoin(ws, room.code, 'Caio');
    host.send({ type: 'approve', viewerId: (await host.next('join-request')).viewerId });
    const { entries } = await late.next('chat:history');
    expect(entries.flatMap((entry) => (entry.kind === 'file' ? [entry.file.transferId] : []))).toEqual([id(2)]);
  });

  it('na chamada, todos veem, e o que é de quem saiu fica indisponível', async () => {
    const { ws } = await boot();
    const { owner, room } = await createCall(ws);
    const ana = await joinCall(ws, room.code, 'Ana');
    const bia = await joinCall(ws, room.code, 'Bia');
    ana.send({ type: 'file:offer', ...file(1) });
    await settle(ana, owner, bia);
    expect(filesOf(owner)).toHaveLength(1);
    expect(filesOf(bia)).toHaveLength(1);
    ana.send({ type: 'leave' });
    expect((await bia.next('file:gone')).transferIds).toEqual([id(1)]);
    const caio = await joinCall(ws, room.code, 'Caio');
    const { entries } = await caio.next('chat:history');
    expect(entries.find((entry) => entry.kind === 'file')).toMatchObject({ gone: true });
  });

  it('quem ofereceu pode voltar atrás, e ninguém retira o arquivo de outra pessoa', async () => {
    const { host, viewers } = await live(['Ana']);
    host.send({ type: 'file:offer', ...file(1) });
    await settle(host);
    viewers[0]?.client.send({ type: 'file:withdraw', transferId: id(1) });
    await settle(viewers[0]?.client, host);
    expect(host.received.some(({ type }) => type === 'file:gone')).toBe(false);
    host.send({ type: 'file:withdraw', transferId: id(1) });
    expect((await viewers[0]?.client.next('file:gone'))?.transferIds).toEqual([id(1)]);
  });

  it('recusa quem oferece demais, sem derrubar a pessoa nem repetir o que já está lá', async () => {
    const { host, viewers } = await live(['Ana']);
    vi.useFakeTimers({ toFake: ['Date'] });
    host.send({ type: 'file:offer', ...file(0) });
    host.send({ type: 'file:offer', ...file(0) });
    for (let i = 1; i <= OFFER_BURST; i++) host.send({ type: 'file:offer', ...file(i) });
    await settle(host, viewers[0]?.client);
    expect(filesOf(viewers[0]?.client as Client)).toHaveLength(OFFER_BURST);
    expect((await host.next('file:gone')).transferIds).toEqual([id(OFFER_BURST)]);
    for (let i = OFFER_BURST; i < MAX_OPEN_OFFERS + 1; i++) {
      vi.advanceTimersByTime(OFFER_WINDOW_MS);
      host.send({ type: 'file:offer', ...file(100 + i) });
      await settle(host);
    }
    await settle(viewers[0]?.client);
    expect(filesOf(viewers[0]?.client as Client)).toHaveLength(MAX_OPEN_OFFERS);
    expect(host.closeCode).toBeNull();
  });

  it('quem espera na porta não oferece, e uma sala sem chat não aceita', async () => {
    const { ws, host, room } = await live([]);
    const stranger = await requestJoin(ws, room.code, 'Estranho');
    await stranger.next('join-pending');
    stranger.send({ type: 'file:offer', ...file(1) });
    expect((await stranger.next('error')).code).toBe('not-allowed');
    await settle(host);
    expect(filesOf(host)).toEqual([]);
    await running?.app.close();
    const silent = await live([], { chat: false });
    silent.host.send({ type: 'file:offer', ...file(1) });
    expect((await silent.host.next('error')).code).toBe('not-allowed');
  });

  it('só aceita uma oferta bem formada', () => {
    const parse = (change: object) => parseClientMessage(JSON.stringify({ type: 'file:offer', ...file(1), ...change }));
    expect(parse({})).toEqual({ type: 'file:offer', ...file(1) });
    expect(parse({ size: MAX_FILE_BYTES })).not.toBeNull();
    for (const bad of [{ size: MAX_FILE_BYTES + 1 }, { size: 0 }, { size: 1.5 }, { size: -1 }, { sha256: 'xyz' }, { sha256: 'AB'.repeat(32) }, { transferId: '../../x' }, { mimeType: '<script>' }, { name: '' }, { name: '...' }, { senderId: id(9) }]) {
      expect(parse(bad), JSON.stringify(bad)).toBeNull();
    }
  });

  it('o nome vira um arquivo comum, sem pasta e sem truques', () => {
    expect(cleanFileName('..\\..\\Windows\\System32\\a.dll')).toBe('a.dll');
    expect(cleanFileName('/etc/passwd')).toBe('passwd');
    // O caractere que inverte a leitura faria "fotogpj.exe" aparecer como "fotoexe.jpg".
    expect(cleanFileName('foto\u202Egpj.exe')).toBe('fotogpj.exe');
    expect(cleanFileName('virus.exe. . ')).toBe('virus.exe');
    expect(cleanFileName('a<b>:c|d?.txt')).toBe('a_b__c_d_.txt');
    expect(cleanFileName('CON.txt')).toBe('_CON.txt');
    expect(cleanFileName('x:Zone.Identifier')).toBe('x_Zone.Identifier');
    const long = cleanFileName(`${'n'.repeat(300)}.save`) ?? '';
    expect([long.length, long.endsWith('.save')]).toEqual([120, true]);
    expect(cleanFileName(' . ')).toBeNull();
  });
});

describe('desenho na tela', () => {
  it('chega ao host e aos outros, e não volta para quem desenhou', async () => {
    const { host, viewers } = await live(['Ana', 'Bia']);
    const [ana, bia] = viewers;
    ana?.client.send({ type: 'ink', stroke: 7, points: [0, 1, 0.5, 0.25] });
    const expected = { type: 'ink', from: ana?.id, name: 'Ana', stroke: 7, points: [0, 1, 0.5, 0.25] };
    expect(await host.next('ink')).toEqual(expected);
    expect(await bia?.client.next('ink')).toEqual(expected);
    await settle(ana?.client);
    expect(inkOf(ana?.client as Client)).toEqual([]);
  });

  it('só aceita pares de 0 a 1, e nunca mais que um pacote', () => {
    const parse = (change: object) => parseClientMessage(JSON.stringify({ type: 'ink', stroke: 0, points: [0, 1], ...change }));
    expect(parse({})).toEqual({ type: 'ink', stroke: 0, points: [0, 1] });
    expect(parse({ points: Array(MAX_INK_BATCH * 2).fill(0.5) })).not.toBeNull();
    const bad = [{ points: [] }, { points: [0.5] }, { points: [0.5, 1.01] }, { points: [-0.1, 0] }, { points: ['0', 1] }, { points: [null, 0] }, { points: Array(MAX_INK_BATCH * 2 + 2).fill(0.5) }, { stroke: -1 }, { stroke: 1.5 }, { stroke: 70_000 }, { name: 'Host' }, { points: 'x' }];
    for (const change of bad) expect(parse(change), JSON.stringify(change).slice(0, 60)).toBeNull();
    expect(parseServerMessage(JSON.stringify({ type: 'ink', from: id(1), name: 'Ana', stroke: 0, points: [2, 0] }))).toBeNull();
  });

  it('quem manda um pacote fora da imagem é desconectado', async () => {
    const { host, viewers } = await live(['Ana']);
    viewers[0]?.client.socket.send('{"type":"ink","stroke":0,"points":[5,0.5]}');
    expect((await viewers[0]?.client.next('error'))?.code).toBe('bad-message');
    await host.next('viewer-left');
    expect(inkOf(host)).toEqual([]);
  });

  it('deixa passar 20 pacotes por segundo de cada pessoa, sem derrubar quem insiste', async () => {
    const { host, viewers } = await live(['Ana', 'Bia']);
    const [ana, bia] = viewers;
    vi.useFakeTimers({ toFake: ['Date'] });
    for (let i = 0; i < INK_BURST + 15; i++) ana?.client.send({ type: 'ink', stroke: 0, points: [i / 100, 0.5] });
    bia?.client.send({ type: 'ink', stroke: 0, points: [0.9, 0.9] });
    await settle(ana?.client, bia?.client, host);
    expect(inkOf(host).filter(({ name }) => name === 'Ana')).toHaveLength(INK_BURST);
    expect(inkOf(host).filter(({ name }) => name === 'Bia')).toHaveLength(1);
    vi.advanceTimersByTime(INK_WINDOW_MS);
    ana?.client.send({ type: 'ink', stroke: 0, points: [1, 1] });
    await settle(ana?.client, host);
    expect(inkOf(host).filter(({ name }) => name === 'Ana')).toHaveLength(INK_BURST + 1);
    expect(ana?.client.closeCode).toBeNull();
  });

  it('um traço tem tamanho máximo, e o seguinte começa do zero', async () => {
    const { host, viewers } = await live(['Ana']);
    vi.useFakeTimers({ toFake: ['Date'] });
    const points = Array<number>(MAX_INK_BATCH * 2).fill(0.5);
    const packets = MAX_STROKE_POINTS / MAX_INK_BATCH;
    for (let i = 0; i < packets + 3; i++) viewers[0]?.client.send({ type: 'ink', stroke: 1, points });
    await settle(viewers[0]?.client, host);
    expect(inkOf(host)).toHaveLength(packets);
    vi.advanceTimersByTime(INK_WINDOW_MS);
    viewers[0]?.client.send({ type: 'ink', stroke: 2, points });
    await settle(viewers[0]?.client, host);
    expect(inkOf(host)).toHaveLength(packets + 1);
  });

  it('para com as marcações desligadas ou com a transmissão em pausa', async () => {
    const { host, viewers } = await live(['Ana']);
    host.send({ type: 'set-marks', on: false });
    await settle(host);
    viewers[0]?.client.send({ type: 'ink', stroke: 0, points: [0.1, 0.1] });
    await settle(viewers[0]?.client);
    host.send({ type: 'set-marks', on: true });
    host.send({ type: 'set-paused', paused: true });
    await settle(host);
    viewers[0]?.client.send({ type: 'ink', stroke: 0, points: [0.1, 0.1] });
    await settle(viewers[0]?.client, host);
    expect(inkOf(host)).toEqual([]);
  });

  it('só quem transmite apaga os desenhos de todos', async () => {
    const { host, viewers } = await live(['Ana', 'Bia']);
    host.send({ type: 'ink:clear' });
    for (const { client } of viewers) await client.next('ink:clear');
    viewers[0]?.client.send({ type: 'ink:clear' });
    expect((await viewers[0]?.client.next('error'))?.code).toBe('not-allowed');
    await settle(viewers[1]?.client);
    expect(viewers[1]?.client.received.some(({ type }) => type === 'ink:clear')).toBe(false);
  });

  it('na chamada, vale para quem transmite naquele momento', async () => {
    const { ws } = await boot();
    const { owner, room } = await createCall(ws);
    const ana = await joinCall(ws, room.code, 'Ana');
    owner.send({ type: 'extras' });
    ana.send({ type: 'extras' });
    ana.send({ type: 'share', on: true, replace: false });
    ana.send({ type: 'set-marks', on: true });
    await settle(ana, owner);
    owner.send({ type: 'ink', stroke: 0, points: [0.5, 0.5] });
    expect((await ana.next('ink')).points).toEqual([0.5, 0.5]);
    owner.send({ type: 'ink:clear' });
    ana.send({ type: 'ink:clear' });
    await owner.next('ink:clear');
    await settle(owner, ana);
    expect(ana.received.filter(({ type }) => type === 'ink:clear')).toHaveLength(1);
  });
});

describe('pausa pelo escudo de privacidade', () => {
  it('quem assiste, quem chega e quem volta sabem o motivo', async () => {
    const { ws, host, room, viewers } = await live(['Ana']);
    host.send({ type: 'set-paused', paused: true, veiled: true });
    expect(await viewers[0]?.client.next('paused')).toEqual({ type: 'paused', paused: true, veiled: true });
    const late = await requestJoin(ws, room.code, 'Caio');
    host.send({ type: 'approve', viewerId: (await host.next('join-request')).viewerId });
    expect(await late.next('join-approved')).toMatchObject({ paused: true, veiled: true });
    host.send({ type: 'set-paused', paused: true });
    expect(await viewers[0]?.client.next('paused')).toEqual({ type: 'paused', paused: true });
    host.send({ type: 'set-paused', paused: false, veiled: true });
    expect(await viewers[0]?.client.next('paused')).toEqual({ type: 'paused', paused: false });
  });

  it('só aceita o motivo como verdadeiro ou falso', () => {
    const parse = (change: object) => parseClientMessage(JSON.stringify({ type: 'set-paused', paused: true, ...change }));
    expect(parse({ veiled: false })).toEqual({ type: 'set-paused', paused: true, veiled: false });
    for (const bad of [{ veiled: 'whatsapp.exe' }, { veiled: null }, { title: 'Meu banco' }]) expect(parse(bad)).toBeNull();
  });
});

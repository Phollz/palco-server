import fs from 'node:fs';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { WebSocket } from 'ws';
import { createApp, ipKey } from '../src/app.js';
import { loadConfig } from '../src/config.js';
import { formatLog } from '../src/log.js';
import { CODE_PATTERN } from '../src/protocol.js';
import { Client, createRoom, requestJoin, start, type Running } from './helpers.js';

let running: Running | null = null;
const boot = async (...args: Parameters<typeof start>): Promise<Running> => (running = await start(...args));

afterEach(async () => {
  await running?.app.close();
  running = null;
});

const approved = async (url: string, maxViewers = 5) => {
  const { host, room } = await createRoom(url, null, maxViewers);
  const viewer = await requestJoin(url, room.code);
  const { resumeToken } = await viewer.next('join-pending');
  const { viewerId } = await host.next('join-request');
  host.send({ type: 'approve', viewerId });
  return { host, room, viewer, viewerId, resumeToken, approval: await viewer.next('join-approved') };
};

describe('salas', () => {
  it('gera código no formato XXXX-XXXX', async () => {
    const { ws } = await boot();
    const { room } = await createRoom(ws);
    expect(room.code).toMatch(CODE_PATTERN);
    expect(room.hasPassword).toBe(false);
  });

  it('só libera o viewer depois que o host aceita', async () => {
    const { ws } = await boot();
    const { host, room } = await createRoom(ws);
    const viewer = await requestJoin(ws, room.code, 'Bia');
    await viewer.next('join-pending');
    const request = await host.next('join-request');
    expect(request.nickname).toBe('Bia');

    // Na espera, o viewer não consegue falar com o host nem ouvir sinalização.
    viewer.send({ type: 'signal', to: null, data: { kind: 'restart' } });
    expect((await viewer.next('error')).code).toBe('not-allowed');
    host.send({ type: 'signal', to: request.viewerId, data: { kind: 'offer', sdp: 'v=0\r\n' } });
    await host.flush();
    await viewer.flush();
    expect(viewer.received).toEqual([]);
    expect(host.beyondChat()).toEqual([]);

    host.send({ type: 'approve', viewerId: request.viewerId });
    expect((await viewer.next('join-approved')).viewerId).toBe(request.viewerId);
  });

  it('avisa quem foi recusado e quem foi expulso', async () => {
    const { ws } = await boot();
    const { host, viewer, viewerId, room } = await approved(ws);
    host.send({ type: 'kick', viewerId });
    await viewer.next('kicked');

    const other = await requestJoin(ws, room.code, 'Caio');
    const request = await host.next('join-request');
    host.send({ type: 'reject', viewerId: request.viewerId });
    await other.next('join-rejected');
  });

  it('exige a senha e responde igual para código e senha errados', async () => {
    const { ws } = await boot();
    const { room } = await createRoom(ws, 'segredo');
    expect(room.hasPassword).toBe(true);
    const errors = [];
    for (const [code, password] of [[room.code, 'errada'], [room.code, null], ['AAAA-AAAA', 'segredo']] as const) {
      errors.push(await (await requestJoin(ws, code, 'Ana', password)).next('error'));
    }
    expect(errors.map((error) => error.code)).toEqual(Array(3).fill('invalid-credentials'));
    await (await requestJoin(ws, room.code, 'Ana', 'segredo')).next('join-pending');
  });

  it('respeita o limite de viewers', async () => {
    const { ws } = await boot();
    const { room } = await approved(ws, 1);
    expect((await (await requestJoin(ws, room.code)).next('error')).code).toBe('room-full');
  });

  it('não aprova além do limite quando há pedidos simultâneos', async () => {
    const { ws } = await boot();
    const { host, room } = await createRoom(ws, null, 1);
    await requestJoin(ws, room.code, 'Ana');
    const first = await host.next('join-request');
    await requestJoin(ws, room.code, 'Bia');
    const second = await host.next('join-request');
    host.send({ type: 'approve', viewerId: first.viewerId });
    host.send({ type: 'approve', viewerId: second.viewerId });
    expect((await host.next('error')).code).toBe('room-full');
  });

  it('destrói a sala quando o host cai e não volta no prazo', async () => {
    const { ws } = await boot({ resumeGraceMs: 50 });
    const { host, viewer, room } = await approved(ws);
    host.socket.terminate();
    expect((await viewer.next('room-closed')).reason).toBe('host-disconnected');
    expect((await (await requestJoin(ws, room.code)).next('error')).code).toBe('invalid-credentials');
  });

  it('destrói a sala quando o host encerra, inclusive para quem espera', async () => {
    const { ws } = await boot();
    const { host, viewer, room } = await approved(ws);
    const waiting = await requestJoin(ws, room.code, 'Davi');
    await host.next('join-request');
    host.send({ type: 'leave' });
    expect((await viewer.next('room-closed')).reason).toBe('host-ended');
    expect((await waiting.next('room-closed')).reason).toBe('host-ended');
  });

  it('avisa o host quando um viewer sai', async () => {
    const { ws } = await boot();
    const { host, viewer, viewerId } = await approved(ws);
    viewer.socket.close();
    expect((await host.next('viewer-left')).viewerId).toBe(viewerId);
  });

  it('repassa a pausa, também para quem entra depois', async () => {
    const { ws } = await boot();
    const { host, viewer, room } = await approved(ws);
    host.send({ type: 'set-paused', paused: true });
    expect((await viewer.next('paused')).paused).toBe(true);
    const late = await requestJoin(ws, room.code, 'Eva');
    host.send({ type: 'approve', viewerId: (await host.next('join-request')).viewerId });
    expect((await late.next('join-approved')).paused).toBe(true);
  });

  it('trancada, não recebe pedidos novos nem afeta quem já está dentro ou esperando', async () => {
    const { ws } = await boot();
    const { host, room, viewer } = await approved(ws);
    const waiting = await requestJoin(ws, room.code, 'Beto');
    const { viewerId } = await host.next('join-request');
    host.send({ type: 'set-locked', locked: true });
    await host.flush();

    const late = await requestJoin(ws, room.code, 'Eva');
    expect((await late.next('error')).code).toBe('room-locked');
    host.send({ type: 'approve', viewerId });
    await waiting.next('join-approved');
    await viewer.flush();
    expect(viewer.closeCode).toBeNull();

    host.send({ type: 'set-locked', locked: false });
    await host.flush();
    late.send({ type: 'join-room', code: room.code, password: null, nickname: 'Eva' });
    await late.next('join-pending');
  });

  it('só conta que está trancada a quem acertou a senha', async () => {
    const { ws } = await boot();
    const { host, room } = await createRoom(ws, 'segredo');
    host.send({ type: 'set-locked', locked: true });
    await host.flush();
    expect((await (await requestJoin(ws, room.code, 'Ana', 'errada')).next('error')).code).toBe('invalid-credentials');
    expect((await (await requestJoin(ws, room.code, 'Ana', 'segredo')).next('error')).code).toBe('room-locked');
  });

  it('não deixa um viewer trancar a sala', async () => {
    const { ws } = await boot();
    const { viewer, room } = await approved(ws);
    viewer.send({ type: 'set-locked', locked: true });
    expect((await viewer.next('error')).code).toBe('not-allowed');
    await (await requestJoin(ws, room.code, 'Beto')).next('join-pending');
  });
});

describe('retomada', () => {
  const comeBack = async (url: string, token: string): Promise<Client> => {
    const client = await Client.open(url);
    client.send({ type: 'resume', token });
    return client;
  };

  it('devolve a sala ao host que caiu, com quem está dentro e quem pediu enquanto isso', async () => {
    const { ws } = await boot();
    const { host, viewer, viewerId, room } = await approved(ws);
    host.socket.terminate();
    const late = await requestJoin(ws, room.code, 'Davi');
    await late.next('join-pending');
    const back = await comeBack(ws, room.resumeToken);
    const { members } = await back.next('host-resumed');
    expect(members.map(({ nickname, approved: inside }) => [nickname, inside])).toEqual([['Ana', true], ['Davi', false]]);
    expect(members[0]?.viewerId).toBe(viewerId);
    back.send({ type: 'signal', to: viewerId, data: { kind: 'offer', sdp: 'v=0' } });
    expect((await viewer.next('signal')).from).toMatch(/^[a-f0-9]{16}$/);
    expect(viewer.beyondChat()).toEqual([]);
  });

  it('devolve o lugar ao viewer que caiu e conta ao host, que pode ter perdido uma oferta', async () => {
    const { ws, http } = await boot();
    const { host, viewerId, viewer, resumeToken, approval } = await approved(ws);
    viewer.socket.terminate();
    host.send({ type: 'set-paused', paused: true });
    await host.flush();
    const back = await comeBack(ws, resumeToken);
    const resumed = await back.next('viewer-resumed');
    expect(resumed).toMatchObject({ viewerId, paused: true });
    expect((await host.next('viewer-back')).viewerId).toBe(viewerId);
    // O pedido feito antes da queda ainda pode estar a caminho: o código dele continua valendo.
    for (const token of [resumed.iceToken, approval.iceToken]) {
      expect((await fetch(`${http}/ice`, { headers: { Authorization: `Bearer ${token}` } })).status).toBe(200);
    }
  });

  it('guarda o lugar de quem ainda esperava, e entrega a aprovação dada na ausência', async () => {
    const { ws } = await boot();
    const { host, room } = await createRoom(ws);
    const waiting = await requestJoin(ws, room.code);
    const { resumeToken } = await waiting.next('join-pending');
    const { viewerId } = await host.next('join-request');
    waiting.socket.terminate();
    expect((await (await comeBack(ws, resumeToken)).next('viewer-resumed')).iceToken).toBeNull();
    host.send({ type: 'approve', viewerId });
    await host.flush();
    expect((await (await comeBack(ws, resumeToken)).next('viewer-resumed')).iceToken).not.toBeNull();
  });

  it('a conexão nova substitui a antiga que ainda parecia aberta, sem fechar a sala', async () => {
    const { ws } = await boot();
    const { host, viewer, room } = await approved(ws);
    const back = await comeBack(ws, room.resumeToken);
    await back.next('host-resumed');
    await host.closed();
    back.send({ type: 'set-paused', paused: true });
    expect((await viewer.next('paused')).paused).toBe(true);
  });

  it('tira da sala o viewer que não volta no prazo, e o código dele deixa de valer', async () => {
    const { ws } = await boot({ resumeGraceMs: 40 });
    const { host, viewer, viewerId, resumeToken } = await approved(ws);
    viewer.socket.terminate();
    expect((await host.next('viewer-left')).viewerId).toBe(viewerId);
    expect((await (await comeBack(ws, resumeToken)).next('error')).code).toBe('resume-failed');
  });

  it('não devolve o lugar a quem foi expulso ou inventou um código', async () => {
    const { ws } = await boot();
    const { host, viewer, viewerId, resumeToken } = await approved(ws);
    host.send({ type: 'kick', viewerId });
    await viewer.next('kicked');
    for (const token of [resumeToken, 'x'.repeat(43)]) {
      expect((await (await comeBack(ws, token)).next('error')).code).toBe('resume-failed');
    }
  });

  it('responde ao ping do app', async () => {
    const { ws } = await boot();
    const client = await Client.open(ws);
    client.send({ type: 'ping' });
    await client.next('pong');
  });

  it('libera a fila de um pedido que ninguém respondeu', async () => {
    const { ws } = await boot({ pendingTimeoutMs: 20, heartbeatMs: 30 });
    const { host, room } = await createRoom(ws);
    const viewer = await requestJoin(ws, room.code);
    expect((await viewer.next('join-rejected')).reason).toBe('timeout');
    await host.next('viewer-left');
  });

  it('ao reiniciar, só fecha as conexões: quem assiste não recebe um fim de sala', async () => {
    const { ws, app } = await boot();
    const { viewer } = await approved(ws);
    await app.close();
    expect(await viewer.closed()).toBe(1012);
    expect(viewer.beyondChat()).toEqual([]);
  });
});

describe('registros', () => {
  it('cabem em uma linha e não levam código, apelido, senha nem endereço', async () => {
    const lines: string[] = [];
    const write = (event: string, fields = {}) => void lines.push(formatLog('INFO', event, fields));
    const { ws } = await boot({ log: { info: write, warn: write, error: write } });
    const { host, room } = await createRoom(ws, 'segredo');
    await requestJoin(ws, room.code, 'Ana', 'segredo');
    await host.next('join-request');
    host.send({ type: 'leave' });
    await host.flush();
    expect(lines.map((line) => line.split(/\s+/)[2])).toEqual(['sala.criada', 'sala.fechada']);
    for (const secret of [room.code, 'segredo', 'Ana', '127.0']) expect(lines.join(' ')).not.toContain(secret);
    expect(formatLog('ERROR', 'x', { motivo: 'a\nb c' }, new Date(0))).toBe('1970-01-01T00:00:00.000Z ERROR x motivo="a b c"');
  });
});

describe('conexões mortas', () => {
  /** Uma conexão que continua aberta, mas parou de responder: o que sobra quando a internet de alguém cai. */
  const goSilent = (client: Client): void => {
    client.socket.pong = () => undefined;
  };

  it('derruba quem não responde ao ping e mantém quem responde', async () => {
    const { ws } = await boot({ heartbeatMs: 40, resumeGraceMs: 30 });
    const { host, viewer, viewerId } = await approved(ws);
    goSilent(viewer);
    expect((await host.next('viewer-left')).viewerId).toBe(viewerId);
    await viewer.closed();
    await new Promise((resolve) => setTimeout(resolve, 200));
    await host.flush();
    expect(host.closeCode).toBeNull();
  });

  it('fecha a sala quando quem morreu foi o host', async () => {
    const { ws } = await boot({ heartbeatMs: 40, resumeGraceMs: 30 });
    const { host, viewer } = await approved(ws);
    goSilent(host);
    expect((await viewer.next('room-closed')).reason).toBe('host-disconnected');
  });
});

describe('Viewer Web', () => {
  const build = (): string => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'palco-web-'));
    fs.mkdirSync(path.join(root, 'assets'));
    fs.writeFileSync(path.join(root, 'watch.html'), '<title>Palco</title>');
    fs.writeFileSync(path.join(root, 'assets', 'app-1.js'), 'ok');
    fs.mkdirSync(path.join(root, 'icons'));
    fs.writeFileSync(path.join(root, 'icons', 'icon-192.png'), 'png');
    fs.writeFileSync(path.join(root, 'manifest.webmanifest'), '{"start_url":"/watch"}');
    return root;
  };

  it.each(['/watch', '/watch/ABCD-EFGH', '/watch/abcdefgh'])('abre em %s sem vazar o código da sala', async (address) => {
    const webRoot = build();
    const { http } = await boot({ webRoot });
    const response = await fetch(http + address);
    expect(response.status).toBe(200);
    expect(response.headers.get('content-type')).toContain('text/html');
    expect(response.headers.get('referrer-policy')).toBe('no-referrer');
    expect(response.headers.get('cache-control')).toBe('no-store');
    expect(response.headers.get('content-security-policy')).toContain("script-src 'self' 'wasm-unsafe-eval';");
    expect(await response.text()).toContain('Palco');
    fs.rmSync(webRoot, { recursive: true });
  });

  it('guarda os arquivos no navegador e não sai da pasta deles', async () => {
    const webRoot = build();
    const { http } = await boot({ webRoot });
    expect((await fetch(`${http}/assets/app-1.js`)).headers.get('cache-control')).toContain('immutable');
    expect((await fetch(`${http}/assets/nada.js`)).status).toBe(404);
    expect((await fetch(`${http}/assets/..%2fwatch.html`)).status).toBeGreaterThanOrEqual(400);
    fs.rmSync(webRoot, { recursive: true });
  });

  it('pode ser instalada na tela inicial: entrega o manifesto e os ícones, e a página pode lê-los', async () => {
    const webRoot = build();
    const { http } = await boot({ webRoot });
    const manifest = await fetch(`${http}/manifest.webmanifest`);
    expect(manifest.headers.get('content-type')).toContain('application/manifest+json');
    expect(await manifest.json()).toEqual({ start_url: '/watch' });
    const icon = await fetch(`${http}/icons/icon-192.png`);
    expect(icon.headers.get('content-type')).toBe('image/png');
    // O padrão do servidor é não guardar nada; estes não mudam a cada visita.
    for (const { headers } of [manifest, icon]) expect(headers.get('cache-control')).toBe('public, max-age=86400');
    expect((await fetch(`${http}/icons/..%2fwatch.html`)).status).toBeGreaterThanOrEqual(400);
    expect((await fetch(`${http}/watch`)).headers.get('content-security-policy')).toContain("manifest-src 'self'");
    fs.rmSync(webRoot, { recursive: true });
  });

  it('explica o que falta quando não foi compilado', async () => {
    const { http } = await boot({ webRoot: path.join(os.tmpdir(), 'palco-nao-existe') });
    const response = await fetch(`${http}/watch/ABCD-EFGH`);
    expect(response.status).toBe(503);
    expect(await response.text()).toContain('build:server');
  });

  it('responde a um endereço malformado sem mostrar pastas do computador', async () => {
    const { http } = await boot();
    const response = await fetch(`${http}/watch/%E0%A4%A`);
    expect(response.status).toBe(400);
    expect(await response.json()).toEqual({ error: 'bad-request' });
  });
});

describe('sinalização', () => {
  it('repassa oferta, resposta e candidatos só entre host e viewer aprovado', async () => {
    const { ws } = await boot();
    const { host, viewer, viewerId } = await approved(ws);
    host.send({ type: 'signal', to: viewerId, data: { kind: 'offer', sdp: 'v=0\r\noferta' } });
    expect((await viewer.next('signal')).data).toEqual({ kind: 'offer', sdp: 'v=0\r\noferta' });
    viewer.send({ type: 'signal', to: null, data: { kind: 'answer', sdp: 'v=0\r\nresposta' } });
    expect(await host.next('signal')).toMatchObject({ from: viewerId, data: { kind: 'answer' } });
  });

  it('impede um viewer de falar com outro ou de agir como host', async () => {
    const { ws } = await boot();
    const { host, viewer, viewerId, room } = await approved(ws);
    const other = await requestJoin(ws, room.code, 'Bia');
    const request = await host.next('join-request');
    viewer.send({ type: 'signal', to: request.viewerId, data: { kind: 'restart' } });
    expect((await viewer.next('error')).code).toBe('not-allowed');
    viewer.send({ type: 'approve', viewerId: request.viewerId });
    expect((await viewer.next('error')).code).toBe('not-allowed');
    viewer.send({ type: 'signal', to: null, data: { kind: 'offer', sdp: 'v=0\r\n' } });
    expect((await viewer.next('error')).code).toBe('not-allowed');
    other.send({ type: 'kick', viewerId });
    expect((await other.next('error')).code).toBe('not-allowed');
  });
});

describe('proteções', () => {
  it.each([
    ['texto que não é JSON', 'oi'],
    ['tipo desconhecido', '{"type":"admin"}'],
    ['campo a mais', '{"type":"leave","extra":1}'],
    ['limite acima de 5', '{"type":"create-room","password":null,"maxViewers":6}'],
    ['código fora do formato', '{"type":"join-room","code":"abc","password":null,"nickname":"x"}'],
    ['apelido só de invisíveis', '{"type":"join-room","code":"ABCD-EFGH","password":null,"nickname":"\\u200b"}'],
  ])('fecha a conexão com %s', async (_label, payload) => {
    const { ws } = await boot();
    const client = await Client.open(ws);
    client.socket.send(payload);
    expect((await client.next('error')).code).toBe('bad-message');
    expect(await client.closed()).toBe(1008);
  });

  it('recusa mensagem grande demais e continua de pé', async () => {
    const { ws, http } = await boot();
    const client = await Client.open(ws);
    client.socket.send('x'.repeat(70 * 1024));
    expect(await client.closed()).toBe(1009);
    expect((await fetch(`${http}/health`)).status).toBe(200);
  });

  const tryPassword = async (ws: string, code: string, password: string) => {
    const client = await Client.open(ws);
    client.send({ type: 'join-room', code, password, nickname: 'Ana' });
    return client;
  };

  it('bloqueia força bruta de senhas, mesmo com a senha certa depois', async () => {
    const { ws } = await boot({ limits: { failures: 3 } });
    const { room } = await createRoom(ws, 'segredo');
    for (let i = 0; i < 3; i++) {
      expect((await (await tryPassword(ws, room.code, 'errada')).next('error')).code).toBe('invalid-credentials');
    }
    const blocked = await (await tryPassword(ws, room.code, 'segredo')).next('error');
    expect(blocked.code).toBe('rate-limited');
    expect(blocked.retryAfterSeconds).toBeGreaterThan(0);
  });

  it('errar o código não tranca a pessoa, e acertar a senha zera os erros', async () => {
    const { ws } = await boot({ limits: { failures: 2 } });
    const { room } = await createRoom(ws, 'segredo');
    for (let i = 0; i < 3; i++) await (await tryPassword(ws, 'AAAA-AAAA', 'segredo')).next('error');
    for (let i = 0; i < 2; i++) {
      await (await tryPassword(ws, room.code, 'errada')).next('error');
      await (await tryPassword(ws, room.code, 'segredo')).next('join-pending');
    }
  });

  it('acertar a senha da própria sala não zera os erros em outra', async () => {
    const { ws } = await boot({ limits: { failures: 2 } });
    const target = await createRoom(ws, 'segredo');
    const own = await createRoom(ws, 'minha');
    for (let i = 0; i < 2; i++) {
      await (await tryPassword(ws, target.room.code, 'errada')).next('error');
      await (await tryPassword(ws, own.room.code, 'minha')).next('join-pending');
    }
    expect((await (await tryPassword(ws, target.room.code, 'segredo')).next('error')).code).toBe('rate-limited');
  });

  it('uma pessoa só não enche a fila de pedidos do host', async () => {
    const { ws } = await boot();
    const { room } = await createRoom(ws);
    for (let i = 0; i < 3; i++) await (await requestJoin(ws, room.code)).next('join-pending');
    expect((await (await requestJoin(ws, room.code)).next('error')).code).toBe('rate-limited');
  });

  it('quem foi recusado três vezes para de incomodar o host', async () => {
    const { ws } = await boot();
    const { host, room } = await createRoom(ws);
    for (let i = 0; i < 3; i++) {
      const viewer = await requestJoin(ws, room.code);
      host.send({ type: 'reject', viewerId: (await host.next('join-request')).viewerId });
      await viewer.next('join-rejected');
    }
    expect((await (await requestJoin(ws, room.code)).next('error')).code).toBe('rate-limited');
  });

  it('limita a criação de salas por IP', async () => {
    const { ws } = await boot({ limits: { creates: 2 } });
    await createRoom(ws);
    await createRoom(ws);
    const third = await Client.open(ws);
    third.send({ type: 'create-room', password: null, maxViewers: 1 });
    expect((await third.next('error')).code).toBe('rate-limited');
  });

  it('derruba quem inunda o servidor de mensagens', async () => {
    const { ws } = await boot({ limits: { messagesPerSecond: 5 } });
    const client = await Client.open(ws);
    for (let i = 0; i < 40; i++) client.send({ type: 'leave' });
    expect(await client.closed()).toBe(1008);
  });

  it('corta quem ignora o fechamento, com um registro só', async () => {
    const lines: string[] = [];
    const write = (event: string) => void lines.push(event);
    const { http } = await boot({ limits: { messagesPerSecond: 5 }, log: { info: write, warn: write, error: write } });
    const socket = net.connect(Number(new URL(http).port), '127.0.0.1');
    socket.on('error', () => undefined);
    const closed = new Promise((resolve) => socket.once('close', resolve));
    socket.write('GET /ws HTTP/1.1\r\nHost: x\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Version: 13\r\nSec-WebSocket-Key: AAAAAAAAAAAAAAAAAAAAAA==\r\n\r\n');
    await new Promise((resolve) => socket.once('data', resolve));
    // Um quadro de texto com "x", mascarado com zeros: o servidor pede para fechar, e este cliente finge que não ouviu.
    const frame = Buffer.from([0x81, 0x81, 0, 0, 0, 0, 0x78]);
    const flood = setInterval(() => socket.write(Buffer.concat(Array.from({ length: 50 }, () => frame))), 20);
    const started = Date.now();
    await closed;
    clearInterval(flood);
    expect(Date.now() - started).toBeLessThan(2_500);
    expect(lines.filter((event) => event === 'conexao.expulsa')).toHaveLength(1);
  });

  it('ignora X-Forwarded-For forjado quando não há proxy', async () => {
    const { ws } = await boot({ limits: { creates: 1 } });
    await createRoom(ws);
    const client = await Client.open(ws, { 'X-Forwarded-For': '9.9.9.9' });
    client.send({ type: 'create-room', password: null, maxViewers: 1 });
    expect((await client.next('error')).code).toBe('rate-limited');
  });

  it('atrás de um proxy, usa o cabeçalho configurado e ignora X-Forwarded-For', async () => {
    const { ws } = await boot({ limits: { creates: 1 } }, { CLIENT_IP_HEADER: 'CF-Connecting-IP' });
    const create = async (ip: string) => {
      const client = await Client.open(ws, { 'CF-Connecting-IP': ip, 'X-Forwarded-For': `${Math.random()}` });
      client.send({ type: 'create-room', password: null, maxViewers: 1 });
      return client;
    };
    await (await create('7.7.7.7')).next('room-created');
    expect((await (await create('7.7.7.7')).next('error')).code).toBe('rate-limited');
    await (await create('8.8.8.8')).next('room-created');
  });

  it('desconecta o viewer que entope o host, sem derrubar a sala', async () => {
    const { ws } = await boot({ limits: { messagesPerSecond: 1_000 } });
    const { host, viewer } = await approved(ws);
    host.socket.pause();
    const sdp = `v=0${'x'.repeat(47_000)}`;
    for (let i = 0; i < 400 && viewer.socket.readyState === viewer.socket.OPEN; i++) {
      viewer.send({ type: 'signal', to: null, data: { kind: 'answer', sdp } });
      if (i % 20 === 0) await new Promise((resolve) => setTimeout(resolve, 5));
    }
    expect(await viewer.closed()).toBe(1008);
    host.socket.resume();
    await host.next('viewer-left');
    expect(host.closeCode).toBeNull();
  });

  it('trata uma rede IPv6 doméstica inteira como uma pessoa só', () => {
    expect(ipKey('2804:14c:1:2:aaaa::1')).toBe(ipKey('2804:14c:1:2:ffff:1:2:3'));
    expect(ipKey('2804:14c:1:2::1')).not.toBe(ipKey('2804:14c:1:3::1'));
    expect(ipKey('::ffff:192.168.0.7')).toBe('192.168.0.7');
  });

  it('não cai quando a conexão recusada por excesso ainda manda lixo', async () => {
    const { ws, http } = await boot();
    await Promise.all(Array.from({ length: 20 }, () => Client.open(ws)));
    // Um cliente mal-intencionado não espera o aviso de fechamento: manda assim que conecta.
    const extra = new WebSocket(ws);
    extra.on('error', () => undefined);
    extra.on('open', () => extra.send('x'.repeat(70 * 1024)));
    await new Promise((resolve) => extra.on('close', resolve));
    expect((await fetch(`${http}/health`)).status).toBe(200);
  });

  it('entrega o erro de porta ocupada a quem abriu o servidor', async () => {
    const { http } = await boot();
    const second = createApp(loadConfig({}));
    const code = await new Promise((resolve) => {
      second.server.on('error', (error: NodeJS.ErrnoException) => resolve(error.code));
      second.server.listen(Number(new URL(http).port), '127.0.0.1');
    });
    expect(code).toBe('EADDRINUSE');
  });

  it('deixa o app reconhecer um servidor do Palco', async () => {
    const { http } = await boot();
    const response = await fetch(`${http}/health`);
    expect(response.headers.get('access-control-allow-origin')).toBe('*');
    expect(await response.json()).toEqual({ status: 'ok', app: 'palco' });
  });
});

describe('credenciais ICE', () => {
  const ice = (http: string, token?: string) =>
    fetch(`${http}/ice`, token ? { headers: { Authorization: `Bearer ${token}` } } : {});

  it('só entrega a quem está na sala, e corta quem sai', async () => {
    const { ws, http } = await boot();
    expect((await ice(http)).status).toBe(401);
    expect((await ice(http, 'a'.repeat(43))).status).toBe(401);
    const { host, viewer, viewerId, approval } = await approved(ws);
    const response = await ice(http, approval.iceToken);
    expect(await response.json()).toEqual({
      iceServers: [{ urls: ['stun:stun.l.google.com:19302'] }],
      hasTurn: false,
    });
    host.send({ type: 'kick', viewerId });
    await viewer.next('kicked');
    expect((await ice(http, approval.iceToken)).status).toBe(401);
  });

  it('recusa ao ligar um endereço TURN que o navegador não aceitaria', () => {
    const load = (url: string) => () => loadConfig({ TURN_URLS: url, TURN_USERNAME: 'u', TURN_CREDENTIAL: 'c' });
    for (const url of ['turn:t.example:80', 'turns:t.example:443?transport=tcp', 'turn:[::1]:3478', 'turn:10.0.0.1']) expect(load(url), url).not.toThrow();
    for (const url of ['turn:t.example:abc', 'turn:t.example:99999', 'turn:', 'turn://t.example', 'turn:t.example?transport=sctp']) expect(load(url), url).toThrow('inválido');
  });

  it('inclui o TURN fixo do .env', async () => {
    const { ws, http } = await boot({}, { TURN_URLS: 'turn:t.example:80', TURN_USERNAME: 'u', TURN_CREDENTIAL: 'c' });
    const { room } = await createRoom(ws);
    expect(await (await ice(http, room.iceToken)).json()).toMatchObject({
      hasTurn: true,
      iceServers: [{}, { urls: ['turn:t.example:80'], username: 'u', credential: 'c' }],
    });
  });

  const cloudflareEnv = { CLOUDFLARE_TURN_KEY_ID: 'k', CLOUDFLARE_TURN_API_TOKEN: 't' };

  it('gera credencial na Cloudflare sem a porta 53', async () => {
    const reply = {
      iceServers: [
        { urls: ['stun:stun.cloudflare.com:3478'] },
        { urls: ['turn:turn.cloudflare.com:3478?transport=udp', 'turn:turn.cloudflare.com:53?transport=udp'], username: 'u', credential: 'c' },
      ],
    };
    let asked = 0;
    const { ws, http } = await boot({ fetcher: async () => ((asked += 1), Response.json(reply)) }, cloudflareEnv);
    const { room } = await createRoom(ws);
    const body = (await (await ice(http, room.iceToken)).json()) as { hasTurn: boolean; iceServers: unknown[] };
    expect(body.hasTurn).toBe(true);
    expect(body.iceServers[1]).toEqual({ urls: ['turn:turn.cloudflare.com:3478?transport=udp'], username: 'u', credential: 'c' });
    // Pedir de novo não gasta outra credencial da cota.
    expect(await (await ice(http, room.iceToken)).json()).toEqual(body);
    expect(asked).toBe(1);
  });

  it('segue com STUN se a Cloudflare falhar', async () => {
    let asked = 0;
    const { ws, http } = await boot({ fetcher: async () => ((asked += 1), new Response('', { status: 500 })) }, cloudflareEnv);
    const { room } = await createRoom(ws);
    expect(await (await ice(http, room.iceToken)).json()).toMatchObject({ hasTurn: false });
    await ice(http, room.iceToken);
    expect(asked, 'uma falha não pode ficar guardada').toBe(2);
  });
});

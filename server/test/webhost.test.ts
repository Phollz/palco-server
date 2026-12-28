import { describe, expect, it } from 'vitest';
import { allowances, scaleFor } from '../webhost/core/bandwidth.js';
import { PRESETS, videoConstraints } from '../webhost/core/presets.js';
import { emptyRoom, reduce, type RoomState } from '../webhost/core/room.js';
import { verificationEmojis, fingerprint } from '../webhost/core/sas.js';
import { offerSdp } from '../webhost/core/sdp.js';
import { canShare } from '../webhost/core/support.js';

describe('suporte a getDisplayMedia', () => {
  it('só com a função de verdade presente', () => {
    expect(canShare({ mediaDevices: { getDisplayMedia: () => undefined } })).toBe(true);
    expect(canShare({ mediaDevices: {} })).toBe(false);
    expect(canShare({})).toBe(false);
  });
});

describe('presets e banda', () => {
  it('os quatro presets da web', () => {
    expect(Object.keys(PRESETS)).toEqual(['720p30', '720p60', '1080p30', '1080p60']);
    expect(videoConstraints('720p60')).toEqual({ width: { max: 1280 }, height: { max: 720 }, frameRate: { ideal: 60, max: 60 } });
  });
  it('quem pede econômico recebe menos, e o teto divide o que sobra', () => {
    const views = [{ id: 'a', view: 'original' as const }, { id: 'b', view: 'light' as const }];
    expect(allowances(views, 8, 0).get('a')).toBe(8_000_000);
    expect(allowances(views, 8, 0).get('b')).toBe(1_500_000);
    const capped = allowances(views, 8, 6);
    expect(capped.get('b')).toBe(1_500_000);
    expect(capped.get('a')).toBe(4_500_000);
    expect(scaleFor('economy', 1080)).toBe(1.5);
    expect(scaleFor('original', 1080)).toBe(1);
    expect(scaleFor('light', undefined)).toBe(1);
  });
});

describe('SDP', () => {
  it('pede Opus estéreo a 128 kbps sem perder o que já havia', () => {
    const sdp = offerSdp('v=0\r\nm=audio 9 RTP/SAVPF 111\r\na=rtpmap:111 opus/48000/2\r\na=fmtp:111 minptime=10;useinbandfec=0\r\n');
    expect(sdp).toContain('a=fmtp:111 minptime=10;stereo=1;sprop-stereo=1;maxaveragebitrate=128000;usedtx=0;useinbandfec=1');
  });
});

describe('emojis de verificação', () => {
  const sdp = (fp: string) => `v=0\r\na=fingerprint:sha-256 ${fp}\r\na=fingerprint:SHA-256 ${fp.toLowerCase()}\r\n`;
  it('os dois lados chegam aos mesmos quatro, em qualquer ordem', async () => {
    const [a, b] = [fingerprint(sdp('AA:BB'))!, fingerprint(sdp('CC:DD'))!];
    const emojis = await verificationEmojis(a, b);
    expect(emojis).toHaveLength(4);
    expect(new Set(emojis.map((e) => e.emoji)).size).toBe(4);
    expect(await verificationEmojis(b, a)).toEqual(emojis);
  });
  it('SDP sem impressão, ou com duas diferentes, não vale', () => {
    expect(fingerprint('v=0')).toBeNull();
    expect(fingerprint('a=fingerprint:sha-256 AA\r\na=fingerprint:sha-256 BB\r\n')).toBeNull();
  });
});

describe('estados do modo Host', () => {
  const id = 'a'.repeat(16);
  const run = (...actions: Parameters<typeof reduce>[1][]): RoomState => actions.reduce(reduce, emptyRoom(2));

  it('pedido → aprovado → saiu', () => {
    let state = run({ type: 'request', id, nickname: 'Ana' });
    expect(state.requests).toHaveLength(1);
    state = reduce(state, { type: 'admit', id });
    expect(state.viewers).toEqual([{ id, nickname: 'Ana', view: 'original', link: 'connecting' }]);
    expect(reduce(state, { type: 'gone', id }).viewers).toEqual([]);
  });
  it('não passa do limite de espectadores', () => {
    const ids = ['1', '2', '3'].map((n) => n.repeat(16));
    let state = run(...ids.map((each) => ({ type: 'request' as const, id: each, nickname: each })));
    for (const each of ids) state = reduce(state, { type: 'admit', id: each });
    expect(state.viewers).toHaveLength(2);
    expect(state.requests).toHaveLength(1);
  });
  it('a volta do servidor tira quem saiu e não duplica pedidos', () => {
    const other = 'b'.repeat(16);
    let state = run({ type: 'request', id, nickname: 'Ana' }, { type: 'admit', id }, { type: 'request', id: other, nickname: 'Bia' });
    state = reduce(state, { type: 'sync', present: [{ viewerId: other, nickname: 'Bia', approved: false, view: 'original' }] });
    expect(state.viewers).toEqual([]);
    expect(state.requests).toEqual([{ id: other, nickname: 'Bia' }]);
  });
});

import type { ViewQuality } from '../../src/protocol.js';

const REDUCED = { economy: { height: 720, bps: 3_000_000, fps: 60 }, light: { height: 480, bps: 1_500_000, fps: 60 } };
const MINIMUM_BPS = 1_000_000;

export const scaleFor = (view: ViewQuality, sourceHeight: number | undefined): number =>
  view === 'original' || !sourceHeight ? 1 : Math.max(1, sourceHeight / REDUCED[view].height);

export const fpsFor = (view: ViewQuality, fps: number): number => (view === 'original' ? fps : Math.min(fps, REDUCED[view].fps));

/** Quanto cada pessoa recebe. `capMbps` 0: sem teto total. Quem pede menos é atendido primeiro; o resto se divide. */
export const allowances = (viewers: { id: string; view: ViewQuality }[], mbps: number, capMbps: number): Map<string, number> => {
  const full = mbps * 1_000_000;
  const wanted = viewers.map(({ id, view }) => ({ id, bps: view === 'original' ? full : Math.min(full, REDUCED[view].bps) }));
  wanted.sort((a, b) => a.bps - b.bps);
  let left = capMbps * 1_000_000;
  return new Map(
    wanted.map(({ id, bps }, index) => {
      if (capMbps === 0) return [id, bps];
      const share = Math.min(bps, Math.max(MINIMUM_BPS, Math.floor(left / (wanted.length - index))));
      left -= share;
      return [id, share];
    }),
  );
};

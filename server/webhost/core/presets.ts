/** Os mesmos valores do app de Windows. `mbps`: teto de vídeo por pessoa. */
export const PRESETS = {
  '720p30': { width: 1280, height: 720, fps: 30, mbps: 3 },
  '720p60': { width: 1280, height: 720, fps: 60, mbps: 5 },
  '1080p30': { width: 1920, height: 1080, fps: 30, mbps: 5 },
  '1080p60': { width: 1920, height: 1080, fps: 60, mbps: 8 },
} as const;
export type PresetId = keyof typeof PRESETS;

export const videoConstraints = (id: PresetId) => {
  const { width, height, fps } = PRESETS[id];
  return { width: { max: width }, height: { max: height }, frameRate: { ideal: fps, max: fps } };
};

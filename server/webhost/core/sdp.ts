const withFmtp = (sdp: string, codec: string, values: Record<string, number>): string => {
  const lines = sdp.split('\r\n');
  const payloads = lines.flatMap((line) => {
    const match = /^a=rtpmap:(\d+) ([^/]+)\//.exec(line);
    return match && match[2]?.toLowerCase() === codec.toLowerCase() ? [match[1]] : [];
  });
  for (const payload of payloads) {
    const prefix = `a=fmtp:${payload} `;
    const at = lines.findIndex((line) => line.startsWith(prefix));
    const kept = at >= 0 ? lines[at]!.slice(prefix.length).split(';').filter((part) => part && !((part.split('=')[0] ?? '').trim() in values)) : [];
    const next = prefix + [...kept, ...Object.entries(values).map(([key, value]) => `${key}=${value}`)].join(';');
    if (at >= 0) lines[at] = next;
    else lines.splice(lines.findIndex((line) => line.startsWith(`a=rtpmap:${payload} `)) + 1, 0, next);
  }
  return lines.join('\r\n');
};

/** O som da tela vai em Opus estéreo, 128 kbps, sem cortar silêncios: é música e jogo, não voz. */
export const offerSdp = (sdp: string): string => withFmtp(sdp, 'opus', { stereo: 1, 'sprop-stereo': 1, maxaveragebitrate: 128_000, usedtx: 0, useinbandfec: 1 });

/** Começa a codificação já perto do alvo, em vez de subir devagar. */
export const answerSdp = (sdp: string, startKbps: number): string =>
  ['H264', 'VP8', 'VP9', 'AV1'].reduce((text, codec) => withFmtp(text, codec, { 'x-google-start-bitrate': Math.round(startKbps) }), offerSdp(sdp));

import type { SignalData, ViewQuality } from '../src/protocol.js';
import { fpsFor, scaleFor } from './core/bandwidth.js';
import type { LinkState } from './core/room.js';
import { fingerprint, verificationEmojis, type Emoji } from './core/sas.js';
import { answerSdp, offerSdp } from './core/sdp.js';

export type Video = { bps: number; view: ViewQuality; fps: number; motion: boolean };

type PeerOptions = {
  rtc: RTCConfiguration;
  video: MediaStreamTrack;
  audio: MediaStreamTrack | null;
  params: Video;
  paused: boolean;
  send: (data: SignalData) => void;
  onLink: (link: LinkState) => void;
  onEmojis: (emojis: Emoji[]) => void;
};

const MAX_RESTARTS = 5;
const RESTART_WAIT_MS = 8_000;

/** A conexão com uma pessoa que assiste. Quem transmite sempre oferece. */
export class Peer {
  private readonly connection: RTCPeerConnection;
  private readonly video: RTCRtpTransceiver;
  private readonly audio: RTCRtpTransceiver;
  private readonly control: RTCDataChannel;
  private params: Video;
  private paused: boolean;
  private queue = Promise.resolve();
  private candidates: RTCIceCandidateInit[] = [];
  private offerWanted = false;
  private restarts = 0;
  private timer: ReturnType<typeof setTimeout> | undefined;
  private closed = false;

  constructor(private readonly options: PeerOptions) {
    this.params = options.params;
    this.paused = options.paused;
    this.connection = new RTCPeerConnection({ ...options.rtc, bundlePolicy: 'max-bundle' });
    const stream = new MediaStream([options.video]);
    this.video = this.connection.addTransceiver(options.video, { direction: 'sendonly', streams: [stream] });
    this.audio = this.connection.addTransceiver(options.audio ?? 'audio', { direction: 'sendonly', streams: [stream] });
    const codecs = RTCRtpSender.getCapabilities('video')?.codecs ?? [];
    try {
      // H.264 primeiro: a placa de vídeo codifica em quase todo aparelho.
      this.video.setCodecPreferences([...codecs].sort((a, b) => Number(b.mimeType === 'video/H264') - Number(a.mimeType === 'video/H264')));
    } catch (error) {
      console.warn('[host] preferência de codec recusada:', error);
    }
    this.control = this.connection.createDataChannel('estado', { negotiated: true, id: 0 });
    this.control.addEventListener('open', () => this.tellPaused());
    this.connection.addEventListener('icecandidate', ({ candidate }) => {
      if (!candidate) return;
      const { candidate: text, sdpMid, sdpMLineIndex, usernameFragment } = candidate;
      options.send({ kind: 'ice', candidate: { candidate: text, sdpMid, sdpMLineIndex, usernameFragment } });
    });
    this.connection.addEventListener('iceconnectionstatechange', () => this.watch());
    this.enqueue(() => this.offer());
  }

  handle(data: SignalData): void {
    if (data.kind === 'answer') this.enqueue(() => this.accept(data.sdp));
    if (data.kind === 'ice') {
      this.enqueue(async () => {
        if (this.connection.remoteDescription) await this.connection.addIceCandidate(data.candidate);
        else this.candidates.push(data.candidate);
      });
    }
    if (data.kind === 'restart') this.restart();
  }

  setPaused(paused: boolean): void {
    this.paused = paused;
    this.tellPaused();
  }

  setServers(rtc: RTCConfiguration): void {
    if (!this.closed) this.connection.setConfiguration({ ...rtc, bundlePolicy: 'max-bundle' });
  }

  setParams(params: Video): void {
    this.params = params;
    this.enqueue(() => this.apply());
  }

  replace(video: MediaStreamTrack, audio: MediaStreamTrack | null): void {
    this.enqueue(async () => {
      await this.video.sender.replaceTrack(video);
      await this.audio.sender.replaceTrack(audio);
      await this.apply();
    });
  }

  async bytesSent(): Promise<number> {
    let total = 0;
    (await this.connection.getStats()).forEach((report: { type: string; bytesSent?: number }) => {
      if (report.type === 'outbound-rtp') total += report.bytesSent ?? 0;
    });
    return total;
  }

  close(): void {
    this.closed = true;
    clearTimeout(this.timer);
    this.connection.close();
  }

  private tellPaused(): void {
    if (this.control.readyState === 'open') this.control.send(this.paused ? 'pausado' : 'ao-vivo');
  }

  private enqueue(task: () => Promise<void>): void {
    this.queue = this.queue.then(async () => {
      if (this.closed) return;
      try {
        await task();
      } catch (error) {
        if (!this.closed) console.error('[host] negociação:', error);
      }
    });
  }

  private async offer(): Promise<void> {
    if (this.connection.signalingState !== 'stable') {
      this.offerWanted = true;
      return;
    }
    this.offerWanted = false;
    await this.connection.setLocalDescription();
    const sdp = this.connection.localDescription?.sdp;
    if (sdp) this.options.send({ kind: 'offer', sdp: offerSdp(sdp) });
  }

  private async accept(sdp: string): Promise<void> {
    if (this.connection.signalingState !== 'have-local-offer') return;
    await this.connection.setRemoteDescription({ type: 'answer', sdp: answerSdp(sdp, this.params.bps * 0.0006) });
    for (const candidate of this.candidates.splice(0)) await this.connection.addIceCandidate(candidate);
    await this.apply();
    const local = fingerprint(this.connection.localDescription?.sdp ?? '');
    const remote = fingerprint(sdp);
    if (local && remote) this.options.onEmojis(await verificationEmojis(local, remote));
    if (this.offerWanted) await this.offer();
  }

  private async apply(): Promise<void> {
    const parameters = this.video.sender.getParameters();
    const [encoding] = parameters.encodings;
    if (!encoding) return;
    encoding.maxBitrate = this.params.bps;
    encoding.maxFramerate = fpsFor(this.params.view, this.params.fps);
    encoding.scaleResolutionDownBy = scaleFor(this.params.view, this.video.sender.track?.getSettings().height);
    encoding.networkPriority = 'high';
    (parameters as { degradationPreference?: string }).degradationPreference = this.params.motion ? 'maintain-framerate' : 'maintain-resolution';
    await this.video.sender.setParameters(parameters);
  }

  private watch(): void {
    const state = this.connection.iceConnectionState;
    if (state === 'connected' || state === 'completed') {
      clearTimeout(this.timer);
      this.restarts = 0;
      this.options.onLink('connected');
    } else if (state === 'disconnected') {
      this.options.onLink('reconnecting');
      this.schedule(2_500);
    } else if (state === 'failed') {
      this.schedule(0);
    }
  }

  private schedule(wait: number): void {
    clearTimeout(this.timer);
    this.timer = setTimeout(() => this.restart(), wait);
  }

  private restart(): void {
    const state = this.connection.iceConnectionState;
    if (this.closed || state === 'connected' || state === 'completed') return;
    if (this.restarts >= MAX_RESTARTS) {
      this.options.onLink('failed');
      return;
    }
    this.restarts += 1;
    this.options.onLink('reconnecting');
    this.connection.restartIce();
    this.enqueue(() => this.offer());
    this.schedule(RESTART_WAIT_MS);
  }
}

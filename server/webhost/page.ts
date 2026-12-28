import { PRESETS, videoConstraints, type PresetId } from './core/presets.js';
import './status.js';
import { canShare } from './core/support.js';
import { Host, type HostState } from './host.js';
import qrcode from './vendor-qrcode.js';

const byId = <T extends HTMLElement = HTMLElement>(id: string): T => document.getElementById(id) as T;
const input = (id: string) => byId<HTMLInputElement>(id);
const select = (id: string) => byId<HTMLSelectElement>(id);
/** Texto de outra pessoa entra sempre por textContent, nunca como HTML. */
const node = <K extends keyof HTMLElementTagNameMap>(tag: K, text = '', className = ''): HTMLElementTagNameMap[K] => {
  const element = document.createElement(tag);
  element.textContent = text;
  element.className = className;
  return element;
};
const button = (label: string, action: () => void, className = 'btn'): HTMLButtonElement => {
  const element = node('button', label, className);
  element.type = 'button';
  element.addEventListener('click', action);
  return element;
};

/** No app Android, a captura é nativa (ver mobile/src/adapter/capture.ts). */
const android = 'PalcoNative' in window;
let host: Host | null = null;
let meter: { context: AudioContext; timer: number } | null = null;

const capture = async (): Promise<MediaStream> => {
  const preset = select('preset').value as PresetId;
  const audio = input('audio').checked;
  const stream = await navigator.mediaDevices.getDisplayMedia({ video: videoConstraints(preset), audio });
  const video = stream.getVideoTracks()[0]!;
  video.contentHint = select('mode').value === 'motion' ? 'motion' : 'detail';
  return stream;
};

const watchLevel = (stream: MediaStream): void => {
  if (meter) {
    clearInterval(meter.timer);
    void meter.context.close();
    meter = null;
  }
  const bar = byId<HTMLMeterElement>('level');
  bar.value = 0;
  if (stream.getAudioTracks().length === 0) return;
  const context = new AudioContext();
  const analyser = context.createAnalyser();
  context.createMediaStreamSource(new MediaStream(stream.getAudioTracks())).connect(analyser);
  const samples = new Float32Array(analyser.fftSize);
  const timer = window.setInterval(() => {
    analyser.getFloatTimeDomainData(samples);
    bar.value = Math.min(1, Math.sqrt(samples.reduce((sum, s) => sum + s * s, 0) / samples.length) * 4);
  }, 100);
  meter = { context, timer };
};

const show = (stream: MediaStream): void => {
  byId<HTMLVideoElement>('preview').srcObject = new MediaStream(stream.getVideoTracks());
  byId('audio-note').textContent = stream.getAudioTracks().length > 0 ? 'Enviando o som capturado.' : 'Sem áudio.';
  watchLevel(stream);
};

const invite = (code: string): string => `${location.origin}/watch/${code}`;
const VIEWS = { original: 'Original', economy: '720p', light: '480p' };
const LINKS = { connecting: 'conectando…', connected: 'conectado', reconnecting: 'reconectando…', failed: 'sem conexão' };

/** Só refaz o que mudou: refazer tudo a cada segundo tiraria o foco de quem usa o teclado. */
const last = new Map<string, string>();
const changed = (key: string, value: unknown): boolean => {
  const next = JSON.stringify(value);
  if (last.get(key) === next) return false;
  last.set(key, next);
  return true;
};

const render = (state: HostState): void => {
  byId('setup').hidden = state.phase !== 'ended';
  byId('live').hidden = state.phase === 'ended';
  byId('notice').textContent = !state.online ? 'Sem contato com o servidor. Tentando de novo…' : state.notice;
  if (state.phase === 'ended') {
    byId<HTMLButtonElement>('start').disabled = false;
    watchLevel(new MediaStream());
    last.clear();
    return;
  }
  byId('code').textContent = state.code || 'Criando a sala…';
  byId('pause').textContent = state.paused ? 'Retomar' : 'Pausar';
  byId('lock').textContent = state.locked ? 'Destrancar sala' : 'Trancar sala';
  input('auto').checked = state.autoApprove;
  byId('upload').textContent = `${state.uploadMbps.toLocaleString('pt-BR', { maximumFractionDigits: 1 })} Mbps de envio`;

  if (changed('requests', state.room.requests)) {
    byId('requests').replaceChildren(
      ...state.room.requests.map(({ id, nickname }) => {
        const item = node('li');
        item.append(node('span', `${nickname} quer assistir`), button('Aceitar', () => host?.approve(id), 'btn strong'), button('Recusar', () => host?.reject(id)));
        return item;
      }),
    );
  }
  if (changed('viewers', [state.room.viewers, state.emojis])) {
    byId('count').textContent = `${state.room.viewers.length} de ${state.room.max}`;
    byId('viewers').replaceChildren(
      ...state.room.viewers.map(({ id, nickname, view, link }) => {
        const item = node('li');
        const emojis = state.emojis[id] ?? [];
        const seal = node('span', emojis.map((e) => e.emoji).join(' '), 'seal');
        seal.title = `Emojis de verificação: ${emojis.map((e) => e.name).join(', ')}`;
        item.append(node('span', `${nickname} · ${VIEWS[view]} · ${LINKS[link]}`), seal, button('Expulsar', () => host?.kick(id)));
        return item;
      }),
    );
  }
  if (changed('chat', state.chat)) {
    const list = byId('messages');
    list.replaceChildren(
      ...state.chat.map((entry) => {
        if (entry.kind === 'message') return node('li', `${entry.senderName}: ${entry.text}`);
        if (entry.kind === 'file') return node('li', `${entry.senderName} ofereceu um arquivo`, 'muted');
        const verbs = { joined: 'entrou', left: 'saiu', 'share-started': 'iniciou uma transmissão', 'share-stopped': 'parou de transmitir' };
        return node('li', `${entry.name} ${verbs[entry.event]}`, 'muted');
      }),
    );
    list.scrollTop = list.scrollHeight;
  }
};

const start = async (): Promise<void> => {
  const go = byId<HTMLButtonElement>('start');
  go.disabled = true;
  byId('notice').textContent = '';
  let stream: MediaStream;
  try {
    stream = await capture();
  } catch {
    go.disabled = false;
    byId('notice').textContent = 'A captura da tela foi cancelada ou não é permitida neste aparelho.';
    return;
  }
  show(stream);
  last.clear();
  host = new Host(
    {
      nickname: input('nickname').value.trim() || 'Host',
      password: input('password').value || null,
      maxViewers: Number(select('max').value),
      preset: select('preset').value as PresetId,
      motion: select('mode').value === 'motion',
      capMbps: Number(select('cap').value),
      autoApprove: input('auto-start').checked,
    },
    stream,
    render,
  );
  render(host.state);
};

const init = (): void => {
  if (!canShare(navigator)) {
    byId('unsupported').hidden = false;
    byId('setup').hidden = true;
    return;
  }
  const mobile = matchMedia('(pointer: coarse)').matches;
  for (const id of Object.keys(PRESETS)) select('preset').add(new Option(id.replace('p', 'p · ') + ' fps', id));
  select('preset').value = mobile ? '720p30' : '1080p30';
  if (android) {
    byId('audio-label').textContent = 'Áudio do jogo/mídia (sem as vozes da call)';
    byId('audio-help').textContent = 'Alguns apps protegidos por DRM bloqueiam a captura do áudio interno: é uma regra do próprio Android.';
    input('audio').checked = true;
  }
  byId<HTMLFormElement>('setup').addEventListener('submit', (event) => {
    event.preventDefault();
    void start();
  });
  byId('pause').addEventListener('click', () => host?.setPaused(!host.state.paused));
  byId('switch').hidden = android;
  byId('switch').addEventListener('click', async () => {
    try {
      const stream = await capture();
      host?.replaceStream(stream);
      show(stream);
    } catch {
      /* cancelou a escolha: a tela atual continua */
    }
  });
  byId('hide').addEventListener('click', () => {
    const preview = byId('preview');
    preview.hidden = !preview.hidden;
    byId('hide').textContent = preview.hidden ? 'Mostrar prévia' : 'Ocultar prévia';
  });
  byId('lock').addEventListener('click', () => host?.setLocked(!host.state.locked));
  input('auto').addEventListener('change', () => host?.setAutoApprove(input('auto').checked));
  byId('stop').addEventListener('click', () => host?.end());
  byId('copy').addEventListener('click', async () => {
    const text = invite(host?.state.code ?? '');
    await navigator.clipboard.writeText(text).then(
      () => (byId('copy').textContent = 'Link copiado'),
      () => (byId('notice').textContent = `Copie o link: ${text}`),
    );
  });
  byId('show-qr').addEventListener('click', () => {
    const image = byId<HTMLImageElement>('qr');
    if (image.hidden && host?.state.code) {
      const qr = qrcode(0, 'M');
      qr.addData(invite(host.state.code));
      qr.make();
      image.src = qr.createDataURL(5, 8);
    }
    image.hidden = !image.hidden;
  });
  byId<HTMLFormElement>('send').addEventListener('submit', (event) => {
    event.preventDefault();
    const field = input('message');
    if (field.value.trim() && host?.chat(field.value)) field.value = '';
  });
  // Sair da página derruba a sala de quem assiste.
  window.addEventListener('beforeunload', (event) => host && host.state.phase !== 'ended' && event.preventDefault());
  window.addEventListener('pagehide', () => host?.end());
};

init();

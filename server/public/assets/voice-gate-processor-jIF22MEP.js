// Porta de voz: deixa passar quando a pessoa fala e corta o resto. Roda na thread de áudio, então nem um jogo
// pesado nem uma tela travada seguram o microfone aberto.
const LOOKAHEAD = 480; // 10 ms guardados: o começo da palavra passa inteiro
const HOLD_SECONDS = 0.35; // o respiro entre duas palavras não fecha a porta
const CLOSE_MARGIN = 0.5; // fecha 6 dB abaixo de onde abriu, para não ficar batendo
const OPEN_STEP = 1 / (0.004 * sampleRate);
const CLOSE_STEP = 1 / (0.06 * sampleRate);

class VoiceGateProcessor extends AudioWorkletProcessor {
  constructor() {
    super();
    /** voice = pelo volume; open = sempre aberta (tecla apertada); closed = mudo. */
    this.mode = 'closed';
    this.threshold = 0.004;
    this.hold = 0;
    this.gain = 0;
    this.open = false;
    this.delay = new Float32Array(LOOKAHEAD);
    this.at = 0;
    this.stopped = false;
    this.port.onmessage = ({ data }) => {
      if (data === 'stop') {
        this.stopped = true;
        return;
      }
      this.mode = data.mode;
      this.threshold = 10 ** (data.threshold / 20);
      if (this.mode === 'closed') this.hold = 0;
    };
  }

  process([input], [output]) {
    if (this.stopped) {
      this.port.postMessage('stopped');
      return false;
    }
    const source = input[0];
    const target = output[0];
    let level = 0;
    if (source) {
      for (const sample of source) level += sample * sample;
      level = Math.sqrt(level / source.length);
    }
    if (this.mode === 'voice') {
      if (level >= this.threshold * (this.open ? CLOSE_MARGIN : 1)) this.hold = HOLD_SECONDS * sampleRate;
      else this.hold = Math.max(0, this.hold - target.length);
    }
    const open = this.mode === 'open' || (this.mode === 'voice' && this.hold > 0);
    for (let i = 0; i < target.length; i += 1) {
      this.gain = open ? Math.min(1, this.gain + OPEN_STEP) : Math.max(0, this.gain - CLOSE_STEP);
      target[i] = this.delay[this.at] * this.gain;
      this.delay[this.at] = source ? source[i] : 0;
      this.at = (this.at + 1) % LOOKAHEAD;
    }
    if (open !== this.open) {
      this.open = open;
      this.port.postMessage({ open });
    }
    return true;
  }
}

registerProcessor('voice-gate-processor', VoiceGateProcessor);

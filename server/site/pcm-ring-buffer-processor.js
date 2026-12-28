// Roda na thread de áudio. Recebe PCM float de 32 bits, estéreo, 48 kHz, em um ring buffer:
// absorve pequenos atrasos, descarta o excesso e, se faltar som, sai silêncio limpo.
const CAPACITY = 48_000; // 1 s por canal
const PREBUFFER = 1_440; // 30 ms antes de começar
const MAX_LATENCY = 5_760; // acima de 120 ms, descarta o atraso acumulado
const FADE = 240; // 5 ms: um corte seco na onda se ouve como estalo

class PcmRingBufferProcessor extends AudioWorkletProcessor {
  constructor() {
    super();
    this.left = new Float32Array(CAPACITY);
    this.right = new Float32Array(CAPACITY);
    this.readIndex = 0;
    this.available = 0;
    this.playing = false;
    this.stopped = false;
    this.fadeIn = 0;
    this.port.onmessage = ({ data }) => {
      if (data === 'stop') this.stopped = true;
      else this.push(new Float32Array(data));
    };
  }

  push(samples) {
    const frames = samples.length >> 1;
    for (let i = 0; i < frames; i++) {
      const at = (this.readIndex + this.available) % CAPACITY;
      this.left[at] = samples[i * 2];
      this.right[at] = samples[i * 2 + 1];
      if (this.available < CAPACITY) this.available += 1;
      else this.readIndex = (this.readIndex + 1) % CAPACITY;
    }
    if (this.available > MAX_LATENCY) this.catchUp();
  }

  // Funde o ponto atual com o ponto para onde salta, em vez de emendar duas ondas diferentes.
  catchUp() {
    const jump = this.available - PREBUFFER;
    for (let i = 0; i < FADE; i++) {
      const from = (this.readIndex + i) % CAPACITY;
      const to = (this.readIndex + jump + i) % CAPACITY;
      const mix = i / FADE;
      this.left[to] = this.left[from] * (1 - mix) + this.left[to] * mix;
      this.right[to] = this.right[from] * (1 - mix) + this.right[to] * mix;
    }
    this.skip(jump);
  }

  skip(frames) {
    this.readIndex = (this.readIndex + frames) % CAPACITY;
    this.available -= frames;
  }

  process(_inputs, [output]) {
    // Fonte trocada: sem isto, cada processador antigo ficaria vivo até o fim da transmissão.
    if (this.stopped) {
      this.port.postMessage('stopped');
      return false;
    }
    const [left, right] = output;
    if (!this.playing && this.available >= PREBUFFER) {
      this.playing = true;
      this.fadeIn = 0;
    }
    if (!this.playing) return true; // a saída já vem zerada
    const frames = Math.min(left.length, this.available);
    const ending = frames === this.available;
    for (let i = 0; i < frames; i++) {
      const at = (this.readIndex + i) % CAPACITY;
      let gain = 1;
      if (this.fadeIn < FADE) gain = this.fadeIn++ / FADE;
      if (ending) gain *= 1 - (i + 1) / frames;
      left[i] = this.left[at] * gain;
      if (right) right[i] = this.right[at] * gain;
    }
    this.skip(frames);
    if (this.available === 0) this.playing = false;
    return true;
  }
}

registerProcessor('pcm-ring-buffer-processor', PcmRingBufferProcessor);

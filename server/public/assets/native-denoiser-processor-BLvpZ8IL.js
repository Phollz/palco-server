// Leva a voz até o filtro do Voz Limpa (noise-filter.exe) e a traz de volta limpa, em blocos de 10 ms, por uma porta que
// não passa pela tela.
const BLOCK = 480;
const TUNING = 3; // os ajustes do filtro vão junto de cada bloco, e assim valem na hora
const CUSHION = 2 * BLOCK; // 20 ms guardados: um atraso pequeno do Windows não vira estalo
const MAX_CUSHION = 6 * BLOCK; // com o PC no limite, cada engasgo aumenta a folga, até 60 ms
const TRIM_EVERY = sampleRate; // uma vez por segundo, a sobra constante é cortada
const QUIET = 0.003; // só corta no silêncio, onde ninguém ouve
const TOO_LATE = 0.2 * sampleRate;
const SILENT_LIMIT = 1.5 * sampleRate; // sem resposta nesse tempo, a IA parou

class NativeDenoiserProcessor extends AudioWorkletProcessor {
  constructor() {
    super();
    this.voice = null;
    this.block = new Float32Array(BLOCK + TUNING);
    this.filled = 0;
    this.ring = new Float32Array(sampleRate);
    this.read = 0;
    this.waiting = 0;
    this.playing = false;
    this.cushion = CUSHION;
    this.least = Infinity;
    this.since = 0;
    this.unanswered = 0;
    this.stopped = false;
    this.port.onmessage = ({ data }) => {
      if (data === 'stop') return this.finish();
      if (data.tuning) this.block.set(data.tuning, BLOCK);
      if (!data.voice) return;
      this.voice = data.voice;
      this.voice.onmessage = ({ data: clean }) => (clean === 'broken' ? this.fail() : this.store(clean));
    };
  }

  finish() {
    this.stopped = true;
    this.voice?.postMessage('stop');
    this.voice?.close();
    this.voice = null;
  }

  fail() {
    if (this.stopped) return;
    this.finish();
    this.port.postMessage('broken');
  }

  store(bytes) {
    this.unanswered = 0;
    const clean = new Float32Array(bytes.buffer, bytes.byteOffset, BLOCK);
    if (this.waiting + BLOCK > this.ring.length) return;
    for (let i = 0; i < BLOCK; i += 1) this.ring[(this.read + this.waiting + i) % this.ring.length] = clean[i];
    this.waiting += BLOCK;
  }

  skip(samples) {
    this.read = (this.read + samples) % this.ring.length;
    this.waiting -= samples;
  }

  /** O que sobrou parado na fila durante um segundo inteiro é só atraso. */
  trim(length) {
    this.least = Math.min(this.least, this.waiting);
    this.since += length;
    if (this.since < TRIM_EVERY) return;
    const extra = this.least - this.cushion;
    if (extra >= BLOCK) {
      let loudest = 0;
      for (let i = 0; i < BLOCK; i += 1) loudest = Math.max(loudest, Math.abs(this.ring[(this.read + i) % this.ring.length]));
      if (loudest > QUIET && this.least < TOO_LATE) return;
      this.skip(this.least < TOO_LATE ? BLOCK : extra);
    }
    this.since = 0;
    this.least = Infinity;
  }

  process([input], [output]) {
    if (this.stopped) return false;
    const target = output[0];
    if (!this.voice) return true;
    const source = input[0];
    for (let i = 0; i < target.length; i += 1) {
      this.block[this.filled] = source ? source[i] : 0;
      this.filled += 1;
      if (this.filled === BLOCK) {
        this.filled = 0;
        const block = new Uint8Array(this.block.slice().buffer);
        this.voice.postMessage(block);
      }
    }
    this.unanswered += target.length;
    if (this.unanswered > SILENT_LIMIT) {
      this.fail();
      return false;
    }
    if (!this.playing && this.waiting >= this.cushion) this.playing = true;
    if (!this.playing) return true;
    if (this.waiting < target.length) {
      // Secou: junta a folga de novo, agora maior, em vez de picotar a cada bloco.
      this.playing = false;
      this.cushion = Math.min(this.cushion + BLOCK, MAX_CUSHION);
      return true;
    }
    for (let i = 0; i < target.length; i += 1) target[i] = this.ring[(this.read + i) % this.ring.length];
    this.skip(target.length);
    this.trim(target.length);
    return true;
  }
}

registerProcessor('native-denoiser-processor', NativeDenoiserProcessor);

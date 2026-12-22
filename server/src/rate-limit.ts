type Window = { startedAt: number; count: number };

/** Janela fixa por chave. Simples, sem dependências, e com limpeza periódica por quem a usa. */
export class RateLimiter {
  private readonly windows = new Map<string, Window>();

  constructor(
    private readonly limit: number,
    private readonly windowMs: number,
    private readonly now: () => number = Date.now,
  ) {}

  private current(key: string): Window | undefined {
    const window = this.windows.get(key);
    if (window && this.now() - window.startedAt >= this.windowMs) {
      this.windows.delete(key);
      return undefined;
    }
    return window;
  }

  /** Conta um uso. Devolve 0 se permitido, ou quantos segundos faltam para liberar. */
  hit(key: string): number {
    const window = this.current(key);
    if (!window) {
      this.windows.set(key, { startedAt: this.now(), count: 1 });
      return 0;
    }
    if (window.count >= this.limit) return this.remaining(window);
    window.count += 1;
    return 0;
  }

  /** Consulta sem contar. */
  blockedFor(key: string): number {
    const window = this.current(key);
    return window && window.count >= this.limit ? this.remaining(window) : 0;
  }

  /** Esquece o que já foi contado para essa chave. */
  clear(key: string): void {
    this.windows.delete(key);
  }

  sweep(): void {
    for (const key of [...this.windows.keys()]) this.current(key);
  }

  private remaining(window: Window): number {
    return Math.max(1, Math.ceil((window.startedAt + this.windowMs - this.now()) / 1000));
  }
}

import { CODE_PATTERN } from '../../src/protocol.js';

/** Aceita o código digitado de qualquer jeito ou o link inteiro do convite. */
export const inviteCode = (value: string): string | null => {
  const text = value.trim();
  const fromLink = /\/(?:watch|call)\/([^/?#\s]+)/i.exec(text)?.[1];
  // Estrito de propósito: cortar o que sobra levaria a pessoa para a sala errada.
  const plain = (fromLink ?? text).replace(/[\s-]/g, '').toUpperCase();
  const code = `${plain.slice(0, 4)}-${plain.slice(4)}`;
  return CODE_PATTERN.test(code) ? code : null;
};

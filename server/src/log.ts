export type LogFields = Record<string, string | number | boolean | null | undefined>;
export type Logger = {
  info: (event: string, fields?: LogFields) => void;
  warn: (event: string, fields?: LogFields) => void;
  error: (event: string, fields?: LogFields) => void;
};

const show = (value: string | number | boolean | null): string => {
  const text = String(value).replace(/[\r\n]+/g, ' ');
  return typeof value === 'string' && /[\s"=]/.test(text) ? JSON.stringify(text) : text;
};

export const formatLog = (level: string, event: string, fields: LogFields = {}, now = new Date()): string =>
  [
    now.toISOString(),
    level.padEnd(5),
    event,
    ...Object.entries(fields).flatMap(([key, value]) => (value === undefined ? [] : [`${key}=${show(value)}`])),
  ].join(' ');

/**
 * Uma linha por acontecimento, no formato chave=valor. Quem chama nunca passa código de sala, apelido,
 * senha, IP ou credencial: a hospedagem guarda estes registros.
 */
export const consoleLogger: Logger = {
  info: (event, fields) => console.log(formatLog('INFO', event, fields)),
  warn: (event, fields) => console.warn(formatLog('WARN', event, fields)),
  error: (event, fields) => console.error(formatLog('ERROR', event, fields)),
};

export const silentLogger: Logger = { info: () => undefined, warn: () => undefined, error: () => undefined };

import 'dotenv/config';
import { createApp } from './app.js';
import { loadConfig } from './config.js';
import { consoleLogger as log } from './log.js';

const config = loadConfig(process.env);
const app = createApp(config, { log });

app.server.on('error', (error: NodeJS.ErrnoException) => {
  log.error('servidor.erro', { motivo: error.code === 'EADDRINUSE' ? `a porta ${config.port} já está em uso` : error.message });
  process.exit(1);
});
app.server.listen(config.port, () => {
  log.info('servidor.pronto', { endereco: `http://localhost:${config.port}`, turn: Boolean(config.staticTurn || config.cloudflareTurn) });
});

let closing = false;
const shutdown = (signal: string): void => {
  if (closing) return;
  closing = true;
  log.info('servidor.encerrando', { sinal: signal });
  void app.close().then(() => process.exit(0));
};
process.on('SIGINT', shutdown);
process.on('SIGTERM', shutdown);

// Um erro que ninguém tratou deixa o processo em estado desconhecido: registra e sai, e a hospedagem religa.
process.on('uncaughtException', (error) => {
  log.error('servidor.falha', { motivo: error.message, onde: error.stack?.split('\n')[1]?.trim() });
  process.exit(1);
});
process.on('unhandledRejection', (reason) => {
  log.error('servidor.promessa-rejeitada', { motivo: reason instanceof Error ? reason.message : String(reason) });
});

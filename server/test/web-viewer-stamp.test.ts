import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import { expect, it } from 'vitest';

const stampModule = new URL('../../desktop/scripts/web-stamp.mjs', import.meta.url);

// No repositório publicado só existe a pasta do servidor, e não há com o que comparar.
it.skipIf(!fs.existsSync(stampModule))('a página web em server/public é a do código atual (senão, rode npm run build:server)', () => {
  const print = `import { webStamp } from ${JSON.stringify(stampModule.href)}; process.stdout.write(webStamp());`;
  const current = execFileSync(process.execPath, ['--input-type=module', '-e', print], { encoding: 'utf8' });
  expect(fs.readFileSync(new URL('../public/build-stamp.txt', import.meta.url), 'utf8')).toBe(current);
});

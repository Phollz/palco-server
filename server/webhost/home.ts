import { canShare } from './core/support.js';

if (!canShare(navigator)) {
  document.getElementById('share-text')!.textContent = 'Este navegador não consegue transmitir a tela. No celular Android, use o app do Palco.';
  const link = document.getElementById('share-link') as HTMLAnchorElement;
  link.href = '/download#android';
  link.textContent = 'Baixar o app Android';
}

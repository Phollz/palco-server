import { inviteCode } from './core/invite.js';
import { canShare } from './core/support.js';
import './status.js';

const form = document.getElementById('enter') as HTMLFormElement;
const input = document.getElementById('invite') as HTMLInputElement;
const error = document.getElementById('invite-error')!;

form.addEventListener('submit', (event) => {
  event.preventDefault();
  const code = inviteCode(input.value);
  input.setAttribute('aria-invalid', String(!code));
  error.textContent = code ? '' : 'O código tem 8 letras e números, como ABCD-EFGH.';
  if (!code) return input.focus();
  const kind = (event.submitter as HTMLButtonElement | null)?.value === 'call' ? 'call' : 'watch';
  location.href = `/${kind}/${code}`;
});

if (!canShare(navigator)) {
  document.getElementById('share-text')!.textContent = 'Este navegador não transmite a tela. No Android, use o app.';
  (document.getElementById('share-link') as HTMLAnchorElement).href = '/download#android';
}

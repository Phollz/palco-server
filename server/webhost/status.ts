/** O ponto ao lado do logo: o servidor gratuito dorme, e a primeira resposta pode demorar. */
const badge = document.getElementById('status');
const set = (state: string, text: string): void => {
  if (!badge) return;
  badge.dataset.state = state;
  badge.querySelector('span')!.textContent = text;
};

void fetch('/health', { signal: AbortSignal.timeout(70_000) })
  .then((response) => (response.ok ? set('on', 'Servidor no ar') : set('off', 'Servidor com problema')))
  .catch(() => set('off', 'Sem contato'));

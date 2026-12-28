type Download = { url: string; version?: string; sizeMb?: number } | null;
import './status.js';

const fill = (platform: string, download: Download): void => {
  const card = document.getElementById(platform);
  const button = card?.querySelector<HTMLAnchorElement>('[data-download]');
  if (!card || !button || !download) return;
  button.href = download.url;
  button.removeAttribute('aria-disabled');
  button.textContent = 'Baixar';
  card.querySelector('[data-meta]')!.textContent = [download.version && `Versão ${download.version}`, download.sizeMb && `${download.sizeMb} MB`].filter(Boolean).join(' · ');
};

void fetch('/api/downloads')
  .then((response) => response.json() as Promise<Record<string, Download>>)
  .then((all) => Object.entries(all).forEach(([platform, download]) => fill(platform, download)))
  // Sem resposta, os botões continuam como "Em breve": nenhum link quebrado.
  .catch(() => undefined);

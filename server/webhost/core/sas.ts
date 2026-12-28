/**
 * Os mesmos emojis que a página de quem assiste calcula: as duas impressões DTLS, em ordem, passadas por
 * PBKDF2. Se alguém se meter no meio, as impressões mudam e os emojis não batem.
 */
const TABLE = '🐶 cachorro|🐱 gato|🦁 leão|🐴 cavalo|🦄 unicórnio|🐷 porco|🐘 elefante|🐰 coelho|🐼 panda|🐔 galinha|🐧 pinguim|🐢 tartaruga|🐟 peixe|🐙 polvo|🦋 borboleta|🐝 abelha|🌵 cacto|🌻 girassol|🍄 cogumelo|🌙 lua|☀️ sol|☁️ nuvem|🔥 fogo|🌈 arco-íris|🍌 banana|🍎 maçã|🍓 morango|🌽 milho|🍕 pizza|🎂 bolo|☕ café|🍦 sorvete|❤️ coração|⭐ estrela|🎩 cartola|👓 óculos|🔧 chave inglesa|🎅 Papai Noel|👍 joinha|☂️ guarda-chuva|⌛ ampulheta|⏰ despertador|🎁 presente|💡 lâmpada|📕 livro|✏️ lápis|📎 clipe|✂️ tesoura|🔒 cadeado|🔑 chave|🔨 martelo|☎️ telefone|🏁 bandeirada|🚂 trem|🚲 bicicleta|✈️ avião|🚀 foguete|🏆 troféu|⚽ bola|🎸 violão|🎺 trompete|🔔 sino|⚓ âncora|🎧 fone'
  .split('|')
  .map((item) => ({ emoji: item.slice(0, item.indexOf(' ')), name: item.slice(item.indexOf(' ') + 1) }));

export type Emoji = { emoji: string; name: string };

/** null: sem impressão, ou mais de uma diferente. */
export const fingerprint = (sdp: string): string | null => {
  const found = new Set([...sdp.matchAll(/^a=fingerprint:(\S+) ([0-9a-f:]+)\s*$/gim)].map(([, algorithm, value]) => `${algorithm!.toLowerCase()} ${value!.toUpperCase()}`));
  return found.size === 1 ? [...found][0]! : null;
};

export const verificationEmojis = async (local: string, remote: string): Promise<Emoji[]> => {
  const encode = (text: string) => new TextEncoder().encode(text);
  const key = await crypto.subtle.importKey('raw', encode([local, remote].sort().join('|')), 'PBKDF2', false, ['deriveBits']);
  const bits = await crypto.subtle.deriveBits({ name: 'PBKDF2', hash: 'SHA-256', salt: encode('palco-sas-1'), iterations: 300_000 }, key, 128);
  const view = new DataView(bits);
  const left = [...TABLE];
  return Array.from({ length: 4 }, (_, i) => left.splice(view.getUint32(i * 4) % left.length, 1)[0]!);
};

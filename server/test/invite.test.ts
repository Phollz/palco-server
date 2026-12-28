import { describe, expect, it } from 'vitest';
import { inviteCode } from '../webhost/core/invite.js';

describe('código digitado no Início', () => {
  it('aceita minúsculas, sem hífen, com espaços e o link inteiro', () => {
    for (const value of ['ABCD-EFGH', 'abcdefgh', ' abcd efgh ', 'https://x.onrender.com/watch/ABCD-EFGH', 'x.com/call/abcd-efgh?a=1']) {
      expect(inviteCode(value)).toBe('ABCD-EFGH');
    }
  });
  it('recusa o que não é código', () => {
    for (const value of ['', 'ABC', 'ABCD-EFG1', 'ABCD-EFGH-J', '../../x']) expect(inviteCode(value)).toBeNull();
  });
});

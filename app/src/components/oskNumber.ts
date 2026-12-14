/** Number pad of the on-screen keyboard (components/OnScreenKeyboard.tsx, 14 Dec 2026). */

type Field = HTMLInputElement | HTMLTextAreaElement;

/** Fields that get the number pad instead of letters. */
export const isNumeric = (el: Field): boolean =>
  (el instanceof HTMLInputElement && el.type === 'number') || el.inputMode === 'numeric' || el.inputMode === 'decimal';

/**
 * Number fields hold only whole numbers, so "1." or "-" cannot be put into one while it is being
 * typed. The pad keeps what was typed as text and gives the field the number so far ("1." → 1,
 * "-" → empty); the next key carries on from the text.
 */
export function numberText(draft: string, key: string): string {
  if (key === 'backspace') return draft.slice(0, -1);
  if (key === '-') return draft.startsWith('-') ? draft.slice(1) : `-${draft}`;
  if (key === '.') return draft.includes('.') ? draft : `${draft || '0'}.`;
  return draft === '0' ? key : draft + key;
}
export function numberValue(draft: string): string {
  const t = draft.replace(/\.$/, '');
  return t === '' || t === '-' ? '' : t;
}

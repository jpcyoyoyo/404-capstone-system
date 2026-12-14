/**
 * On-screen keyboard for the greenhouse display (/kiosk) when its touch panel is connected
 * (CAP P11). It opens when a text field is tapped, and types into that field the way a key press
 * would, so React's onChange and onKeyDown run as usual.
 *
 * "Tapped" means any pointer until a real keyboard has been used on the page (14 Dec 2026): the
 * Pi's touch panel can reach Chromium as a mouse (pointerType "mouse"), and then a touch-only rule
 * never opened the keyboard. Once a key is pressed on a USB keyboard, only a finger or pen opens it. It closes with Done, when something other than a field or the keyboard
 * is tapped, when the field goes away (the panel closed or the sign-in finished), or as soon as a
 * key is pressed on a real keyboard. Nothing typed is kept or logged; password fields stay masked.
 *
 * Since 14 Dec 2026 (sign-in and controls on the display) it is mounted on every page while
 * someone is signed in on the display (components/KioskSessionGuard.tsx), Enter submits the form a
 * field is in, and number fields (minutes, grams, thresholds, calibration values) get a number pad.
 * A press on a field that turns into a drag to scroll the page (components/DragScroll.tsx) closes
 * the keyboard it opened.
 */
import React, { useCallback, useEffect, useRef, useState } from 'react';
import { DRAG_SCROLL_EVENT } from './dragScrollEvent';
import { isNumeric, numberText, numberValue } from './oskNumber';

type Field = HTMLInputElement | HTMLTextAreaElement;
type Layer = 'lower' | 'upper' | 'caps' | 'symbols';

const LETTERS = ['qwertyuiop', 'asdfghjkl', 'zxcvbnm'];
// Every printable ASCII symbol, so any Wi-Fi password or address can be typed.
const SYMBOLS = ['1234567890', '!@#$%^&*()', '-_=+[]{}\\|', ';:\'",.<>/?`~'];
const TYPABLE = new Set(['text', 'password', 'email', 'url', 'search', 'tel', 'number']);

export const isTypable = (el: EventTarget | null): el is Field =>
  (el instanceof HTMLInputElement && TYPABLE.has(el.type) && !el.readOnly && !el.disabled)
  || (el instanceof HTMLTextAreaElement && !el.readOnly && !el.disabled);

/** Puts text into a React-controlled field at the caret (or deletes before it), then fires `input`. */
export function typeInto(el: Field, text: string | 'backspace'): void {
  const proto = el instanceof HTMLTextAreaElement ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype;
  const setValue = Object.getOwnPropertyDescriptor(proto, 'value')?.set;
  if (!setValue) return;
  let start = el.value.length;
  let end = start;
  try {
    if (el.selectionStart !== null && el.selectionEnd !== null) { start = el.selectionStart; end = el.selectionEnd; }
  } catch { /* email fields have no caret position: type at the end */ }
  let next: string;
  let caret: number;
  if (text === 'backspace') {
    if (start === end && start === 0) return;
    const from = start === end ? start - 1 : start;
    next = el.value.slice(0, from) + el.value.slice(end);
    caret = from;
  } else {
    next = el.value.slice(0, start) + text + el.value.slice(end);
    caret = start + text.length;
  }
  setValue.call(el, next);
  el.dispatchEvent(new Event('input', { bubbles: true }));
  try { el.setSelectionRange(caret, caret); } catch { /* no caret on this field type */ }
}

/** Marks key events sent by this keyboard, so they are not taken for a USB keyboard. */
const FROM_OSK = 'sgFromOsk';
const oskKey = (type: string, init: KeyboardEventInit) => Object.assign(new KeyboardEvent(type, init), { [FROM_OSK]: true });

/** Sends Enter to the field, which runs its onKeyDown (the sign-in field signs in); a field inside
 *  a form submits the form, as a real Enter would, unless the field's own handler took the key. */
export function pressEnter(el: Field): void {
  const go = el.dispatchEvent(oskKey('keydown', { key: 'Enter', code: 'Enter', bubbles: true, cancelable: true }));
  el.dispatchEvent(oskKey('keyup', { key: 'Enter', code: 'Enter', bubbles: true }));
  const form = el instanceof HTMLInputElement ? el.form : null;
  if (go && form) { try { form.requestSubmit(); } catch { /* old browser: the button still works */ } }
}

function setNumber(el: Field, draft: string): void {
  const setValue = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')?.set;
  if (!setValue) return;
  setValue.call(el, numberValue(draft));
  el.dispatchEvent(new Event('input', { bubbles: true }));
}

interface KeyDef { label: string; action: () => void; grow?: number; accent?: boolean; wide?: boolean; aria?: string }

const OnScreenKeyboard: React.FC = () => {
  const [field, setField] = useState<Field | null>(null);
  const [layer, setLayer] = useState<Layer>('lower');
  const [draft, setDraft] = useState('');
  const box = useRef<HTMLDivElement>(null);
  const lastPointer = useRef<string>('mouse');
  const keyboardSeen = useRef(false);   // a real keyboard has been used: a mouse click no longer opens it
  const lastShift = useRef(0);

  const close = useCallback(() => { setField(null); setLayer('lower'); }, []);

  useEffect(() => {
    // Which kind of pointer touched last, and whether it touched the keyboard, a field or elsewhere.
    const opens = () => lastPointer.current === 'touch' || lastPointer.current === 'pen' || !keyboardSeen.current;
    const down = (e: PointerEvent) => {
      lastPointer.current = e.pointerType || 'mouse';
      const t = e.target as Node | null;
      if (box.current && t && box.current.contains(t)) return;
      if (t instanceof Element && t.closest('[data-osk-keep]')) return;   // e.g. a password's show / hide
      if (isTypable(t)) { if (opens()) setField(t); return; }
      close();
    };
    // A field focused right after a tap (on its label, or the page focusing it) opens it too.
    const focus = (e: FocusEvent) => {
      if (isTypable(e.target) && opens()) setField(e.target);
    };
    // A real keyboard is in use: get out of the way (but not for the Enter this keyboard sends).
    const key = (e: KeyboardEvent) => {
      if ((e as KeyboardEvent & Record<string, unknown>)[FROM_OSK]) return;
      keyboardSeen.current = true;
      close();
    };
    // The press on a field was the start of a drag to scroll the page (components/DragScroll.tsx):
    // it was not meant to type there, so close what it opened.
    const dragged = (e: Event) => {
      const from = (e as CustomEvent).detail;
      setField(f => (f && f === from ? null : f));
    };
    document.addEventListener('pointerdown', down, true);
    document.addEventListener('focusin', focus, true);
    document.addEventListener('keydown', key, true);
    window.addEventListener(DRAG_SCROLL_EVENT, dragged);
    return () => {
      document.removeEventListener('pointerdown', down, true);
      document.removeEventListener('focusin', focus, true);
      document.removeEventListener('keydown', key, true);
      window.removeEventListener(DRAG_SCROLL_EVENT, dragged);
    };
  }, [close]);

  // While open: tell the page how much room the keyboard takes, keep the field in view,
  // and close if the field is removed (panel closed, signed in).
  useEffect(() => {
    const root = document.documentElement;
    if (!field) { root.classList.remove('sg-osk-open'); return; }
    root.classList.add('sg-osk-open');
    const h = box.current?.offsetHeight ?? 0;
    root.style.setProperty('--sg-osk-h', `${h}px`);
    requestAnimationFrame(() => { try { field.scrollIntoView({ block: 'nearest' }); } catch { /* not in a scroll box */ } });
    const gone = setInterval(() => { if (!field.isConnected || field.disabled) close(); }, 400);
    return () => { clearInterval(gone); root.classList.remove('sg-osk-open'); };
  }, [field, close]);

  // A newly opened number field starts from what it holds.
  useEffect(() => { if (field) setDraft(field.value); }, [field]);

  if (!field) return null;

  const refocus = () => { try { field.focus({ preventScroll: true }); } catch { /* gone */ } };
  const type = (s: string) => {
    typeInto(field, s);
    if (layer === 'upper') setLayer('lower');      // one capital, then back to lower case
    refocus();
  };
  const shift = () => {
    const now = Date.now();
    if (layer === 'caps') setLayer('lower');
    else if (layer === 'upper') setLayer(now - lastShift.current < 450 ? 'caps' : 'lower');
    else setLayer('upper');
    lastShift.current = now;
  };
  const back: KeyDef = { label: '⌫', aria: 'Backspace', grow: 1.5, action: () => { typeInto(field, 'backspace'); refocus(); } };
  const enter: KeyDef = { label: 'Enter', grow: 1.6, action: () => { refocus(); pressEnter(field); } };
  const done: KeyDef = { label: 'Done', grow: 1.6, accent: true, action: () => { field.blur(); close(); } };
  const space: KeyDef = { label: 'space', aria: 'Space', grow: 5, action: () => type(' ') };
  const chars = (s: string) => [...s].map<KeyDef>(c => ({ label: layer === 'upper' || layer === 'caps' ? c.toUpperCase() : c, action: () => type(layer === 'upper' || layer === 'caps' ? c.toUpperCase() : c) }));

  const num = (k: string) => () => { const d = numberText(draft, k); setDraft(d); setNumber(field, d); refocus(); };
  const numeric = isNumeric(field);
  const rows: KeyDef[][] = numeric
    ? [
      ['1', '2', '3'].map(c => ({ label: c, action: num(c) })),
      ['4', '5', '6'].map(c => ({ label: c, action: num(c) })),
      ['7', '8', '9'].map(c => ({ label: c, action: num(c) })),
      [{ label: '−', aria: 'Minus', action: num('-') }, { label: '0', action: num('0') }, { label: '.', aria: 'Point', action: num('.') },
        { label: '⌫', aria: 'Backspace', action: num('backspace') }],
      [enter, done],
    ]
    : layer === 'symbols'
    ? [
      chars(SYMBOLS[0]), chars(SYMBOLS[1]), chars(SYMBOLS[2]), chars(SYMBOLS[3]),
      [{ label: 'ABC', aria: 'Letters', grow: 1.6, action: () => setLayer('lower') }, space, back, enter, done],
    ]
    : [
      chars(LETTERS[0]),
      chars(LETTERS[1]),
      [{ label: layer === 'caps' ? '⇪' : '⇧', aria: layer === 'caps' ? 'Caps lock on' : 'Shift', grow: 1.5, accent: layer !== 'lower', action: shift },
        ...chars(LETTERS[2]), back],
      [{ label: '?123', aria: 'Numbers and symbols', grow: 1.6, action: () => setLayer('symbols') },
        { label: '@', action: () => type('@') }, space, { label: '.', action: () => type('.') }, enter, done],
    ];

  return (
    <div ref={box} role="group" aria-label="On-screen keyboard" data-testid="osk"
      // Keys must not take the focus away from the field being typed in.
      onMouseDown={e => e.preventDefault()}
      style={{ position: 'fixed', left: 0, right: 0, bottom: 0, zIndex: 200, padding: '6px 6px 8px', display: 'flex', flexDirection: 'column', gap: 5,
        background: 'var(--sg-elevated)', borderTop: '1px solid var(--sg-border)', boxShadow: '0 -6px 18px rgba(0,0,0,0.35)',
        userSelect: 'none', WebkitUserSelect: 'none', touchAction: 'manipulation' }}>
      {rows.map((r, i) => (
        <div key={i} style={{ display: 'flex', gap: 5, justifyContent: 'center', ...(numeric ? { width: 'min(460px, 100%)', margin: '0 auto' } : {}) }}>
          {r.map((k, j) => (
            <div key={`${i}-${j}-${k.label}`} role="button" aria-label={k.aria ?? k.label} data-key={k.aria ?? k.label}
              onPointerDown={e => { e.preventDefault(); k.action(); }}
              style={{ flex: k.grow ?? 1, maxWidth: k.grow || numeric ? undefined : 96, height: 'clamp(40px, 7.4vh, 64px)', display: 'flex', alignItems: 'center', justifyContent: 'center',
                borderRadius: 8, fontSize: k.label.length > 1 ? 'clamp(14px, 1.6vw, 22px)' : 'clamp(18px, 2.3vw, 30px)', fontWeight: 600,
                background: k.accent ? 'var(--sg-green)' : 'var(--sg-bg)', color: k.accent ? '#04210f' : 'var(--sg-text)',
                border: '1px solid var(--sg-border)', cursor: 'pointer' }}>
              {k.label}
            </div>
          ))}
        </div>
      ))}
    </div>
  );
};

export default OnScreenKeyboard;

import React, { useState } from 'react';
import { render, screen } from '@testing-library/react';
import { act } from 'react';
import { vi } from 'vitest';
import OnScreenKeyboard, { typeInto, isTypable } from './OnScreenKeyboard';

// jsdom has no PointerEvent: a plain event with pointerType set does the same job here.
const pointer = (type: string, target: Element, pointerType: string) => {
  const e = new Event(type, { bubbles: true, cancelable: true }) as Event & { pointerType: string };
  Object.defineProperty(e, 'pointerType', { value: pointerType });
  act(() => { target.dispatchEvent(e); });
};
const tapKey = (label: string) => pointer('pointerdown', screen.getByRole('button', { name: label }), 'touch');

const Form: React.FC<{ onEnter?: () => void }> = ({ onEnter }) => {
  const [v, setV] = useState('');
  const [p, setP] = useState('');
  return (
    <div>
      <input aria-label="Email" value={v} onChange={e => setV(e.target.value)} />
      <input aria-label="Password" type="password" value={p} onChange={e => setP(e.target.value)}
        onKeyDown={e => { if (e.key === 'Enter') onEnter?.(); }} />
      <span data-testid="values">{v}|{p}</span>
      <span data-testid="elsewhere">elsewhere</span>
      <OnScreenKeyboard />
    </div>
  );
};

describe('OnScreenKeyboard', () => {
  it('opens on a tap in a field, also when the touch panel reaches the browser as a mouse', () => {
    render(<Form />);
    const email = screen.getByLabelText('Email');
    pointer('pointerdown', email, 'touch');
    expect(screen.getByTestId('osk')).toBeInTheDocument();
    pointer('pointerdown', screen.getByTestId('elsewhere'), 'touch');
    expect(screen.queryByTestId('osk')).toBeNull();
    pointer('pointerdown', email, 'mouse');          // the Pi's panel on 14 Dec 2026
    expect(screen.getByTestId('osk')).toBeInTheDocument();
  });

  it('after a real key press a mouse click no longer opens it, a finger still does', () => {
    render(<Form />);
    const email = screen.getByLabelText('Email');
    act(() => { email.dispatchEvent(new KeyboardEvent('keydown', { key: 'a', bubbles: true })); });
    pointer('pointerdown', email, 'mouse');
    expect(screen.queryByTestId('osk')).toBeNull();
    act(() => { email.dispatchEvent(new FocusEvent('focusin', { bubbles: true })); });
    expect(screen.queryByTestId('osk')).toBeNull();
    pointer('pointerdown', email, 'touch');
    expect(screen.getByTestId('osk')).toBeInTheDocument();
  });

  it('types into a React-controlled field, with shift, symbols and backspace', () => {
    render(<Form />);
    pointer('pointerdown', screen.getByLabelText('Email'), 'touch');
    tapKey('Shift'); tapKey('A'); tapKey('d');        // shift gives one capital, then lower case
    tapKey('Numbers and symbols'); tapKey('@'); tapKey('1'); tapKey('Letters');
    tapKey('x'); tapKey('Backspace');
    expect(screen.getByTestId('values').textContent).toBe('Ad@1|');
  });

  it('Enter runs the field\'s onKeyDown; Done closes', () => {
    const onEnter = vi.fn();
    render(<Form onEnter={onEnter} />);
    pointer('pointerdown', screen.getByLabelText('Password'), 'touch');
    tapKey('p'); tapKey('Enter');
    expect(onEnter).toHaveBeenCalledTimes(1);
    expect(screen.getByTestId('values').textContent).toBe('|p');
    tapKey('Done');
    expect(screen.queryByTestId('osk')).toBeNull();
  });

  it('closes on a tap elsewhere and when a real key is pressed', () => {
    render(<Form />);
    const email = screen.getByLabelText('Email');
    pointer('pointerdown', email, 'touch');
    pointer('pointerdown', screen.getByTestId('elsewhere'), 'touch');
    expect(screen.queryByTestId('osk')).toBeNull();
    pointer('pointerdown', email, 'touch');
    expect(screen.getByTestId('osk')).toBeInTheDocument();
    act(() => { email.dispatchEvent(new KeyboardEvent('keydown', { key: 'a', bubbles: true })); });
    expect(screen.queryByTestId('osk')).toBeNull();
  });
});

describe('typeInto', () => {
  it('inserts at the caret and replaces a selection', () => {
    const el = document.createElement('input');
    el.value = 'helo';
    el.setSelectionRange(3, 3);
    typeInto(el, 'l');
    expect(el.value).toBe('hello');
    el.setSelectionRange(0, 5);
    typeInto(el, 'hi');
    expect(el.value).toBe('hi');
    typeInto(el, 'backspace');
    expect(el.value).toBe('h');
  });

  it('only types into text-like fields', () => {
    const cb = document.createElement('input'); cb.type = 'checkbox';
    const pw = document.createElement('input'); pw.type = 'password';
    const ro = document.createElement('input'); ro.readOnly = true;
    expect(isTypable(cb)).toBe(false);
    expect(isTypable(pw)).toBe(true);
    expect(isTypable(ro)).toBe(false);
  });
});

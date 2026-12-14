import React from 'react';
import { render, screen } from '@testing-library/react';
import { act } from 'react';
import { vi } from 'vitest';
import DragScroll from './DragScroll';
import OnScreenKeyboard from './OnScreenKeyboard';

// jsdom has no PointerEvent and no layout: a plain event with the pointer fields set, and a list
// box given scroll room by hand.
const pointer = (type: string, target: Element, f: { x?: number; y?: number; pointerType?: string; buttons?: number }) => {
  const e = new Event(type, { bubbles: true, cancelable: true, composed: true });
  const v = { pointerType: f.pointerType ?? 'mouse', pointerId: 1, button: 0, buttons: f.buttons ?? 1, clientX: f.x ?? 0, clientY: f.y ?? 0 };
  Object.entries(v).forEach(([k, val]) => Object.defineProperty(e, k, { value: val }));
  act(() => { target.dispatchEvent(e); });
};
const roomy = (el: HTMLElement) => {
  el.style.overflowY = 'auto';
  Object.defineProperty(el, 'scrollHeight', { value: 1000 });
  Object.defineProperty(el, 'clientHeight', { value: 300 });
};

const List: React.FC<{ onTap?: () => void }> = ({ onTap }) => (
  <div data-testid="list">
    <button data-testid="row" onClick={onTap}>row</button>
    <input aria-label="field" />
    <div data-no-drag-scroll data-testid="own">own drag</div>
    <div data-drag-scroll="y" data-testid="chart">chart</div>
    <DragScroll />
  </div>
);

describe('DragScroll (display touch panel as a mouse)', () => {
  it('a mouse-type drag scrolls the list under it, and does not tap the row it ends on', () => {
    const tap = vi.fn();
    render(<List onTap={tap} />);
    const list = screen.getByTestId('list'); roomy(list);
    const row = screen.getByTestId('row');
    pointer('pointerdown', row, { y: 200 });
    pointer('pointermove', row, { y: 190 });
    pointer('pointermove', row, { y: 120 });
    expect(list.scrollTop).toBe(80);
    pointer('pointerup', row, { y: 120, buttons: 0 });
    act(() => { row.click(); });
    expect(tap).not.toHaveBeenCalled();
  });

  it('a small movement is still a tap', () => {
    const tap = vi.fn();
    render(<List onTap={tap} />);
    const list = screen.getByTestId('list'); roomy(list);
    const row = screen.getByTestId('row');
    pointer('pointerdown', row, { y: 200 });
    pointer('pointermove', row, { y: 196 });
    pointer('pointerup', row, { y: 196, buttons: 0 });
    act(() => { row.click(); });
    expect(list.scrollTop).toBe(0);
    expect(tap).toHaveBeenCalledTimes(1);
  });

  it('leaves a real finger and own-drag parts to their own handling', () => {
    render(<List />);
    const list = screen.getByTestId('list'); roomy(list);
    for (const [el, pointerType] of [[screen.getByTestId('row'), 'touch'], [screen.getByTestId('own'), 'mouse']] as const) {
      pointer('pointerdown', el, { y: 200, pointerType });
      pointer('pointermove', el, { y: 100, pointerType });
      pointer('pointerup', el, { y: 100, pointerType, buttons: 0 });
    }
    expect(list.scrollTop).toBe(0);
  });

  it('on a chart, up and down scrolls the page and sideways is left to the chart', () => {
    render(<List />);
    const list = screen.getByTestId('list'); roomy(list);
    Object.defineProperty(list, 'scrollWidth', { value: 2000 });
    Object.defineProperty(list, 'clientWidth', { value: 500 });
    list.style.overflowX = 'auto';
    const chart = screen.getByTestId('chart');
    pointer('pointerdown', chart, { x: 300, y: 200 });
    pointer('pointermove', chart, { x: 200, y: 200 });
    pointer('pointerup', chart, { x: 200, y: 200, buttons: 0 });
    expect(list.scrollLeft).toBe(0);
    pointer('pointerdown', chart, { x: 300, y: 200 });
    pointer('pointermove', chart, { x: 300, y: 150 });
    pointer('pointerup', chart, { x: 300, y: 150, buttons: 0 });
    expect(list.scrollTop).toBe(50);
  });

  it('a drag that starts on a field scrolls, and closes the keyboard the press opened', () => {
    render(<><List /><OnScreenKeyboard /></>);
    const list = screen.getByTestId('list'); roomy(list);
    const field = screen.getByLabelText('field');
    pointer('pointerdown', field, { y: 300 });
    expect(screen.getByTestId('osk')).toBeInTheDocument();   // a press on a field opens it at once
    pointer('pointermove', field, { y: 240 });
    pointer('pointerup', field, { y: 240, buttons: 0 });
    expect(list.scrollTop).toBe(60);
    expect(screen.queryByTestId('osk')).toBeNull();
  });
});

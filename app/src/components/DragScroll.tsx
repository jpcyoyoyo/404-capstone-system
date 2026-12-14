/**
 * Drag to scroll on the greenhouse display (14 Dec 2026).
 *
 * The Pi's touch panel (wch.cn USB2IIC_CTP_CONTROL) can reach Chromium as a mouse
 * (pointerType "mouse"), and a mouse drag never scrolls a page: only the scrollbar moved. This
 * makes a drag with a mouse-type pointer scroll the list or page under it, the way a finger
 * does on a phone, and lets it glide on after a quick flick. A real finger (pointerType "touch")
 * is left to the browser, which already scrolls it.
 *
 * - A press that moves less than 8 px is still a tap; a drag does not tap what it ends on.
 * - Sliders, toggles, drop-downs, the on-screen keyboard and pill rows keep their own drag (they,
 *   or an ancestor, match SKIP). A drag that starts on a text or number field scrolls too (the
 *   Thresholds page is mostly fields): the field loses focus and the on-screen keyboard that the
 *   press opened closes again (DRAG_SCROLL_EVENT in dragScrollEvent.ts). A history chart ([data-drag-scroll="y"]) keeps sideways drags (moving
 *   a zoomed chart) and gives up-and-down drags to the page, as a finger does on a phone.
 * - Mounted only on the display: the wall display (pages/Kiosk.tsx) and while signed in there
 *   (components/KioskSessionGuard.tsx). A phone or desktop sign-in never gets it.
 */
import { useEffect } from 'react';
import { DRAG_SCROLL_EVENT } from './dragScrollEvent';

/** Movement (px) before a press counts as a drag, not a tap. */
const DRAG_START_PX = 8;
const SKIP = 'select, input[type="range"], [contenteditable="true"], ion-range, ion-toggle, ion-segment, '
  + '[data-testid="osk"], .sg-pill-scroll, [data-no-drag-scroll]';

type Axis = 'x' | 'y';

const canScroll = (el: Element, axis: Axis): boolean => {
  const s = getComputedStyle(el);
  const ov = axis === 'y' ? s.overflowY : s.overflowX;
  const room = axis === 'y' ? el.scrollHeight - el.clientHeight : el.scrollWidth - el.clientWidth;
  return room > 1 && (ov === 'auto' || ov === 'scroll' || (el === document.scrollingElement && ov !== 'hidden'));
};

/** The nearest element on the event's path (through Ionic's shadow roots) that scrolls on this axis. */
function scrollerFor(path: EventTarget[], axis: Axis): Element | null {
  for (const t of path) {
    if (!(t instanceof Element)) continue;
    if (canScroll(t, axis)) return t;
  }
  const root = document.scrollingElement;
  return root && canScroll(root, axis) ? root : null;
}

const skipped = (path: EventTarget[]): boolean =>
  path.some(t => t instanceof Element && t.matches(SKIP));

const DragScroll: React.FC = () => {
  useEffect(() => {
    let down: { id: number; x: number; y: number; path: EventTarget[]; yOnly: boolean } | null = null;
    let drag: { el: Element; axis: Axis; start: number; from: number; samples: { t: number; p: number }[] } | null = null;
    let glide = 0;
    let eatClick = false;

    const stopGlide = () => { if (glide) cancelAnimationFrame(glide); glide = 0; };
    const setPos = (el: Element, axis: Axis, v: number) => {
      if (axis === 'y') el.scrollTop = v; else el.scrollLeft = v;
    };
    const getPos = (el: Element, axis: Axis) => (axis === 'y' ? el.scrollTop : el.scrollLeft);

    const onDown = (e: PointerEvent) => {
      stopGlide();
      down = null; drag = null;
      if (e.pointerType !== 'mouse' || e.button !== 0) return;
      const path = e.composedPath();
      if (skipped(path)) return;
      const yOnly = path.some(t => t instanceof Element && t.matches('[data-drag-scroll="y"]'));
      down = { id: e.pointerId, x: e.clientX, y: e.clientY, path, yOnly };
    };

    const onMove = (e: PointerEvent) => {
      if (!down || e.pointerId !== down.id) return;
      if ((e.buttons & 1) === 0) { down = null; drag = null; return; }
      const dx = e.clientX - down.x;
      const dy = e.clientY - down.y;
      if (!drag) {
        if (Math.hypot(dx, dy) < DRAG_START_PX) return;
        const axis: Axis = Math.abs(dy) >= Math.abs(dx) ? 'y' : 'x';
        if (axis === 'x' && down.yOnly) { down = null; return; }
        const el = scrollerFor(down.path, axis);
        if (!el) { down = null; return; }
        // Measured from where the press began, so the page stays under the finger.
        drag = { el, axis, start: axis === 'y' ? down.y : down.x, from: getPos(el, axis), samples: [] };
        const from = down.path[0];
        if (from instanceof HTMLElement && document.activeElement === from && from.matches('input, textarea')) from.blur();
        window.dispatchEvent(new CustomEvent(DRAG_SCROLL_EVENT, { detail: from }));
        window.getSelection()?.removeAllRanges();
        document.documentElement.classList.add('sg-drag-scrolling');
      }
      const p = drag.axis === 'y' ? e.clientY : e.clientX;
      setPos(drag.el, drag.axis, drag.from - (p - drag.start));
      drag.samples.push({ t: e.timeStamp, p });
      if (drag.samples.length > 6) drag.samples.shift();
      e.preventDefault();
    };

    const onUp = (e: PointerEvent) => {
      if (!down || e.pointerId !== down.id) return;
      const d = drag;
      down = null; drag = null;
      if (!d) return;
      document.documentElement.classList.remove('sg-drag-scrolling');
      eatClick = true;
      setTimeout(() => { eatClick = false; }, 0);
      // Glide on after a flick: speed from the last moves, slowing down each frame.
      const s = d.samples.filter(x => e.timeStamp - x.t < 100);
      if (s.length < 2) return;
      const dt = s[s.length - 1].t - s[0].t;
      let v = dt > 0 ? -(s[s.length - 1].p - s[0].p) / dt : 0; // px per ms, in scroll direction
      if (Math.abs(v) < 0.2) return;
      let last = performance.now();
      const step = (now: number) => {
        const ms = Math.min(now - last, 50); last = now;
        const before = getPos(d.el, d.axis);
        setPos(d.el, d.axis, before + v * ms);
        v *= Math.pow(0.995, ms);
        glide = Math.abs(v) > 0.02 && getPos(d.el, d.axis) !== before ? requestAnimationFrame(step) : 0;
      };
      glide = requestAnimationFrame(step);
    };

    const onCancel = () => { down = null; drag = null; document.documentElement.classList.remove('sg-drag-scrolling'); };
    // The click that ends a drag must not press the button or open the card it ended on.
    const onClick = (e: MouseEvent) => { if (eatClick) { eatClick = false; e.stopPropagation(); e.preventDefault(); } };
    // No text selection or image drag while a mouse-type press is being tracked (a press in a
    // field may still place the caret there).
    const onSelect = (e: Event) => {
      if (down && !(e.target instanceof Element && e.target.closest('input, textarea'))) e.preventDefault();
    };

    const opts = { capture: true } as const;
    window.addEventListener('pointerdown', onDown, opts);
    window.addEventListener('pointermove', onMove, { capture: true, passive: false });
    window.addEventListener('pointerup', onUp, opts);
    window.addEventListener('pointercancel', onCancel, opts);
    window.addEventListener('click', onClick, opts);
    window.addEventListener('selectstart', onSelect, opts);
    window.addEventListener('dragstart', onSelect, opts);
    return () => {
      stopGlide();
      document.documentElement.classList.remove('sg-drag-scrolling');
      window.removeEventListener('pointerdown', onDown, opts);
      window.removeEventListener('pointermove', onMove, opts);
      window.removeEventListener('pointerup', onUp, opts);
      window.removeEventListener('pointercancel', onCancel, opts);
      window.removeEventListener('click', onClick, opts);
      window.removeEventListener('selectstart', onSelect, opts);
      window.removeEventListener('dragstart', onSelect, opts);
    };
  }, []);
  return null;
};

export default DragScroll;

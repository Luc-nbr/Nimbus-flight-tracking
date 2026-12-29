import { useEffect, useLayoutEffect, useRef, useState, type ReactNode } from "react";

const PHONE = "(width < 48rem)";

/** How much of the bottom of the map the sheet covers on a phone: what floats there stays above it. */
const cover = (px: number) => document.documentElement.style.setProperty("--sheet", `${px}px`);
export const sheetHeight = () => Number.parseFloat(document.documentElement.style.getPropertyValue("--sheet")) || 0;

/**
 * What the web version shows over the map. On a computer a card at the left.
 * On a phone a sheet: its head is always there, and you pull up the rest,
 * with your finger or a tap. The map above it stays in sight.
 */
export function Sheet({ label, head, children }: { label: string; head: ReactNode; children: ReactNode }) {
  const [phone, setPhone] = useState(() => matchMedia(PHONE).matches);
  const [open, setOpen] = useState(false);
  const sheet = useRef<HTMLElement>(null);
  const top = useRef<HTMLDivElement>(null);
  const body = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const query = matchMedia(PHONE);
    const set = () => setPhone(query.matches);
    query.addEventListener("change", set);
    return () => query.removeEventListener("change", set);
  }, []);

  // The head decides how far the closed sheet sticks out.
  useLayoutEffect(() => {
    if (!phone || !top.current) return;
    const measure = () => cover(top.current?.offsetHeight ?? 0);
    measure();
    const watch = new ResizeObserver(measure);
    watch.observe(top.current);
    return () => {
      watch.disconnect();
      cover(0);
    };
  }, [phone]);

  const isOpen = useRef(open);
  isOpen.current = open;
  // The finger holds the sheet: it moves along exactly, and goes on in the direction it was let go.
  useEffect(() => {
    const [el, head, rest] = [sheet.current, top.current, body.current];
    if (!phone || !el || !head || !rest) return;
    let drag: { y: number; from: number; far: number; id: number | null; last: number; time: number; speed: number } | null = null;
    let moved = false;
    const closed = () => el.offsetHeight - head.offsetHeight;
    const begin = (y: number, id: number | null) => {
      // From where it is, also halfway a movement.
      const from = new DOMMatrixReadOnly(getComputedStyle(el).transform).m42;
      drag = { y, from, far: closed(), id, last: y, time: performance.now(), speed: 0 };
    };
    const move = (y: number) => {
      if (!drag) return;
      const now = performance.now();
      if (now > drag.time) drag.speed = drag.speed * 0.4 + ((y - drag.last) / (now - drag.time)) * 0.6;
      drag.last = y;
      drag.time = now;
      let to = drag.from + y - drag.y;
      if (to < 0) to /= 4; // beyond the end it gives way less and less
      el.dataset.held = "";
      el.style.transform = `translateY(${Math.min(drag.far, to)}px)`;
    };
    const end = () => {
      if (!drag) return;
      const at = new DOMMatrixReadOnly(getComputedStyle(el).transform).m42;
      const speed = performance.now() - drag.time > 80 ? 0 : drag.speed;
      const goal = at + speed * 180;
      drag = null;
      delete el.dataset.held;
      // Its own style first, then the state: from here to there in one movement.
      void el.offsetHeight;
      el.style.transform = "";
      setOpen(goal < closed() / 2);
    };
    const down = (e: PointerEvent) => {
      if (e.button || (e.target as Element).closest("a, input")) return;
      moved = false;
      begin(e.clientY, e.pointerId);
    };
    const slide = (e: PointerEvent) => {
      if (!drag || drag.id !== e.pointerId) return;
      // Let go where nobody saw it.
      if (!e.buttons) return up(e);
      if (!moved && Math.abs(e.clientY - drag.y) < 6) return;
      if (!moved) head.setPointerCapture(e.pointerId);
      moved = true;
      move(e.clientY);
    };
    const up = (e: PointerEvent) => {
      if (!drag || drag.id !== e.pointerId) return;
      if (moved) end();
      else drag = null;
      // After the click that follows, which was no tap.
      setTimeout(() => (moved = false));
    };
    const tap = (e: MouseEvent) => {
      if (moved || (e.target as Element).closest("a, button:not(.sheet-grip)")) return;
      setOpen(!isOpen.current);
    };
    // At the top of the list a pull down takes the sheet along.
    let start = 0;
    let pulling = false;
    const touch = (e: TouchEvent) => void ((start = e.touches[0].clientY), (pulling = false));
    const pull = (e: TouchEvent) => {
      const y = e.touches[0].clientY;
      if (!pulling && rest.scrollTop <= 0 && y - start > 6) {
        pulling = true;
        begin(y, null);
      }
      if (!pulling) return;
      if (e.cancelable) e.preventDefault();
      move(y);
    };
    const let_go = () => void (pulling && ((pulling = false), end()));
    head.addEventListener("pointerdown", down);
    head.addEventListener("pointermove", slide);
    head.addEventListener("pointerup", up);
    head.addEventListener("pointercancel", up);
    head.addEventListener("click", tap);
    rest.addEventListener("touchstart", touch, { passive: true });
    rest.addEventListener("touchmove", pull, { passive: false });
    rest.addEventListener("touchend", let_go);
    rest.addEventListener("touchcancel", let_go);
    return () => {
      head.removeEventListener("pointerdown", down);
      head.removeEventListener("pointermove", slide);
      head.removeEventListener("pointerup", up);
      head.removeEventListener("pointercancel", up);
      head.removeEventListener("click", tap);
      rest.removeEventListener("touchstart", touch);
      rest.removeEventListener("touchmove", pull);
      rest.removeEventListener("touchend", let_go);
      rest.removeEventListener("touchcancel", let_go);
      el.style.transform = "";
      delete el.dataset.held;
    };
  }, [phone]);
  // Closed: back to the beginning of the list.
  useEffect(() => {
    if (!open && phone) body.current?.scrollTo({ top: 0 });
  }, [open, phone]);

  return (
    <section ref={sheet} className="sheet lift" aria-label={label} data-open={open || undefined}>
      <div ref={top} className="sheet-head">
        <button className="sheet-grip" aria-expanded={open} aria-label={open ? "Show less" : "Show more"} />
        {head}
      </div>
      <div ref={body} className="sheet-body scroll-thin" inert={phone && !open}>
        {children}
      </div>
    </section>
  );
}

/** A value on counter wheels, as on an altimeter: each figure rolls to the next. */
export function Drum({ value }: { value: string }) {
  return (
    <span className="drum" role="text" aria-label={value}>
      {[...value].map((c, i) => {
        // Counted from the right: the ones stay the ones when a figure is added in front.
        const key = value.length - i;
        const n = c.charCodeAt(0) - 48;
        if (n < 0 || n > 9) return <span key={`${key}-`} aria-hidden>{c === " " ? "\u00a0" : c}</span>;
        return (
          <span key={key} className="drum-wheel" aria-hidden>
            <span style={{ transform: `translateY(${n * -10}%)` }}>
              {[0, 1, 2, 3, 4, 5, 6, 7, 8, 9].map((d) => (
                <i key={d}>{d}</i>
              ))}
            </span>
          </span>
        );
      })}
    </span>
  );
}

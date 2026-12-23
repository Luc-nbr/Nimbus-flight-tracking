import { useEffect, useState } from "react";

/** Renders the component again every `ms`, for texts such as "3 min ago". */
export function useTick(ms: number) {
  const [, tick] = useState(0);
  useEffect(() => {
    const t = setInterval(() => tick((n) => n + 1), ms);
    return () => clearInterval(t);
  }, [ms]);
}

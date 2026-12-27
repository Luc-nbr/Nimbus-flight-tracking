import { useCallback } from "react";
import { useSearchParams } from "react-router";

/**
 * A choice on a screen that has an address of its own ("/cabin?tab=music"), so
 * a menu can go straight to it. The first choice needs no words in the address.
 */
export function useAddressed<T extends string>(key: string, choices: readonly T[], first: T = choices[0]!): [T, (value: T) => void] {
  const [params, setParams] = useSearchParams();
  const asked = params.get(key) as T | null;
  const value = asked && choices.includes(asked) ? asked : first;
  const choose = useCallback(
    (v: T) =>
      setParams(
        (was) => {
          const next = new URLSearchParams(was);
          if (v === first) next.delete(key);
          else next.set(key, v);
          return next;
        },
        { replace: true },
      ),
    [setParams, key, first],
  );
  return [value, choose];
}

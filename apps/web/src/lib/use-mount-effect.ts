import { useEffect } from "react";

/**
 * Escape hatch for one-time synchronization with an external system.
 * Keep direct useEffect calls out of components; name the mounted work.
 */
export function useMountEffect(effect: () => void | (() => void)) {
  useEffect(effect, []);
}

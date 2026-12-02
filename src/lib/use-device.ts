"use client";

import { useEffect, useState } from "react";

/**
 * Phase 8: SSR-safe laptop detector.
 * Returns true on desktop/laptop (>=1024px and fine pointer), false on phones/tablets.
 */
export function useIsLaptop(): { isLaptop: boolean; ready: boolean } {
  const [isLaptop, setIsLaptop] = useState(true);
  const [ready, setReady] = useState(false);

  useEffect(() => {
    const mq = window.matchMedia("(min-width: 1024px) and (pointer: fine)");
    const update = () => {
      setIsLaptop(mq.matches);
      setReady(true);
    };
    update();
    mq.addEventListener("change", update);
    return () => mq.removeEventListener("change", update);
  }, []);

  return { isLaptop, ready };
}

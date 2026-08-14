/**
 * A minimal single-slot toast for the upload stage — brief confirmations like
 * "Added sales.csv" or "That file is already here". Only one message shows at a
 * time; a new one replaces the current and resets the auto-hide timer. The app
 * has no shared toast primitive, so this stays local to the upload feature.
 */
import { useCallback, useEffect, useRef, useState } from "react";

const VISIBLE_MS = 2000;

export interface Toasts {
  message: string;
  show: boolean;
  toast: (message: string) => void;
}

export function useToasts(): Toasts {
  const [message, setMessage] = useState("");
  const [show, setShow] = useState(false);
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);

  const toast = useCallback((msg: string) => {
    setMessage(msg);
    setShow(true);
    if (timer.current) clearTimeout(timer.current);
    timer.current = setTimeout(() => setShow(false), VISIBLE_MS);
  }, []);

  useEffect(
    () => () => {
      if (timer.current) clearTimeout(timer.current);
    },
    [],
  );

  return { message, show, toast };
}

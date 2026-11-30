import { useEffect, useRef, type RefObject, type PointerEvent } from "react";

// Keep hover presentation separate from explicit activation and its focus rules.
export function useCommandMenu(
  root: RefObject<HTMLElement | null>,
  open: boolean,
  change: (open: boolean) => void,
  dismiss = true,
) {
  const latest = useRef({ open, change });
  latest.current = { open, change };
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const hoverOpened = useRef(false);
  function cancel() {
    if (timer.current !== null) clearTimeout(timer.current);
    timer.current = null;
  }
  function setOpen(value: boolean) {
    cancel();
    hoverOpened.current = false;
    latest.current.change(value);
  }
  useEffect(() => {
    function outside(event: globalThis.PointerEvent) {
      if (root.current?.contains(event.target as Node)) return;
      cancel();
      if (latest.current.open) setOpen(false);
    }
    function escape(event: KeyboardEvent) {
      if (event.key !== "Escape") return;
      cancel();
      if (!latest.current.open) return;
      const modal = document.querySelector("dialog:modal");
      if (modal && !modal.contains(root.current)) return;
      event.preventDefault();
      event.stopPropagation();
      const restore = root.current?.contains(document.activeElement);
      setOpen(false);
      if (restore)
        root.current?.querySelector<HTMLElement>("button, summary")?.focus();
    }
    if (dismiss) {
      document.addEventListener("pointerdown", outside, true);
      document.addEventListener("keydown", escape, true);
    }
    return () => {
      cancel();
      document.removeEventListener("pointerdown", outside, true);
      document.removeEventListener("keydown", escape, true);
    };
  }, [dismiss, root]);
  return {
    setOpen,
    onPointerEnter(event: PointerEvent<HTMLElement>) {
      cancel();
      if (
        event.pointerType === "mouse" &&
        matchMedia("(hover: hover) and (pointer: fine)").matches &&
        !latest.current.open
      )
        timer.current = setTimeout(() => {
          hoverOpened.current = true;
          latest.current.change(true);
        }, 180);
    },
    onPointerLeave() {
      cancel();
      if (
        hoverOpened.current &&
        !root.current?.contains(document.activeElement)
      )
        timer.current = setTimeout(() => setOpen(false), 180);
    },
    onPointerDown() {
      cancel();
      hoverOpened.current = false;
    },
  };
}

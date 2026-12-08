import { useRef, type MouseEvent, type PointerEvent } from 'react';

function outsideDialog(dialog: HTMLDialogElement, clientX: number, clientY: number) {
  const bounds = dialog.getBoundingClientRect();
  return clientX < bounds.left || clientX > bounds.right || clientY < bounds.top || clientY > bounds.bottom;
}

/** Dismiss a native modal only when a primary click starts and ends on its backdrop. */
export function useDialogDismiss(onDismiss: () => void, disabled = false) {
  const startedOnBackdrop = useRef(false);

  return {
    onPointerDownCapture(event: PointerEvent<HTMLDialogElement>) {
      startedOnBackdrop.current = !disabled && event.isPrimary && event.button === 0
        && event.target === event.currentTarget
        && outsideDialog(event.currentTarget, event.clientX, event.clientY);
    },
    onPointerCancel() {
      startedOnBackdrop.current = false;
    },
    onClick(event: MouseEvent<HTMLDialogElement>) {
      const dismiss = startedOnBackdrop.current && !disabled && event.button === 0
        && event.target === event.currentTarget
        && outsideDialog(event.currentTarget, event.clientX, event.clientY);
      startedOnBackdrop.current = false;
      if (dismiss) onDismiss();
    },
  };
}

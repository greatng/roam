import type { ComponentChildren } from "preact";
import { useLayoutEffect, useRef } from "preact/hooks";
import { Button } from "../../shared/ui/Button";

export function ExpenseDialog({
  title,
  closeLabel,
  onDismiss,
  children,
  notice,
  busy,
}: {
  title: string;
  closeLabel: string;
  onDismiss: () => void;
  children: ComponentChildren;
  notice?: string;
  busy?: boolean;
}) {
  const ref = useRef<HTMLDialogElement>(null);
  useLayoutEffect(() => {
    const dialog = ref.current!;
    dialog.showModal();
    dialog
      .querySelector<HTMLInputElement>('input:not([type="hidden"])')
      ?.focus({ preventScroll: true });
    return () => dialog.close();
  }, []);
  return (
    <dialog
      ref={ref}
      class="expense-dialog"
      aria-label={title}
      onCancel={(event) => {
        event.preventDefault();
        if (!busy) onDismiss();
      }}
    >
      <div class="expense-dialog-header">
        <h3>{title}</h3>
        <Button
          type="button"
          appearance="tertiary"
          size="small"
          disabled={busy}
          onClick={onDismiss}
        >
          {closeLabel}
        </Button>
      </div>
      {notice && (
        <p class="notice" role="alert">
          {notice}
        </p>
      )}
      {children}
    </dialog>
  );
}

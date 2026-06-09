import * as Dialog from '@radix-ui/react-dialog';
import { Button } from '@/components/ui/button';

// Terminate is a `destructive` confirm (UX-DR, AC4): one level deep (Radix Dialog
// gives Esc-to-close + focus-trap), calm + literal microcopy ("This stops the
// agent now."), a single destructive action. The mutation error surfaces inline.
export function TerminateConfirm({
  open,
  onOpenChange,
  onConfirm,
  pending,
  error,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  onConfirm: () => void;
  pending: boolean;
  error: string | null;
}): React.JSX.Element {
  return (
    <Dialog.Root open={open} onOpenChange={onOpenChange}>
      <Dialog.Portal>
        <Dialog.Overlay className="fixed inset-0 z-50 bg-black/50" />
        <Dialog.Content className="bg-card fixed top-1/2 left-1/2 z-50 w-full max-w-sm -translate-x-1/2 -translate-y-1/2 rounded-lg border p-6 shadow-lg">
          <Dialog.Title className="text-lg font-semibold">Terminate session</Dialog.Title>
          <Dialog.Description className="text-muted-foreground mt-2 text-sm">
            This stops the agent now.
          </Dialog.Description>
          {error ? (
            <p role="alert" aria-live="polite" className="text-destructive mt-3 text-sm">
              {error}
            </p>
          ) : null}
          <div className="mt-6 flex justify-end gap-2">
            <Dialog.Close asChild>
              <Button variant="outline" size="sm">
                Cancel
              </Button>
            </Dialog.Close>
            <Button variant="destructive" size="sm" disabled={pending} onClick={onConfirm}>
              Terminate
            </Button>
          </div>
        </Dialog.Content>
      </Dialog.Portal>
    </Dialog.Root>
  );
}

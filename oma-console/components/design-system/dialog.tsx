/**
 * The design system's dialog: a white card over a navy scrim with a title, an optional line under it and a close
 * button. It stays open while `busy`, so a change in flight can't be dismissed halfway.
 */

"use client";

import * as Dialog from "@radix-ui/react-dialog";
import { X } from "lucide-react";
import type { ReactNode } from "react";

export function HarborDialog({ title, description, onClose, busy = false, width, onCloseAutoFocus, children }: {
  title: ReactNode;
  description?: ReactNode;
  onClose: () => void;
  busy?: boolean;
  width?: "wide";
  onCloseAutoFocus?: (event: Event) => void;
  children: ReactNode;
}) {
  return (
    <Dialog.Root open onOpenChange={(open) => { if (!open && !busy) onClose(); }}>
      <Dialog.Portal>
        <Dialog.Overlay className="ds-scrim" />
        <Dialog.Content className="ds-dialog" data-width={width} onCloseAutoFocus={onCloseAutoFocus}
          {...(description ? {} : { "aria-describedby": undefined })}>
          <div className="ds-dialog-head">
            <Dialog.Title asChild><h2>{title}</h2></Dialog.Title>
            <Dialog.Close className="ds-icon-btn" aria-label="Close" disabled={busy}><X size={16} strokeWidth={2.4} aria-hidden="true" /></Dialog.Close>
          </div>
          {description && <Dialog.Description className="ds-dialog-sub">{description}</Dialog.Description>}
          {children}
        </Dialog.Content>
      </Dialog.Portal>
    </Dialog.Root>
  );
}

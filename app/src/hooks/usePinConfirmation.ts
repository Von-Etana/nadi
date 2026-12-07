import { useState, useCallback } from 'react';
import { authApi } from '@/services/api';
import { toast } from 'sonner';

interface PendingPinAction {
  title: string;
  description: string;
  action: (pin: string) => Promise<void> | void;
}

export function usePinConfirmation() {
  const [pinModalOpen, setPinModalOpen] = useState(false);
  const [pending, setPending] = useState<PendingPinAction | null>(null);

  const requestPin = useCallback(
    async (
      action: (pin: string) => Promise<void> | void,
      options?: { title?: string; description?: string }
    ) => {
      try {
        const statusRes = await authApi.getTransactionPinStatus();
        if (statusRes.data?.success && statusRes.data?.hasPin === false) {
          toast.error('Please set your 4-digit Transaction PIN in Settings before making transactions.');
          return;
        }
      } catch {
        // Proceed to modal; backend verification will enforce PIN status
      }

      setPending({
        title: options?.title || 'Authorize Transaction',
        description: options?.description || 'Enter your 4-digit security PIN to confirm this action',
        action
      });
      setPinModalOpen(true);
    },
    []
  );

  const handlePinSuccess = useCallback(
    async (pin: string) => {
      const current = pending;
      setPending(null);
      if (current) {
        await current.action(pin);
      }
    },
    [pending]
  );

  const closePinModal = useCallback(() => {
    setPinModalOpen(false);
    setPending(null);
  }, []);

  return {
    pinModalOpen,
    pinModalTitle: pending?.title,
    pinModalDescription: pending?.description,
    requestPin,
    handlePinSuccess,
    closePinModal
  };
}

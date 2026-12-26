'use client';

import { DialogTitle } from '@headlessui/react';
import { useQueryClient } from '@tanstack/react-query';
import { usePathname } from 'next/navigation';
import { useEffect, useRef } from 'react';
import Modal from '@/components/ui/Modal';
import { AUTH_REQUIRED_EVENT } from '@/lib/api/client';
import { qk } from '@/lib/api/keys';
import { useSession } from '@/lib/hooks/api/useSession';
import SignInForm from './SignInForm';

/**
 * Signs the user back in over the page when the session is gone, so nothing
 * they were doing is lost. It has no close control: every request is refused
 * until they sign in.
 */
export default function SessionModal() {
  const qc = useQueryClient();
  const onLoginPage = usePathname() === '/login';
  const { data: session } = useSession();
  const signedOut = session?.authenticated === false;

  useEffect(() => {
    const recheck = () =>
      void qc.invalidateQueries(
        { queryKey: qk.session },
        { cancelRefetch: false },
      );
    window.addEventListener(AUTH_REQUIRED_EVENT, recheck);
    return () => window.removeEventListener(AUTH_REQUIRED_EVENT, recheck);
  }, [qc]);

  const wasSignedOut = useRef(false);
  useEffect(() => {
    if (wasSignedOut.current && !signedOut) void qc.invalidateQueries();
    wasSignedOut.current = signedOut;
  }, [signedOut, qc]);

  return (
    <Modal open={signedOut && !onLoginPage} onClose={() => {}} size="sm">
      <DialogTitle className="mb-4 text-lg font-semibold">
        Sign in to continue
      </DialogTitle>
      <SignInForm />
    </Modal>
  );
}

'use client';

import { useEffect } from 'react';
import SignInForm from '@/components/auth/SignInForm';
import { Card } from '@/components/ui/Card';
import { useSession } from '@/lib/hooks/api/useSession';

export default function LoginCard({ next }: { next: string }) {
  const { data: session } = useSession();
  const signedIn = session?.authenticated;

  // A full load: the router cache still holds redirects to this page.
  useEffect(() => {
    if (signedIn) window.location.replace(next);
  }, [signedIn, next]);

  return (
    <div className="flex min-h-dvh items-center justify-center py-6">
      <Card radius="floating" className="w-full max-w-sm p-6">
        <h1 className="mb-4 text-lg font-semibold">Sign in to YAAWC</h1>
        <SignInForm />
      </Card>
    </div>
  );
}

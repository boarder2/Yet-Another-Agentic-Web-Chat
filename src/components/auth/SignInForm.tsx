'use client';

import { useState } from 'react';
import { Button } from '@/components/ui/Button';
import { Field } from '@/components/ui/Field';
import { Input } from '@/components/ui/Input';
import { useSignIn } from '@/lib/hooks/api/useSession';
import SetPasswordForm, { FormError } from './SetPasswordForm';

/**
 * Signs in, or resets a forgotten password. Success shows up in `useSession`,
 * which is what the callers follow.
 */
export default function SignInForm() {
  const [resetting, setResetting] = useState(false);
  const [password, setPassword] = useState('');
  const signIn = useSignIn();

  return (
    <div className="flex flex-col gap-4">
      {resetting ? (
        <SetPasswordForm submitLabel="Reset password" />
      ) : (
        <form
          className="flex flex-col gap-4"
          onSubmit={(event) => {
            event.preventDefault();
            signIn.mutate({ password });
          }}
        >
          <Field label="Password">
            <Input
              type="password"
              name="password"
              autoComplete="current-password"
              autoFocus
              required
              value={password}
              onChange={(event) => setPassword(event.target.value)}
            />
          </Field>
          <FormError error={signIn.error} />
          <Button
            type="submit"
            variant="primary"
            className="self-start"
            loading={signIn.isPending}
          >
            Sign in
          </Button>
        </form>
      )}
      <Button
        variant="ghost"
        size="sm"
        className="self-start"
        onClick={() => setResetting(!resetting)}
      >
        {resetting ? 'Back to sign in' : 'Forgot password?'}
      </Button>
    </div>
  );
}

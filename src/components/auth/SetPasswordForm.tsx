'use client';

import { useState } from 'react';
import { Button } from '@/components/ui/Button';
import { Field } from '@/components/ui/Field';
import { Input } from '@/components/ui/Input';
import { MAX_PASSWORD_LENGTH, MIN_PASSWORD_LENGTH } from '@/lib/auth/shared';
import { useSetPassword } from '@/lib/hooks/api/useSession';

/** Sets the password on the strength of the encryption passphrase. */
export default function SetPasswordForm({
  submitLabel,
}: {
  submitLabel: string;
}) {
  const [passphrase, setPassphrase] = useState('');
  const [password, setPassword] = useState('');
  const setPasswordMutation = useSetPassword();

  return (
    <form
      className="flex flex-col gap-4"
      onSubmit={(event) => {
        event.preventDefault();
        setPasswordMutation.mutate({ passphrase, password });
      }}
    >
      <Field
        label="Encryption passphrase"
        hint={
          <>
            The one this server runs with, from{' '}
            <code className="font-mono">config.toml</code> or the{' '}
            <code className="font-mono">ENCRYPTION_PASSPHRASE</code> environment
            variable.
          </>
        }
      >
        <Input
          type="password"
          name="passphrase"
          autoComplete="off"
          required
          value={passphrase}
          onChange={(event) => setPassphrase(event.target.value)}
        />
      </Field>
      <NewPasswordField value={password} onChange={setPassword} />
      <FormError error={setPasswordMutation.error} />
      <Button
        type="submit"
        variant="primary"
        className="self-start"
        loading={setPasswordMutation.isPending}
      >
        {submitLabel}
      </Button>
    </form>
  );
}

export function NewPasswordField({
  value,
  onChange,
}: {
  value: string;
  onChange: (value: string) => void;
}) {
  return (
    <Field
      label="New password"
      hint={`At least ${MIN_PASSWORD_LENGTH} characters.`}
    >
      <Input
        type="password"
        name="new-password"
        autoComplete="new-password"
        required
        minLength={MIN_PASSWORD_LENGTH}
        maxLength={MAX_PASSWORD_LENGTH}
        value={value}
        onChange={(event) => onChange(event.target.value)}
      />
    </Field>
  );
}

export function FormError({ error }: { error: Error | null }) {
  return (
    error && (
      <p role="alert" className="text-sm text-danger">
        {error.message}
      </p>
    )
  );
}

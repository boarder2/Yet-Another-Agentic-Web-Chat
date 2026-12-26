'use client';

import { useState } from 'react';
import { LogOut } from 'lucide-react';
import { toast } from 'sonner';
import SettingsSection from '../components/SettingsSection';
import SetPasswordForm, {
  FormError,
  NewPasswordField,
} from '@/components/auth/SetPasswordForm';
import { useSettingsModal } from '@/components/settings/SettingsModalProvider';
import { Button } from '@/components/ui/Button';
import { Field } from '@/components/ui/Field';
import { Input } from '@/components/ui/Input';
import { ListLoading } from '@/components/ui/List';
import Modal from '@/components/ui/Modal';
import {
  useChangePassword,
  useRemovePassword,
  useSession,
  useSignOut,
} from '@/lib/hooks/api/useSession';

export default function SecuritySection() {
  const { data: session } = useSession();
  const signOut = useSignOut();
  const { closeSettings } = useSettingsModal();

  return (
    <SettingsSection
      title="Security"
      headerAction={
        session?.passwordSet && (
          <Button
            size="sm"
            icon={LogOut}
            loading={signOut.isPending}
            onClick={() =>
              signOut.mutate(undefined, {
                onSuccess: closeSettings,
                onError: (error) => toast.error(error.message),
              })
            }
          >
            Sign out
          </Button>
        )
      }
    >
      {!session ? (
        <ListLoading layout="compact" size={20} />
      ) : session.passwordSet ? (
        <PasswordSettings />
      ) : (
        <>
          <p className="text-sm text-fg-muted">
            Anyone who can reach this server can use YAAWC. Set a password to
            require signing in. The encryption passphrase proves you run this
            server.
          </p>
          <SetPasswordForm submitLabel="Set password" />
        </>
      )}
    </SettingsSection>
  );
}

function PasswordSettings() {
  const [currentPassword, setCurrentPassword] = useState('');
  const [password, setPassword] = useState('');
  const [removing, setRemoving] = useState(false);
  const change = useChangePassword();

  return (
    <>
      <p className="text-sm text-fg-muted">
        A password is required to sign in. If you forget it, reset it from the
        sign-in page with the encryption passphrase, found in{' '}
        <code className="font-mono">config.toml</code> or the{' '}
        <code className="font-mono">ENCRYPTION_PASSPHRASE</code> environment
        variable.
      </p>
      <form
        className="flex flex-col gap-4"
        onSubmit={(event) => {
          event.preventDefault();
          change.mutate(
            { currentPassword, password },
            {
              onSuccess: () => {
                setCurrentPassword('');
                setPassword('');
                toast.success(
                  'Password changed. Other devices are signed out.',
                );
              },
            },
          );
        }}
      >
        <CurrentPasswordField
          value={currentPassword}
          onChange={setCurrentPassword}
        />
        <NewPasswordField value={password} onChange={setPassword} />
        <FormError error={change.error} />
        <div className="flex flex-wrap gap-2">
          <Button type="submit" variant="primary" loading={change.isPending}>
            Change password
          </Button>
          <Button variant="dangerSoft" onClick={() => setRemoving(true)}>
            Turn off password
          </Button>
        </div>
      </form>
      {removing && <RemovePasswordModal onClose={() => setRemoving(false)} />}
    </>
  );
}

const REMOVE_FORM_ID = 'remove-password';

function RemovePasswordModal({ onClose }: { onClose: () => void }) {
  const [currentPassword, setCurrentPassword] = useState('');
  const remove = useRemovePassword();

  return (
    <Modal
      open
      onClose={onClose}
      size="sm"
      title="Turn off password"
      footer={
        <>
          <Button variant="ghost" onClick={onClose}>
            Cancel
          </Button>
          <Button
            type="submit"
            form={REMOVE_FORM_ID}
            variant="danger"
            loading={remove.isPending}
          >
            Turn off
          </Button>
        </>
      }
    >
      <form
        id={REMOVE_FORM_ID}
        className="flex flex-col gap-4"
        onSubmit={(event) => {
          event.preventDefault();
          remove.mutate({ currentPassword });
        }}
      >
        <p className="text-sm text-fg-muted">
          Anyone who can reach this server will be able to use YAAWC.
        </p>
        <CurrentPasswordField
          value={currentPassword}
          onChange={setCurrentPassword}
        />
        <FormError error={remove.error} />
      </form>
    </Modal>
  );
}

function CurrentPasswordField({
  value,
  onChange,
}: {
  value: string;
  onChange: (value: string) => void;
}) {
  return (
    <Field label="Current password">
      <Input
        type="password"
        name="current-password"
        autoComplete="current-password"
        required
        value={value}
        onChange={(event) => onChange(event.target.value)}
      />
    </Field>
  );
}

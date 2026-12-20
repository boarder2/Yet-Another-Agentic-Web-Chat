'use client';

import Link from 'next/link';
import { Download } from 'lucide-react';
import SettingsSection from '../components/SettingsSection';
import { buttonClasses } from '@/components/ui/Button';
import { ListLoading } from '@/components/ui/List';
import { useExtensionRelease } from '@/lib/hooks/api/useExtensionRelease';

const DOCS_HREF = '/docs/capabilities/browser-extension';

export default function BrowserExtensionSection() {
  const { data, isLoading } = useExtensionRelease();
  const version = data?.version;

  return (
    <SettingsSection title="Browser Extension">
      <p className="text-sm text-fg-muted">
        A Firefox sidebar for chatting with YAAWC about the page you are on.{' '}
        <Link href={DOCS_HREF} className="text-accent hover:underline">
          How it works
        </Link>
      </p>
      {isLoading ? (
        <ListLoading layout="compact" size={20} />
      ) : version ? (
        <div className="flex flex-col items-start gap-2">
          <a
            href={`/api/browser-extension/releases/yaawc-${version}.xpi`}
            className={buttonClasses('primary')}
          >
            <Download size={16} />
            Install for Firefox (v{version})
          </a>
          <p className="text-xs text-fg-muted">
            Open this page in Firefox 128 or later. Installed copies update
            automatically. After installing, set the YAAWC address in the
            extension&apos;s options.
          </p>
        </div>
      ) : (
        <p className="text-sm text-fg-muted">
          This server has no signed build to install.{' '}
          <Link href={DOCS_HREF} className="text-accent hover:underline">
            Release one
          </Link>
        </p>
      )}
    </SettingsSection>
  );
}

'use client';

import {
  Play,
  Save,
  ChevronDown,
  ChevronRight,
  Copy,
  Undo2,
} from 'lucide-react';
import { useCallback, useEffect, useMemo, useState } from 'react';
import dynamic from 'next/dynamic';
import { toast } from 'sonner';
import WidgetContent from '@/components/dashboard/WidgetContent';
import { Button } from '@/components/ui/Button';
import { IconButton } from '@/components/ui/IconButton';
import { Field } from '@/components/ui/Field';
import { Input } from '@/components/ui/Input';
import Modal from '@/components/ui/Modal';
import ConfirmModal from '@/components/ui/ConfirmModal';
import Select from '@/components/ui/Select';
import SourceListEditor from '@/components/dashboard/SourceListEditor';
import WidgetChatPanel from '@/components/dashboard/WidgetChatPanel';
import { CodeWidgetConfig } from '@/lib/types/widget';
import { CodeWidgetProcessResponse } from '@/lib/types/api';
import { WidgetBuilderState } from '@/lib/tools/agents/widgetBuilderTools';
import { CODE_WIDGET_TEMPLATE } from '@/lib/widgets/codeWidgetTemplate';
import { resolveWidgetTheme } from '@/lib/widgets/widgetTheme';
import {
  hasAcceptedWarning,
  acceptWarning,
} from '@/components/CodeExecutionWarning';
import { clientFetch } from '@/lib/api/client';

const CodeEditor = dynamic(() => import('@/components/dashboard/CodeEditor'), {
  ssr: false,
  loading: () => (
    <div className="h-80 border border-surface-2 rounded-control bg-bg" />
  ),
});

interface CodeWidgetConfigModalProps {
  isOpen: boolean;
  onClose: () => void;
  /** Closes the modal once saved; it stays open otherwise. */
  onSave: (config: CodeWidgetConfig) => void;
  isSaving: boolean;
  editingWidget?: CodeWidgetConfig | null;
  /** Seed code for the convert-from-LLM flow. */
  seedCode?: string;
}

const defaultConfig = (): CodeWidgetConfig => ({
  widgetType: 'code',
  title: '',
  sources: [],
  code: CODE_WIDGET_TEMPLATE,
  refreshFrequency: 60,
  refreshUnit: 'minutes',
});

const CodeWidgetConfigModal = ({
  isOpen,
  onClose,
  onSave,
  isSaving,
  editingWidget,
  seedCode,
}: CodeWidgetConfigModalProps) => {
  const [config, setConfig] = useState<CodeWidgetConfig>(defaultConfig);
  const [initialJson, setInitialJson] = useState('');
  const [errors, setErrors] = useState<{ title?: string; code?: string }>({});
  const [preview, setPreview] = useState<CodeWidgetProcessResponse | null>(
    null,
  );
  const [isPreviewLoading, setIsPreviewLoading] = useState(false);
  const [showHelp, setShowHelp] = useState(false);
  const [warningAccepted, setWarningAccepted] = useState(true);
  const [leftTab, setLeftTab] = useState<'editor' | 'chat'>('editor');
  // Working-state revision stamp — proposals computed against an older revision
  // are stale once the user manually edits. Multi-level undo for auto-accept.
  const [revision, setRevision] = useState(0);
  const [autoAccept, setAutoAccept] = useState(false);
  const [undoStack, setUndoStack] = useState<CodeWidgetConfig[]>([]);
  const [confirmDiscardOpen, setConfirmDiscardOpen] = useState(false);

  /* eslint-disable react-hooks/set-state-in-effect */
  useEffect(() => {
    if (!isOpen) return;
    setErrors({});
    setPreview(null);
    setLeftTab('editor');
    setRevision(0);
    setAutoAccept(false);
    setUndoStack([]);
    setConfirmDiscardOpen(false);
    setWarningAccepted(hasAcceptedWarning());
    const next: CodeWidgetConfig = editingWidget
      ? { ...editingWidget, widgetType: 'code' }
      : { ...defaultConfig(), code: seedCode ?? CODE_WIDGET_TEMPLATE };
    setConfig(next);
    setInitialJson(JSON.stringify(next));
  }, [isOpen, editingWidget, seedCode]);
  /* eslint-enable react-hooks/set-state-in-effect */

  const isDirty = useMemo(
    () => JSON.stringify(config) !== initialJson,
    [config, initialJson],
  );

  const handleClose = useCallback(() => {
    if (isDirty) {
      setConfirmDiscardOpen(true);
      return;
    }
    onClose();
  }, [isDirty, onClose]);

  const handleSave = () => {
    const nextErrors: { title?: string; code?: string } = {};
    if (!config.title.trim()) nextErrors.title = 'Title is required.';
    if (!config.code.trim()) nextErrors.code = 'Code is required.';
    if (nextErrors.title || nextErrors.code) {
      setErrors(nextErrors);
      // Errors render inline in the editor tab — surface them if the user is on
      // the assistant tab, where they'd otherwise see Save silently no-op.
      setLeftTab('editor');
      toast.error('Fix the highlighted fields before saving.');
      return;
    }
    onSave({
      ...config,
      sources: config.sources.filter((s) => s.url.trim()),
    });
  };

  const runPreviewWith = useCallback(
    async (cfg: CodeWidgetConfig): Promise<CodeWidgetProcessResponse> => {
      setIsPreviewLoading(true);
      try {
        const res = await clientFetch('/api/dashboard/process-code-widget', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            code: cfg.code,
            sources: cfg.sources.filter((s) => s.url.trim()),
            theme: resolveWidgetTheme(),
          }),
        });
        const data: CodeWidgetProcessResponse = await res.json();
        setPreview(data);
        return data;
      } catch (e) {
        const data: CodeWidgetProcessResponse = {
          success: false,
          content: '',
          charts: {},
          logs: {
            stdout: '',
            stderr: '',
            exitCode: 0,
            timedOut: false,
            oomKilled: false,
          },
          error: e instanceof Error ? e.message : 'Network error',
          sourcesFetched: 0,
          totalSources: 0,
        };
        setPreview(data);
        return data;
      } finally {
        setIsPreviewLoading(false);
      }
    },
    [],
  );

  const runPreview = () => runPreviewWith(config);

  // Bump the revision stamp on manual edits so in-flight proposals go stale,
  // and disable auto-accept the moment the user hand-edits the code.
  const onCodeEdit = (code: string) => {
    setConfig((p) => ({ ...p, code }));
    if (code.trim()) setErrors((p) => ({ ...p, code: undefined }));
    setRevision((r) => r + 1);
    setAutoAccept(false);
  };
  const markRevision = () => setRevision((r) => r + 1);

  // Apply an accepted proposal to the working copy, then auto-Preview. Returns
  // the preview error (if any) so the chat panel can feed it back to the agent.
  const handleAcceptProposal = useCallback(
    async (proposed: WidgetBuilderState): Promise<{ error?: string }> => {
      const next: CodeWidgetConfig = {
        ...config,
        title: proposed.title,
        sources: proposed.sources,
        code: proposed.code,
      };
      setUndoStack((s) => [...s, config]);
      setConfig(next);
      setErrors((p) => ({
        title: next.title.trim() ? undefined : p.title,
        code: next.code.trim() ? undefined : p.code,
      }));
      // NOTE: do NOT bump the revision here. The revision stamp exists to catch
      // USER manual edits mid-proposal (the clobber race); the agent's own
      // sequential proposals within a turn all share one base revision, so
      // bumping on apply would make every proposal after the first go stale and
      // be dropped. Proposals carry the full resulting state, so applying them
      // in order is always safe.
      const result = await runPreviewWith(next);
      return { error: result.success ? undefined : result.error };
    },
    [config, runPreviewWith],
  );

  const undo = () => {
    setUndoStack((s) => {
      if (s.length === 0) return s;
      const prev = s[s.length - 1];
      setConfig(prev);
      setRevision((r) => r + 1);
      return s.slice(0, -1);
    });
  };

  const widgetState: WidgetBuilderState = {
    title: config.title,
    sources: config.sources,
    code: config.code,
  };
  const lastError =
    preview && !preview.success
      ? `${preview.error ?? ''}\n${preview.logs.stderr ?? ''}`.trim()
      : null;

  if (isOpen && !warningAccepted) {
    return (
      <Modal
        open={isOpen}
        onClose={onClose}
        title="Run your own JavaScript?"
        footer={
          <>
            <Button onClick={onClose}>Cancel</Button>
            <Button
              variant="primary"
              onClick={() => {
                acceptWarning();
                setWarningAccepted(true);
              }}
            >
              I understand — continue
            </Button>
          </>
        }
      >
        <p className="text-sm text-fg-muted">
          A code widget runs the JavaScript you write inside the sandboxed
          Docker runtime on <strong>every refresh</strong>. Source data is
          fetched server-side and passed to your code. The sandbox has no
          network access and is destroyed after each run, but you are
          responsible for the code you author.
        </p>
      </Modal>
    );
  }

  return (
    <Modal
      open={isOpen}
      onClose={handleClose}
      size="full"
      bodyClassName="overflow-hidden p-5"
      title={
        <>
          {editingWidget ? 'Edit Code Widget' : 'Create Code Widget'}
          {isDirty && (
            <span className="text-xs font-normal text-warning">
              • Unsaved changes
            </span>
          )}
        </>
      }
      footer={
        <>
          <Button size="lg" onClick={handleClose}>
            Cancel
          </Button>
          <Button
            variant="primary"
            size="lg"
            icon={Save}
            loading={isSaving}
            onClick={handleSave}
          >
            {editingWidget ? 'Save to apply' : 'Create Widget'}
          </Button>
        </>
      }
    >
      <div className="h-full grid grid-cols-1 lg:grid-cols-2 gap-6 overflow-hidden">
        {/* Left — Editor / Chat tabs */}
        <div className="flex flex-col min-h-0">
          <div className="shrink-0 flex items-center justify-between border-b border-surface-2 mb-3">
            <div className="flex gap-1">
              {(['editor', 'chat'] as const).map((tab) => (
                <button
                  key={tab}
                  type="button"
                  onClick={() => setLeftTab(tab)}
                  className={`flex items-center gap-1.5 px-3 py-2 text-sm capitalize border border-transparent border-b-2 -mb-px focus-border-neutral ${
                    leftTab === tab
                      ? 'border-accent text-fg'
                      : 'border-transparent text-fg-muted hover:text-fg'
                  }`}
                >
                  {tab === 'chat' ? 'Assistant' : 'Editor'}
                  {tab === 'editor' && (errors.title || errors.code) && (
                    <span
                      className="h-1.5 w-1.5 rounded-pill bg-danger"
                      aria-label="Has validation errors"
                    />
                  )}
                </button>
              ))}
            </div>
            {undoStack.length > 0 && (
              <Button variant="ghost" size="sm" icon={Undo2} onClick={undo}>
                Undo
              </Button>
            )}
          </div>

          <div className={leftTab === 'chat' ? 'flex-1 min-h-0' : 'hidden'}>
            <WidgetChatPanel
              getState={() => widgetState}
              revision={revision}
              lastError={lastError}
              autoAccept={autoAccept}
              onToggleAutoAccept={setAutoAccept}
              onAccept={handleAcceptProposal}
            />
          </div>

          <div
            className={
              leftTab === 'editor'
                ? 'flex-1 min-h-0 overflow-y-auto space-y-4 pr-2'
                : 'hidden'
            }
          >
            <Field label="Widget Title" error={errors.title}>
              <Input
                type="text"
                value={config.title}
                onChange={(e) => {
                  setConfig((p) => ({ ...p, title: e.target.value }));
                  if (e.target.value.trim())
                    setErrors((p) => ({ ...p, title: undefined }));
                  markRevision();
                }}
                placeholder="Enter widget title..."
              />
            </Field>

            <Field
              grouped
              label={
                <>
                  Sources{' '}
                  <span className="text-fg-subtle font-normal">(optional)</span>
                </>
              }
            >
              <SourceListEditor
                sources={config.sources}
                onChange={(sources) => {
                  setConfig((p) => ({ ...p, sources }));
                  markRevision();
                }}
              />
            </Field>

            <Field grouped label="Refresh Frequency">
              <div className="flex gap-2">
                <Input
                  type="number"
                  aria-label="Refresh frequency"
                  min="1"
                  value={config.refreshFrequency}
                  onChange={(e) =>
                    setConfig((p) => ({
                      ...p,
                      refreshFrequency: parseInt(e.target.value) || 1,
                    }))
                  }
                />
                <Select
                  aria-label="Refresh unit"
                  value={config.refreshUnit}
                  onChange={(e) =>
                    setConfig((p) => ({
                      ...p,
                      refreshUnit: e.target.value as 'minutes' | 'hours',
                    }))
                  }
                >
                  <option value="minutes">Minutes</option>
                  <option value="hours">Hours</option>
                </Select>
              </div>
            </Field>

            <Field grouped label="Code" error={errors.code}>
              <CodeEditor
                value={config.code}
                onChange={onCodeEdit}
                height="48vh"
                ariaLabel="Code"
              />
            </Field>

            <RuntimeHelp
              open={showHelp}
              onToggle={() => setShowHelp((v) => !v)}
            />
          </div>
        </div>

        {/* Right — preview (always visible) */}
        <div className="flex flex-col min-h-0 space-y-3">
          <div className="shrink-0 flex items-center justify-between">
            <h4 className="text-sm font-medium text-fg">
              Preview{' '}
              <span className="text-fg-subtle font-normal">— not saved</span>
            </h4>
            <Button
              variant="primary"
              icon={Play}
              loading={isPreviewLoading}
              onClick={runPreview}
            >
              {isPreviewLoading ? 'Running…' : 'Run Preview'}
            </Button>
          </div>

          <div className="flex-1 min-h-0 p-4 border border-surface-2 rounded-control bg-surface overflow-y-auto">
            {preview?.success ? (
              <WidgetContent
                content={preview.content}
                charts={preview.charts}
                className="max-w-full"
              />
            ) : (
              <div className="text-sm text-fg-muted italic">
                Click &quot;Run Preview&quot; to test your code.
              </div>
            )}
          </div>

          <div className="shrink-0 max-h-44 overflow-y-auto space-y-2">
            {preview && !preview.success && <PreviewError preview={preview} />}
            {preview?.warnings?.map((w, i) => (
              <p key={i} className="text-xs text-warning">
                ⚠ {w}
              </p>
            ))}
            {preview && (preview.logs.stdout || preview.logs.stderr) && (
              <details className="text-xs">
                <summary className="cursor-pointer border border-transparent rounded-control text-fg-muted focus-border-neutral">
                  Logs
                </summary>
                <pre className="mt-1 p-2 bg-bg rounded-control overflow-x-auto whitespace-pre-wrap text-fg">
                  {preview.logs.stderr || preview.logs.stdout}
                </pre>
              </details>
            )}
          </div>
        </div>
      </div>
      <ConfirmModal
        open={confirmDiscardOpen}
        onClose={() => setConfirmDiscardOpen(false)}
        title="Discard unsaved changes?"
        body={<p>Discard unsaved changes?</p>}
        confirmLabel="Discard"
        onConfirm={() => {
          setConfirmDiscardOpen(false);
          onClose();
        }}
      />
    </Modal>
  );
};

const PreviewError = ({ preview }: { preview: CodeWidgetProcessResponse }) => {
  const copy = () =>
    navigator.clipboard
      .writeText(`${preview.error}\n\n${preview.logs.stderr}`)
      .then(() => toast.success('Error copied'));
  return (
    <div className="p-3 bg-danger-soft rounded-control border border-danger space-y-2">
      <div className="flex items-center justify-between">
        <p className="text-sm font-medium text-danger">{preview.error}</p>
        <IconButton
          icon={Copy}
          label="Copy error"
          tone="danger"
          onClick={copy}
        />
      </div>
      {preview.logs.stderr && (
        <pre className="text-xs text-danger/90 overflow-x-auto whitespace-pre-wrap">
          {preview.logs.stderr}
        </pre>
      )}
    </div>
  );
};

const RuntimeHelp = ({
  open,
  onToggle,
}: {
  open: boolean;
  onToggle: () => void;
}) => (
  <div className="border border-surface-2 rounded-control">
    <button
      type="button"
      onClick={onToggle}
      className="w-full border border-transparent px-3 py-2 flex items-center gap-2 text-sm text-fg-muted hover:bg-surface-2 focus-border-neutral"
    >
      {open ? <ChevronDown size={14} /> : <ChevronRight size={14} />}
      Runtime &amp; API
    </button>
    {open && (
      <div className="px-3 pb-3 text-xs text-fg-muted space-y-2">
        <p>
          Define{' '}
          <code>
            async function render(&#123; sources, now, location, theme &#125;)
          </code>{' '}
          and return a markdown string.
        </p>
        <ul className="list-disc pl-4 space-y-1">
          <li>
            <code>sources[i]</code>:{' '}
            <code>&#123; url, type, content, error, ok, truncated &#125;</code>.{' '}
            <code>content</code> is a raw string.
          </li>
          <li>
            JSON API: <code>JSON.parse(sources[0].content)</code>.
          </li>
          <li>
            Web Page: <code>sources[0].content</code> is extracted page text.
          </li>
          <li>
            <code>chart(spec)</code> accepts simplified bar, line, area, or pie
            input: Cartesian charts require a title, unique <code>labels</code>,
            and aligned numeric <code>series</code>; pie charts require a title
            and non-negative <code>slices</code> with a positive total. It
            returns a <code>&lt;Chart id=&quot;cN&quot;/&gt;</code> placeholder
            — embed it where the chart should appear.
          </li>
          <li>
            Titles and displayed labels are trimmed and unique. Limits are 100
            labels, 15 series, and 20 pie slices; optional colors must be valid
            CSS colors. Canonical <code>data</code>/<code>xKey</code> chart
            source is not accepted.
          </li>
          <li>
            <code>now</code>: <code>&#123; iso, utcIso, localIso &#125;</code>;{' '}
            <code>location</code>: string | null.
          </li>
          <li>
            <code>theme.colors</code>: resolved theme colors (
            <code>background</code>, <code>foreground</code>,{' '}
            <code>surface</code>, <code>accent</code>, …) — use them in inline
            styles or chart <code>color</code> fields so the widget matches the
            theme.
          </li>
          <li>
            Unavailable: <code>require</code>, <code>import</code>,{' '}
            <code>fetch</code>, <code>fs</code>, <code>process</code>, network,
            timers. ~30s / 128MB limits.
          </li>
        </ul>
      </div>
    )}
  </div>
);

export default CodeWidgetConfigModal;

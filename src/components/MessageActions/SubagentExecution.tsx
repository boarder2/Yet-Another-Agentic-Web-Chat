import React, { useState } from 'react';
import {
  ChevronDown,
  ChevronRight,
  CheckCircle,
  XCircle,
  LoaderCircle,
  Bot,
  Search,
  FileText,
  Globe,
} from 'lucide-react';
import { decodeHtmlEntities } from '@/lib/utils/html';
import { Card } from '@/components/ui/Card';
import { type MarkdownToJSX } from 'markdown-to-jsx';
import FormulaMarkdown from '@/components/FormulaMarkdown';
import { cn } from '@/lib/utils';
import { ToolCall } from './ToolCall';
import type { ToolCallPayload } from '@/lib/widgets/envelope';
import {
  describeSubagentActivity,
  summarizeSubagentProgress,
} from '@/lib/widgets/subagentActivity';

/**
 * Strip think-tag content from text, handling both properly paired
 * <think>...</think> and orphaned </think> (no opening tag) patterns.
 */
const stripThinkContent = (text: string): string => {
  // Remove properly paired <think>...</think>
  let result = text.replace(/<think[^>]*>[\s\S]*?<\/think>/g, '');
  // Remove orphaned </think> and text preceding them
  if (result.includes('</think>')) {
    result = result.replace(
      /(^|<\/[a-zA-Z][a-zA-Z0-9]*\s*>)[\s\S]*?<\/think>/g,
      '$1',
    );
  }
  return result.trim();
};

interface SubagentExecutionProps {
  id?: string;
  name?: string;
  title?: string;
  task?: string;
  status?: string; // running | success | error
  summary?: string;
  error?: string;
  responseText?: string; // Accumulated response tokens
  toolCalls?: ToolCallPayload[]; // Nested tool calls (current fenced widgets)
  children?: React.ReactNode; // Nested ToolCall markup (legacy tag markup only)
}

// Markdown options for subagent responses
const responseMarkdownOptions: MarkdownToJSX.Options = {
  overrides: {
    code: {
      component: ({ className, children }) => {
        if (className) {
          // Fenced code block
          return (
            <pre className="bg-surface-2 rounded-control p-2 overflow-x-auto my-2">
              <code className={className}>{children}</code>
            </pre>
          );
        }
        // Inline code
        return (
          <code className="px-1.5 py-0.5 rounded-control bg-surface-2 font-mono text-sm">
            {children}
          </code>
        );
      },
    },
    pre: {
      component: ({ children }) => children,
    },
    a: {
      component: (props) => (
        <a
          {...props}
          target="_blank"
          rel="noopener noreferrer"
          className="text-accent hover:underline"
        />
      ),
    },
    // Security: prevent rendering of potentially dangerous elements
    iframe: () => null,
    script: () => null,
    object: () => null,
    style: () => null,
  },
};

/**
 * SubagentExecution component displays the status and results of a subagent execution
 * with expandable nested content showing tool calls and other activities
 */
export const SubagentExecution: React.FC<SubagentExecutionProps> = ({
  id: _id,
  name,
  title,
  task,
  status = 'running',
  summary,
  error,
  responseText,
  toolCalls,
  children,
}) => {
  const [expanded, setExpanded] = useState(false);
  const [responseExpanded, setResponseExpanded] = useState(false);

  // Current fenced widgets carry nested tool calls as a typed array; legacy
  // tag markup carries them as ToolCall markup in children.
  const hasActivity = toolCalls
    ? toolCalls.length > 0
    : children && React.Children.count(children) > 0;
  const decodedResponse = responseText ? decodeHtmlEntities(responseText) : '';
  const decodedSummary = summary ? decodeHtmlEntities(summary) : '';

  // Unified response content: prefer summary (final) over responseText (streaming)
  // Strip think-tag content so thinking text doesn't leak into the subagent response panel
  const responseContent = stripThinkContent(decodedSummary || decodedResponse);

  // Legacy tag markup has no typed tool calls, so it gets no live preview.
  const progress = toolCalls ? summarizeSubagentProgress(toolCalls) : '';
  const activity =
    !expanded && status === 'running' && toolCalls
      ? describeSubagentActivity(toolCalls)
      : '';
  const failure =
    !expanded && status === 'error' && error ? decodeHtmlEntities(error) : '';
  // A titled card swaps its task line for the preview, keeping its height.
  const showTask = task && !(title && (activity || failure));

  const getStatusIcon = () => {
    switch (status) {
      case 'running':
        return <LoaderCircle size={16} className="animate-spin text-accent" />;
      case 'success':
        return <CheckCircle size={16} className="text-success" />;
      case 'error':
        return <XCircle size={16} className="text-danger" />;
      default:
        return <LoaderCircle size={16} className="animate-spin text-accent" />;
    }
  };

  const getSubagentIcon = (subagentName: string) => {
    switch (subagentName) {
      case 'Deep Research':
        return <Search size={16} className="shrink-0 text-accent" />;
      case 'File Analyzer':
        return <FileText size={16} className="text-success" />;
      case 'Content Synthesizer':
        return <Globe size={16} className="text-accent" />;
      default:
        return <Bot size={16} className="text-fg-muted" />;
    }
  };

  return (
    <Card data-execution className="my-3 overflow-hidden">
      {/* Main header - always visible */}
      <button
        type="button"
        onClick={() => setExpanded(!expanded)}
        className="w-full border border-transparent px-4 py-3 flex items-center gap-3 hover:bg-surface-2/50 transition-colors duration-150 focus-border-neutral"
      >
        {/* Status icon */}
        <div className="shrink-0">{getStatusIcon()}</div>

        {/* Subagent info */}
        <div className="flex-1 text-left min-w-0">
          <div className="flex items-center gap-2">
            {name && getSubagentIcon(name)}
            <span className="font-semibold text-sm truncate">
              <span className={cn(title && 'max-sm:hidden')}>
                {name || 'Subagent'}
                {title && ': '}
              </span>
              {title}
            </span>
            {progress && (
              <span className="ml-auto shrink-0 text-xs text-fg-subtle max-sm:hidden">
                {progress}
              </span>
            )}
          </div>
          {showTask && (
            <div
              className={cn(
                'text-xs text-fg-muted mt-1',
                !expanded && 'truncate',
              )}
            >
              {decodeHtmlEntities(task)}
            </div>
          )}
          {(activity || failure) && (
            <div
              data-subagent-preview
              className={cn(
                'text-xs mt-1 truncate',
                failure ? 'text-danger' : 'text-fg',
              )}
            >
              {activity || failure}
            </div>
          )}
        </div>

        {/* Expand icon */}
        <div className="shrink-0">
          <ChevronRight
            size={16}
            className={`text-fg-muted transition-transform duration-150 ${expanded ? 'rotate-90' : ''}`}
          />
        </div>
      </button>

      {/* Expandable content */}
      {expanded && (
        <div className="px-4 pb-3 pt-1 border-t border-surface-2 space-y-3 max-h-[33vh] overflow-y-auto">
          {/* Show tool calls - always visible when present */}
          {hasActivity && (
            <div className="space-y-2">
              <div className="text-xs font-semibold text-fg-muted uppercase tracking-wide">
                Activity
              </div>
              <div className="space-y-1">
                {toolCalls
                  ? toolCalls.map((tc) => <ToolCall key={tc.id} {...tc} />)
                  : children}
              </div>
            </div>
          )}

          {/* Unified response display - shows streaming response or final summary */}
          {responseContent && responseContent.trim() && (
            <div className="space-y-2">
              <button
                type="button"
                onClick={(e) => {
                  e.stopPropagation();
                  setResponseExpanded(!responseExpanded);
                }}
                className="flex items-center gap-2 border border-transparent text-xs font-semibold text-fg-muted uppercase tracking-wide hover:text-fg/90 transition-colors duration-150 focus-border-neutral"
              >
                {responseExpanded ? (
                  <ChevronDown size={12} />
                ) : (
                  <ChevronRight size={12} />
                )}
                Response
              </button>
              {responseExpanded && (
                <div
                  className={cn(
                    'prose prose-sm prose-invert dark:prose-invert max-w-none',
                    'prose-p:leading-relaxed prose-p:my-2',
                    'prose-headings:font-semibold prose-h1:text-lg prose-h2:text-base prose-h3:text-sm',
                    'prose-ul:my-2 prose-ol:my-2 prose-li:my-1',
                    'prose-strong:font-bold prose-em:italic',
                    'prose-code:bg-surface-2 prose-code:px-1 prose-code:py-0.5 prose-code:rounded-control',
                    'prose-a:text-accent prose-a:no-underline hover:prose-a:underline',
                    'wrap-break-word',
                  )}
                >
                  <FormulaMarkdown options={responseMarkdownOptions}>
                    {responseContent}
                  </FormulaMarkdown>
                </div>
              )}
            </div>
          )}

          {/* Show error if error status */}
          {status === 'error' && error && (
            <div>
              <div className="text-xs font-semibold text-danger uppercase tracking-wide mb-1">
                Error
              </div>
              <div className="text-xs text-danger font-mono whitespace-pre-wrap">
                {decodeHtmlEntities(error)}
              </div>
            </div>
          )}

          {/* Show "no activity" if running with no nested data or response */}
          {status === 'running' && !hasActivity && !responseContent && (
            <div className="text-xs text-fg-muted italic">Starting...</div>
          )}
        </div>
      )}
    </Card>
  );
};

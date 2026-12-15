import type { ReactNode } from 'react';

export type DiffLine =
  | { type: 'context'; text: string; lineNo: number }
  | { type: 'removed'; text: string; lineNo: number }
  | { type: 'added'; text: string; newLineNo: number };

// Cap the LCS table size; beyond this we fall back to a plain
// all-removed/all-added rendering rather than risk a huge O(n*m) allocation.
const MAX_DIFF_CELLS = 4_000_000;

/** Line diff of two texts. */
export function computeDiff(oldStr: string, newStr: string): DiffLine[] {
  const a = oldStr.split('\n');
  const b = newStr.split('\n');
  const n = a.length;
  const m = b.length;
  const lines: DiffLine[] = [];

  if ((n + 1) * (m + 1) > MAX_DIFF_CELLS) {
    for (let i = 0; i < n; i++)
      lines.push({ type: 'removed', text: a[i], lineNo: i + 1 });
    for (let j = 0; j < m; j++)
      lines.push({ type: 'added', text: b[j], newLineNo: j + 1 });
    return lines;
  }

  // Longest-common-subsequence table over lines, then backtrack to emit
  // context / removed / added rows.
  const dp: number[][] = Array.from({ length: n + 1 }, () =>
    new Array(m + 1).fill(0),
  );
  for (let i = n - 1; i >= 0; i--) {
    for (let j = m - 1; j >= 0; j--) {
      dp[i][j] =
        a[i] === b[j]
          ? dp[i + 1][j + 1] + 1
          : Math.max(dp[i + 1][j], dp[i][j + 1]);
    }
  }

  let i = 0;
  let j = 0;
  while (i < n && j < m) {
    if (a[i] === b[j]) {
      lines.push({ type: 'context', text: a[i], lineNo: i + 1 });
      i++;
      j++;
    } else if (dp[i + 1][j] >= dp[i][j + 1]) {
      lines.push({ type: 'removed', text: a[i], lineNo: i + 1 });
      i++;
    } else {
      lines.push({ type: 'added', text: b[j], newLineNo: j + 1 });
      j++;
    }
  }
  while (i < n) lines.push({ type: 'removed', text: a[i], lineNo: i++ + 1 });
  while (j < m) lines.push({ type: 'added', text: b[j], newLineNo: j++ + 1 });
  return lines;
}

export function DiffTable({
  lines,
  banner,
}: {
  lines: readonly DiffLine[];
  banner?: ReactNode;
}) {
  return (
    <div className="font-mono text-xs overflow-x-auto">
      {banner && (
        <div className="px-3 py-1 text-fg-subtle bg-surface-2/30 border-b border-surface-2 italic">
          {banner}
        </div>
      )}
      <table className="w-full border-collapse">
        <tbody>
          {lines.map((line, idx) => (
            <tr
              key={idx}
              className={
                line.type === 'removed'
                  ? 'bg-danger-soft'
                  : line.type === 'added'
                    ? 'bg-success-soft'
                    : ''
              }
            >
              <td className="select-none w-10 px-2 py-0.5 text-right text-fg-subtle border-r border-surface-2 align-top">
                {line.type === 'removed'
                  ? line.lineNo
                  : line.type === 'added'
                    ? line.newLineNo
                    : line.lineNo}
              </td>
              <td className="px-2 py-0.5 whitespace-pre-wrap break-all">
                <span
                  className={
                    line.type === 'removed'
                      ? 'text-danger'
                      : line.type === 'added'
                        ? 'text-success'
                        : 'text-fg-muted'
                  }
                >
                  {line.type === 'removed'
                    ? '−'
                    : line.type === 'added'
                      ? '+'
                      : ' '}
                </span>{' '}
                <span className="text-fg">{line.text}</span>
              </td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

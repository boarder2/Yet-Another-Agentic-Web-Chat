import { Document } from '@langchain/core/documents';
import MessageSource from './MessageSource';
import { groupSources } from '@/lib/utils/sources';

const MessageSources = ({
  answer,
  sources,
}: {
  answer: string;
  sources: Document[];
}) => {
  return (
    <div className="flex flex-col space-y-6">
      {groupSources(answer, sources).map((group) => (
        <section
          key={group.label}
          aria-label={group.label}
          className="flex flex-col space-y-3"
        >
          <p className="text-sm font-medium text-fg-muted">
            {group.label}{' '}
            <span className="text-xs text-fg-subtle">
              {group.sources.length}
            </span>
          </p>
          {group.sources.map(({ source, number }, i) => (
            <MessageSource key={i} source={source} number={number} />
          ))}
        </section>
      ))}
    </div>
  );
};

export default MessageSources;

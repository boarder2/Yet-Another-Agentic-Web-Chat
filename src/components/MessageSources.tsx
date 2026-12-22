import { Document } from '@langchain/core/documents';
import MessageSource from './MessageSource';
import { sourceNumber } from '@/lib/utils/citations';

const MessageSources = ({ sources }: { sources: Document[] }) => {
  return (
    <div className="flex flex-col space-y-3">
      {sources.map((source, i) => (
        <MessageSource
          key={i}
          source={source}
          number={sourceNumber(source, i)}
        />
      ))}
    </div>
  );
};

export default MessageSources;

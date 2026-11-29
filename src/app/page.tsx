import NewChatWindow from '@/components/NewChatWindow';
import { Metadata } from 'next';
import { Suspense } from 'react';

const TAB_TITLE = 'Chat - YAAWC';

export const metadata: Metadata = {
  title: TAB_TITLE,
  description: 'Chat with the internet, chat with YAAWC.',
};

const Home = () => {
  return (
    <div>
      <Suspense>
        <NewChatWindow rootPath="/" tabTitle={TAB_TITLE} />
      </Suspense>
    </div>
  );
};

export default Home;

'use client';

import ChatWindow from '@/components/ChatWindow';
import { useParams } from 'next/navigation';

export default function Page() {
  const params = useParams<{ chatId: string }>();
  const chatId = params.chatId;

  return <ChatWindow key={chatId} id={chatId} />;
}

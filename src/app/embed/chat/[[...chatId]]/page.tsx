import EmbedChat from '@/components/BrowserExtension/EmbedChat';

export const dynamic = 'force-dynamic';

export default async function Page({
  params,
}: {
  params: Promise<{ chatId?: string[] }>;
}) {
  const { chatId } = await params;
  return (
    <EmbedChat
      chatId={chatId?.[0]}
      allowAnyParentOrigin={process.env.YAAWC_TEST_MODE === 'true'}
    />
  );
}

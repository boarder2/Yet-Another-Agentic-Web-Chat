import { route } from '@/lib/api/route';
import { expireWidgets } from '@/lib/dashboard/widgetService';

export const POST = route('Failed to expire widgets', async () => {
  expireWidgets();
  return new Response(null, { status: 204 });
});

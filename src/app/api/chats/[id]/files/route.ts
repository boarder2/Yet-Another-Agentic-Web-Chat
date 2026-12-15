import { fileCollectionRoutes } from '@/lib/workspaces/fileRoutes';
import { chatFileScope } from '@/lib/monitors/service';

export const { GET, POST } = fileCollectionRoutes(chatFileScope);

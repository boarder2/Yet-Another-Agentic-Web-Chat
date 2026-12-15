import { fileCollectionRoutes } from '@/lib/workspaces/fileRoutes';
import { workspaceFileScope } from '@/lib/workspaces/service';

export const { GET, POST } = fileCollectionRoutes(workspaceFileScope);

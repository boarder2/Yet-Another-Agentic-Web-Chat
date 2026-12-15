import { fileItemRoutes } from '@/lib/workspaces/fileRoutes';
import { chatFileScope } from '@/lib/monitors/service';

export const { GET, PUT, DELETE } = fileItemRoutes(chatFileScope);

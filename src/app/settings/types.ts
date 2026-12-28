export interface SettingsType {
  chatModelProviders: {
    [key: string]: { name: string; displayName: string }[];
  };
  embeddingModelProviders: {
    [key: string]: { name: string; displayName: string }[];
  };
  providerMetadata: {
    [key: string]: { key: string; displayName: string };
  };
  openaiApiKey: string;
  openrouterApiKey: string;
  anthropicApiKey: string;
  geminiApiKey: string;
  deepseekApiKey: string;
  encryptionConfigured: boolean;
  codeExecution: {
    enabled: boolean;
  };
  contextWindowSize: number;
  braveSearchApiKey: string;
  braveLLMApiKey: string;
  mojeekApiKey: string;
  searchCapabilitiesRegular: {
    web: boolean;
    images: boolean;
    videos: boolean;
    autocomplete: boolean;
  };
  searchCapabilitiesPrivate: {
    web: boolean;
    images: boolean;
    videos: boolean;
    autocomplete: boolean;
  };
}

export type SectionKey =
  | 'appearance'
  | 'automation'
  | 'browser-extension'
  | 'personalization'
  | 'voice'
  | 'memory'
  | 'mcp-servers'
  | 'notifications'
  | 'retention'
  | 'security'
  | 'skills'
  | 'persona-prompts'
  | 'research-methodologies'
  | 'default-search'
  | 'search-providers'
  | 'model-settings'
  | 'model-presets'
  | 'panel-presets'
  | 'model-visibility'
  | 'openai-compatible-providers'
  | 'image-generation'
  | 'api-keys';

// Sections are sorted alphabetically by label within each group. Keep it that
// way: when adding a new section, insert it in alphabetical order within its
// group (groups stay in their existing first-appearance order).
export const SETTINGS_SECTIONS: {
  key: SectionKey;
  label: string;
  group: string;
}[] = [
  { key: 'appearance', label: 'Appearance', group: 'General' },
  { key: 'automation', label: 'Automation', group: 'General' },
  {
    key: 'browser-extension',
    label: 'Browser Extension',
    group: 'General',
  },
  { key: 'mcp-servers', label: 'MCP Servers', group: 'General' },
  { key: 'memory', label: 'Memory', group: 'General' },
  { key: 'notifications', label: 'Notifications', group: 'General' },
  { key: 'persona-prompts', label: 'Persona Prompts', group: 'General' },
  { key: 'personalization', label: 'Personalization', group: 'General' },
  {
    key: 'research-methodologies',
    label: 'Research Methodologies',
    group: 'General',
  },
  { key: 'retention', label: 'Retention', group: 'General' },
  { key: 'security', label: 'Security', group: 'General' },
  { key: 'skills', label: 'Skills', group: 'General' },
  { key: 'voice', label: 'Voice', group: 'General' },
  { key: 'default-search', label: 'Default Search', group: 'AI Models' },
  { key: 'search-providers', label: 'Search Providers', group: 'Search' },
  { key: 'model-settings', label: 'Model Settings', group: 'AI Models' },
  { key: 'model-presets', label: 'Model Presets', group: 'AI Models' },
  { key: 'panel-presets', label: 'Agent Panel Presets', group: 'AI Models' },
  { key: 'model-visibility', label: 'Model Visibility', group: 'AI Models' },
  {
    key: 'openai-compatible-providers',
    label: 'OpenAI-Compatible Providers',
    group: 'AI Models',
  },
  {
    key: 'image-generation',
    label: 'Image Generation',
    group: 'AI Models',
  },
  { key: 'api-keys', label: 'API Keys', group: 'Security' },
];

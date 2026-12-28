'use client';

import { Settings as SettingsIcon, ArrowLeft } from 'lucide-react';
import { useEffect, useRef, useState, useCallback } from 'react';
import { toast } from 'sonner';
import { Prompt } from '@/lib/types/prompt';
import {
  writeLocalStorage,
  useLocalStorageBoolean,
  useLocalStorageJSON,
} from '@/lib/hooks/useLocalStorage';
import { flushSettings, subscribeSettingsSynced } from '@/lib/settings/persist';
import { CODE_EXECUTION_AUTO_RUN_SETTING_KEY } from '@/lib/settings/keys';
import { useQueryClient } from '@tanstack/react-query';
import { useConfig, useSaveConfig } from '@/lib/hooks/api/useConfig';
import { useModels } from '@/lib/hooks/api/useModels';
import {
  useSystemPrompts,
  useCreateSystemPrompt,
  useUpdateSystemPrompt,
  useDeleteSystemPrompt,
} from '@/lib/hooks/api/useSystemPrompts';
import { qk } from '@/lib/api/keys';
import {
  DEFAULT_CONTEXT_WINDOW,
  PREDEFINED_CONTEXT_SIZES,
} from '@/lib/models/presets';
import { cn } from '@/lib/utils';
import {
  addHiddenModel,
  addHiddenModels,
  showHiddenModel,
  showHiddenModels,
  type HiddenModel,
} from '@/lib/models/hiddenModels';
import {
  isReasoningEffort,
  type ReasoningEffort,
} from '@/lib/providers/reasoningEffort';

import { SettingsType, SectionKey } from './types';
import {
  MobileSettingsNav,
  DesktopSettingsNav,
} from './components/SettingsNav';
import AutomationSection from './sections/AutomationSection';
import BrowserExtensionSection from './sections/BrowserExtensionSection';
import PersonalizationSection from './sections/PersonalizationSection';
import AppearanceSection from './sections/AppearanceSection';
import VoiceSection from './sections/VoiceSection';
import MemorySection from './sections/MemorySection';
import RetentionSection from './sections/RetentionSection';
import SecuritySection from './sections/SecuritySection';
import PersonaPromptsSection from './sections/PersonaPromptsSection';
import ResearchMethodologiesSection from './sections/ResearchMethodologiesSection';
import DefaultSearchSection from './sections/DefaultSearchSection';
import SearchProvidersSection from './sections/SearchProvidersSection';
import ModelSettingsSection from './sections/ModelSettingsSection';
import ModelPresetsSection from './sections/ModelPresetsSection';
import PanelPresetsSection from './sections/PanelPresetsSection';
import ModelVisibilitySection from './sections/ModelVisibilitySection';
import OpenAICompatibleProvidersSection from './sections/OpenAICompatibleProvidersSection';
import ImageGenerationSection from './sections/ImageGenerationSection';
import ApiKeysSection from './sections/ApiKeysSection';
import SkillsSection from './sections/SkillsSection';
import McpServersSection from './sections/McpServersSection';
import NotificationsSection from './sections/NotificationsSection';
import { CodeExecutionWarning } from '@/components/CodeExecutionWarning';
import ConfirmModal from '@/components/ui/ConfirmModal';
import { IconButton } from '@/components/ui/IconButton';
import { ListLoading } from '@/components/ui/List';
import { clientFetch } from '@/lib/api/client';

// Stable default reference for useLocalStorageJSON (required by useSyncExternalStore).
const EMPTY_HIDDEN_MODELS: HiddenModel[] = [];

export type SettingsPanelVariant = 'page' | 'modal';

/**
 * The full settings UI (nav + every section). Section selection is **controlled**
 * via props so it can be driven by either URL state (page wrapper) or local
 * state (modal). `variant` only tweaks chrome — the page renders its own
 * heading/divider and adds bottom padding for the mobile fixed bar; the modal
 * supplies its own header/close, so neither is rendered there.
 */
export default function SettingsPanel({
  activeSection,
  onSelectSection,
  onNavigateToHelp,
  variant = 'page',
}: {
  activeSection: SectionKey;
  onSelectSection: (key: SectionKey) => void;
  onNavigateToHelp?: () => void;
  variant?: SettingsPanelVariant;
}) {
  const [config, setConfig] = useState<SettingsType | null>(null);
  const [_chatModels, setChatModels] = useState<Record<string, unknown>>({});
  const [_embeddingModels, setEmbeddingModels] = useState<
    Record<string, unknown>
  >({});
  const [selectedChatModelProvider, setSelectedChatModelProvider] = useState<
    string | null
  >(null);
  const [selectedChatModel, setSelectedChatModel] = useState<string | null>(
    null,
  );
  const [selectedSystemModelProvider, setSelectedSystemModelProvider] =
    useState<string | null>(null);
  const [selectedSystemModel, setSelectedSystemModel] = useState<string | null>(
    null,
  );
  const [selectedChatReasoningEffort, setSelectedChatReasoningEffort] =
    useState<ReasoningEffort | undefined>(undefined);
  const [selectedSystemReasoningEffort, setSelectedSystemReasoningEffort] =
    useState<ReasoningEffort | undefined>(undefined);
  const [selectedEmbeddingModelProvider, setSelectedEmbeddingModelProvider] =
    useState<string | null>(null);
  const [selectedEmbeddingModel, setSelectedEmbeddingModel] = useState<
    string | null
  >(null);
  const [isLoading, setIsLoading] = useState(true);
  const [automaticSuggestions, setAutomaticSuggestions] = useState(true);
  const [autoTitleEnabled, setAutoTitleEnabled] = useState(true);
  const [citationPassagesEnabled, setCitationPassagesEnabled] =
    useLocalStorageBoolean('citationPassagesEnabled', true);
  const [notificationsEnabled, setNotificationsEnabled] =
    useLocalStorageBoolean('notificationsEnabled', false);
  const [codeExecutionAutoRun, setCodeExecutionAutoRun] =
    useLocalStorageBoolean(CODE_EXECUTION_AUTO_RUN_SETTING_KEY, false);
  const [codeExecutionTransition, setCodeExecutionTransition] = useState<{
    previous: boolean;
  } | null>(null);
  const [showAutoRunConfirmation, setShowAutoRunConfirmation] = useState(false);
  const [autoRunSaveError, setAutoRunSaveError] = useState<string | null>(null);
  const [personalizationLocation, setPersonalizationLocation] = useState('');
  const [personalizationAbout, setPersonalizationAbout] = useState('');
  const [memoryEnabled, setMemoryEnabled] = useState(false);
  const [memoryRetrievalEnabled, setMemoryRetrievalEnabled] = useState(false);
  const [memoryAutoDetectionEnabled, setMemoryAutoDetectionEnabled] =
    useState(false);
  const [savingStates, setSavingStates] = useState<Record<string, boolean>>({});
  const [contextWindowSize, setContextWindowSize] = useState(
    DEFAULT_CONTEXT_WINDOW,
  );
  const [, setIsCustomContextWindow] = useState(false);

  const [userSystemPrompts, setUserSystemPrompts] = useState<Prompt[]>([]);
  const [editingPrompt, setEditingPrompt] = useState<Prompt | null>(null);
  const [newPromptName, setNewPromptName] = useState('');
  const [newPromptContent, setNewPromptContent] = useState('');
  const [newPromptType, setNewPromptType] = useState<'persona'>('persona');
  const [isAddingNewPrompt, setIsAddingNewPrompt] = useState(false);

  const [userMethodologies, setUserMethodologies] = useState<Prompt[]>([]);
  const [editingMethodology, setEditingMethodology] = useState<Prompt | null>(
    null,
  );
  const [newMethodologyName, setNewMethodologyName] = useState('');
  const [newMethodologyContent, setNewMethodologyContent] = useState('');
  const [isAddingNewMethodology, setIsAddingNewMethodology] = useState(false);
  const [pendingPromptDelete, setPendingPromptDelete] = useState<{
    kind: 'prompt' | 'methodology';
    prompt: Prompt;
  } | null>(null);

  const [allModels, setAllModels] = useState<{
    chat: Record<string, Record<string, { displayName: string }>>;
    embedding: Record<string, Record<string, { displayName: string }>>;
  }>({ chat: {}, embedding: {} });
  // Hidden models are DB-backed (app_settings, synced from localStorage).
  const [hiddenModels, setHiddenModels] = useLocalStorageJSON<HiddenModel[]>(
    'hiddenModels',
    EMPTY_HIDDEN_MODELS,
  );
  const [expandedProviders, setExpandedProviders] = useState<Set<string>>(
    new Set(),
  );

  const [searchChatModelProvider, setSearchChatModelProvider] =
    useState<string>('');
  const [searchChatModel, setSearchChatModel] = useState<string>('');

  const queryClient = useQueryClient();
  const isInitializedRef = useRef(false);
  const { data: configData } = useConfig();
  const { data: modelsData } = useModels(true);
  const { data: systemPromptsData } = useSystemPrompts();
  const { data: methodologiesData } = useSystemPrompts('methodology');
  const saveConfigMutation = useSaveConfig();
  const createSystemPromptMutation = useCreateSystemPrompt();
  const updateSystemPromptMutation = useUpdateSystemPrompt();
  const deleteSystemPromptMutation = useDeleteSystemPrompt();

  // (C) Config-API-backed state — mirrors the latest /api/config response
  // (search providers, model lists).
  const applyConfigObject = useCallback((data: SettingsType) => {
    setConfig(data);
    setChatModels(data.chatModelProviders || {});
    setEmbeddingModels(data.embeddingModelProviders || {});
  }, []);

  // (B) localStorage-backed (DB-synced) state — model selections plus the
  // composer/memory/personalization fields. `persist` writes the resolved
  // embedding default back on first run only; the focus re-sync passes false so
  // it never echoes the value it just read.
  const readLocalStorageSettings = useCallback(
    (data: SettingsType, { persist }: { persist: boolean }) => {
      const chatModelProvidersKeys = Object.keys(data.chatModelProviders || {});
      const embeddingModelProvidersKeys = Object.keys(
        data.embeddingModelProviders || {},
      );

      const defaultChatModelProvider =
        chatModelProvidersKeys.length > 0 ? chatModelProvidersKeys[0] : '';
      const defaultEmbeddingModelProvider =
        embeddingModelProvidersKeys.length > 0
          ? embeddingModelProvidersKeys[0]
          : '';

      const storedChatModelProvider = localStorage.getItem('chatModelProvider');
      const storedChatModel = localStorage.getItem('chatModel');
      const chatSelectionPresent =
        storedChatModelProvider !== null || storedChatModel !== null;
      const chatModelProvider = chatSelectionPresent
        ? (storedChatModelProvider ?? '')
        : defaultChatModelProvider;
      const chatModel = chatSelectionPresent
        ? (storedChatModel ?? '')
        : data.chatModelProviders?.[chatModelProvider]?.[0]?.name || '';

      // The settings page only displays the chat system model (for Model
      // Presets); it is owned by the chat input's ModelConfigurator (localStorage,
      // DB-backed), NOT config.toml. The memory-processing model is separate.
      const storedSystemModelProvider = localStorage.getItem(
        'systemModelProvider',
      );
      const storedSystemModel = localStorage.getItem('systemModel');
      const systemSelectionPresent =
        storedSystemModelProvider !== null || storedSystemModel !== null;
      const systemModelProvider = systemSelectionPresent
        ? (storedSystemModelProvider ?? '')
        : defaultChatModelProvider;
      const systemModel = systemSelectionPresent
        ? (storedSystemModel ?? '')
        : data.chatModelProviders?.[systemModelProvider]?.[0]?.name || '';

      // The embedding model is DB-backed via the `embeddingModelProvider`/
      // `embeddingModel` localStorage keys (synced to the DB by the settings
      // persistence layer), NOT config.toml. Hydrate from there, defaulting to
      // the first available provider/model on a fresh install.
      const storedEmbeddingModelProvider = localStorage.getItem(
        'embeddingModelProvider',
      );
      const storedEmbeddingModel = localStorage.getItem('embeddingModel');
      const embeddingSelectionPresent =
        storedEmbeddingModelProvider !== null || storedEmbeddingModel !== null;
      const embeddingModelProvider = embeddingSelectionPresent
        ? (storedEmbeddingModelProvider ?? '')
        : defaultEmbeddingModelProvider;
      const embeddingModel = embeddingSelectionPresent
        ? (storedEmbeddingModel ?? '')
        : data.embeddingModelProviders?.[embeddingModelProvider]?.[0]?.name ||
          '';

      setSelectedChatModelProvider(chatModelProvider);
      setSelectedChatModel(chatModel);
      setSelectedSystemModelProvider(systemModelProvider);
      setSelectedSystemModel(systemModel);
      const storedChatReasoningEffort = localStorage.getItem(
        'chatReasoningEffort',
      );
      const storedSystemReasoningEffort = localStorage.getItem(
        'systemReasoningEffort',
      );
      setSelectedChatReasoningEffort(
        isReasoningEffort(storedChatReasoningEffort)
          ? storedChatReasoningEffort
          : undefined,
      );
      setSelectedSystemReasoningEffort(
        isReasoningEffort(storedSystemReasoningEffort)
          ? storedSystemReasoningEffort
          : undefined,
      );
      setSelectedEmbeddingModelProvider(embeddingModelProvider);
      setSelectedEmbeddingModel(embeddingModel);

      // systemModelProvider/systemModel intentionally NOT written here: the chat
      // system model is owned by the chat input's ModelConfigurator (localStorage,
      // DB-backed). The embedding selection is likewise DB-backed; persist its
      // resolved default so a fresh install has a concrete value.
      if (
        persist &&
        !embeddingSelectionPresent &&
        embeddingModelProvider &&
        embeddingModel
      ) {
        localStorage.setItem('embeddingModelProvider', embeddingModelProvider);
        localStorage.setItem('embeddingModel', embeddingModel);
      }

      setAutomaticSuggestions(
        localStorage.getItem('autoSuggestions') !== 'false',
      );
      setAutoTitleEnabled(localStorage.getItem('autoTitleEnabled') !== 'false');
      const storedContextWindow = parseInt(
        localStorage.getItem('contextWindowSize') ??
          String(DEFAULT_CONTEXT_WINDOW),
      );
      setContextWindowSize(storedContextWindow);
      setIsCustomContextWindow(
        !PREDEFINED_CONTEXT_SIZES.includes(storedContextWindow),
      );

      setPersonalizationLocation(
        localStorage.getItem('personalization.location') || '',
      );
      setPersonalizationAbout(
        localStorage.getItem('personalization.about') || '',
      );

      setMemoryEnabled(localStorage.getItem('memoryEnabled') === 'true');
      setMemoryRetrievalEnabled(
        localStorage.getItem('memoryRetrievalEnabled') === 'true',
      );
      setMemoryAutoDetectionEnabled(
        localStorage.getItem('memoryAutoDetectionEnabled') === 'true',
      );

      const storedSearchChatModelProvider = localStorage.getItem(
        'searchChatModelProvider',
      );
      const storedSearchChatModel = localStorage.getItem('searchChatModel');
      if (storedSearchChatModelProvider)
        setSearchChatModelProvider(storedSearchChatModelProvider);
      if (storedSearchChatModel) setSearchChatModel(storedSearchChatModel);
    },
    [],
  );

  /* eslint-disable react-hooks/set-state-in-effect */
  // (C) Track the latest config on every change, including the window-focus
  // refetch, so retention/search-provider/private-duration/model-list UI
  // reflects edits made on another device. Structural sharing means this only
  // re-runs when the config actually differs.
  useEffect(() => {
    if (!configData) return;
    applyConfigObject(configData as unknown as SettingsType);
  }, [configData, applyConfigObject]);

  // One-time init: read the localStorage-backed settings, persist the resolved
  // embedding default, and clear the loading flag.
  useEffect(() => {
    if (!configData || isInitializedRef.current) return;
    isInitializedRef.current = true;
    readLocalStorageSettings(configData as unknown as SettingsType, {
      persist: true,
    });
    setIsLoading(false);
  }, [configData, readLocalStorageSettings]);

  // (B) Re-read the localStorage-backed settings whenever the cross-device
  // settings re-sync fires (tab focus/visibility). Without this they'd stay
  // stale until a full navigation/refresh.
  useEffect(() => {
    return subscribeSettingsSynced(() => {
      if (!configData) return;
      readLocalStorageSettings(configData as unknown as SettingsType, {
        persist: false,
      });
    });
  }, [configData, readLocalStorageSettings]);

  useEffect(() => {
    if (!configData || !isInitializedRef.current) return;
    const hasPersistedEmbeddingSelection =
      localStorage.getItem('embeddingModelProvider') !== null ||
      localStorage.getItem('embeddingModel') !== null;
    if (hasPersistedEmbeddingSelection) return;

    const data = configData as unknown as SettingsType;
    const firstProvider = Object.keys(data.embeddingModelProviders || {}).find(
      (provider) => (data.embeddingModelProviders?.[provider]?.length ?? 0) > 0,
    );
    const firstModel = firstProvider
      ? data.embeddingModelProviders[firstProvider]?.[0]?.name
      : undefined;
    if (!firstProvider || !firstModel) return;

    setSelectedEmbeddingModelProvider(firstProvider);
    setSelectedEmbeddingModel(firstModel);
    localStorage.setItem('embeddingModelProvider', firstProvider);
    localStorage.setItem('embeddingModel', firstModel);
  }, [configData]);

  useEffect(() => {
    if (!modelsData) return;
    setAllModels({
      chat:
        (modelsData.chatModelProviders as unknown as Record<
          string,
          Record<string, { displayName: string }>
        >) || {},
      embedding:
        (modelsData.embeddingModelProviders as unknown as Record<
          string,
          Record<string, { displayName: string }>
        >) || {},
    });
  }, [modelsData]);

  useEffect(() => {
    if (!systemPromptsData) return;
    setUserSystemPrompts(
      (systemPromptsData as unknown as Prompt[]).filter(
        (p: Prompt) => !p.readOnly,
      ),
    );
  }, [systemPromptsData]);

  useEffect(() => {
    if (!methodologiesData) return;
    setUserMethodologies(
      (methodologiesData as unknown as Prompt[]).filter(
        (p: Prompt) => !p.readOnly,
      ),
    );
  }, [methodologiesData]);
  /* eslint-enable react-hooks/set-state-in-effect */

  const saveConfig = async (
    key: string,
    value: string | string[] | number | boolean,
  ) => {
    setSavingStates((prev) => ({ ...prev, [key]: true }));

    try {
      const modelSelectionKeys = ['embeddingModelProvider', 'embeddingModel'];

      if (modelSelectionKeys.includes(key)) {
        // The embedding selection is DB-backed via localStorage (synced by the
        // settings persistence layer). The chat system model lives in the chat
        // picker; the memory model is its own DB-backed setting.
        localStorage.setItem(key, value.toString());

        clientFetch('/api/memories/reindex', { method: 'POST' })
          .then((res) => {
            if (res.ok) {
              toast.success(
                'Memories are being re-indexed with the new embedding model',
              );
            }
          })
          .catch(() => {
            toast.error('Failed to trigger memory re-indexing');
          });

        setTimeout(() => {
          setSavingStates((prev) => ({ ...prev, [key]: false }));
        }, 300);
        return;
      }

      const updatedConfig = {
        ...config,
        [key]: value,
      } as SettingsType;

      await saveConfigMutation.mutateAsync(
        updatedConfig as unknown as Record<string, unknown>,
      );

      setConfig(updatedConfig);

      if (
        key.toLowerCase().includes('api') ||
        key.toLowerCase().includes('url')
      ) {
        const freshConfig = await queryClient.fetchQuery({
          queryKey: qk.config,
        });
        const data = (freshConfig ?? {}) as unknown as SettingsType;

        setChatModels(data.chatModelProviders || {});
        setEmbeddingModels(data.embeddingModelProviders || {});

        const currentChatProvider = selectedChatModelProvider;
        const currentChatModel = selectedChatModel;
        const hasPersistedChatSelection =
          localStorage.getItem('chatModelProvider') !== null ||
          localStorage.getItem('chatModel') !== null;
        const newChatProviders = Object.keys(data.chatModelProviders || {});

        // Initialize only a truly absent selection. A provider/model that has
        // gone stale remains selected and is surfaced as unavailable elsewhere.
        if (
          !hasPersistedChatSelection &&
          !currentChatProvider &&
          !currentChatModel &&
          newChatProviders.length > 0
        ) {
          const firstProvider = newChatProviders[0];
          const firstModel = data.chatModelProviders[firstProvider]?.[0]?.name;
          if (firstModel) {
            setSelectedChatModelProvider(firstProvider);
            setSelectedChatModel(firstModel);
            localStorage.setItem('chatModelProvider', firstProvider);
            localStorage.setItem('chatModel', firstModel);
          }
        }

        // The chat system model (used only here for Model Presets) is owned by
        // the chat input's ModelConfigurator via localStorage; the settings page
        // neither persists nor re-defaults it on provider changes.

        const currentEmbeddingProvider = selectedEmbeddingModelProvider;
        const currentEmbeddingModel = selectedEmbeddingModel;
        const hasPersistedEmbeddingSelection =
          localStorage.getItem('embeddingModelProvider') !== null ||
          localStorage.getItem('embeddingModel') !== null;
        const newEmbeddingProviders = Object.keys(
          data.embeddingModelProviders || {},
        );

        if (
          !hasPersistedEmbeddingSelection &&
          !currentEmbeddingProvider &&
          !currentEmbeddingModel &&
          newEmbeddingProviders.length > 0
        ) {
          const firstProvider = newEmbeddingProviders[0];
          const firstModel =
            data.embeddingModelProviders[firstProvider]?.[0]?.name;
          if (firstModel) {
            setSelectedEmbeddingModelProvider(firstProvider);
            setSelectedEmbeddingModel(firstModel);
            localStorage.setItem('embeddingModelProvider', firstProvider);
            localStorage.setItem('embeddingModel', firstModel);
          }
        }

        setConfig(data);
      }

      if (key === 'automaticSuggestions') {
        localStorage.setItem('autoSuggestions', value.toString());
      } else if (key === 'chatModelProvider') {
        localStorage.setItem('chatModelProvider', value as string);
      } else if (key === 'chatModel') {
        localStorage.setItem('chatModel', value as string);
      } else if (key === 'contextWindowSize') {
        localStorage.setItem('contextWindowSize', value.toString());
      }
    } catch (err) {
      console.error('Failed to save:', err);
      setConfig((prev) => ({ ...prev! }));
    } finally {
      setTimeout(() => {
        setSavingStates((prev) => ({ ...prev, [key]: false }));
      }, 500);
    }
  };

  const saveSearchSetting = (key: string, value: string) => {
    localStorage.setItem(key, value);
  };

  const handlePersonalizationChange = (
    field: 'location' | 'about',
    rawValue: string,
  ) => {
    const key =
      field === 'location'
        ? 'personalization.location'
        : 'personalization.about';
    const setter =
      field === 'location'
        ? setPersonalizationLocation
        : setPersonalizationAbout;

    setter(rawValue);
    writeLocalStorage(key, rawValue.trim() ? rawValue : null);
  };

  // hiddenModels is DB-backed via useLocalStorageJSON; setHiddenModels persists
  // to localStorage and syncs to the DB, so no separate save call is needed.
  const handleModelVisibilityToggle = (
    provider: string,
    model: string,
    isVisible: boolean,
  ) => {
    setHiddenModels(
      isVisible
        ? showHiddenModel(hiddenModels, provider, model)
        : addHiddenModel(hiddenModels, provider, model),
    );
  };

  const persistCodeExecutionAutoRun = async (enabled: boolean) => {
    const previous = codeExecutionAutoRun;
    setCodeExecutionTransition({ previous });
    setCodeExecutionAutoRun(enabled);
    setAutoRunSaveError(null);
    try {
      await flushSettings();
      setCodeExecutionTransition(null);
      if (enabled) setShowAutoRunConfirmation(false);
    } catch (error) {
      setCodeExecutionAutoRun(previous);
      setCodeExecutionTransition(null);
      const message = 'Could not save the auto-run setting. Try again.';
      setAutoRunSaveError(message);
      if (enabled) setShowAutoRunConfirmation(true);
      toast.error(message);
      console.error('Failed to save code execution auto-run setting:', error);
    }
  };

  const handleNotificationsToggle = (checked: boolean) => {
    setNotificationsEnabled(checked);
    // Ask the browser once, on enable, and only while the decision is open.
    if (
      checked &&
      typeof window !== 'undefined' &&
      'Notification' in window &&
      Notification.permission === 'default'
    ) {
      void Notification.requestPermission();
    }
  };

  const handleCodeExecutionAutoRunToggle = (checked: boolean) => {
    if (checked) {
      setAutoRunSaveError(null);
      setShowAutoRunConfirmation(true);
      return;
    }
    void persistCodeExecutionAutoRun(false);
  };

  const handleProviderVisibilityToggle = (
    provider: string,
    providerModels: Record<string, unknown>,
    showAll: boolean,
  ) => {
    const models = Object.keys(providerModels).map((model) => ({
      provider,
      model,
    }));
    setHiddenModels(
      showAll
        ? showHiddenModels(hiddenModels, models)
        : addHiddenModels(hiddenModels, models),
    );
  };

  const toggleProviderExpansion = (providerId: string) => {
    setExpandedProviders((prev) => {
      const newSet = new Set(prev);
      if (newSet.has(providerId)) {
        newSet.delete(providerId);
      } else {
        newSet.add(providerId);
      }
      return newSet;
    });
  };

  const handleAddOrUpdateSystemPrompt = () => {
    const currentPrompt = editingPrompt || {
      name: newPromptName,
      content: newPromptContent,
      type: newPromptType,
    };
    if (!currentPrompt.name.trim() || !currentPrompt.content.trim()) {
      console.error('Prompt name and content cannot be empty.');
      return;
    }

    if (editingPrompt) {
      updateSystemPromptMutation.mutate(
        {
          id: editingPrompt.id,
          data: {
            name: currentPrompt.name,
            content: currentPrompt.content,
            type: currentPrompt.type,
          },
        },
        {
          onSuccess: () => setEditingPrompt(null),
          onError: () => console.error('Failed to update prompt.'),
        },
      );
    } else {
      createSystemPromptMutation.mutate(
        {
          name: currentPrompt.name,
          content: currentPrompt.content,
          type: currentPrompt.type,
        },
        {
          onSuccess: () => {
            setNewPromptName('');
            setNewPromptContent('');
            setNewPromptType('persona');
            setIsAddingNewPrompt(false);
          },
          onError: () => console.error('Failed to add prompt.'),
        },
      );
    }
  };

  const handleDeleteSystemPrompt = (promptId: string) => {
    const prompt = userSystemPrompts.find((item) => item.id === promptId);
    if (prompt) setPendingPromptDelete({ kind: 'prompt', prompt });
  };

  const handleAddOrUpdateMethodology = () => {
    const currentMethodology = editingMethodology || {
      name: newMethodologyName,
      content: newMethodologyContent,
    };
    if (!currentMethodology.name.trim() || !currentMethodology.content.trim()) {
      console.error('Methodology name and content cannot be empty.');
      return;
    }

    if (editingMethodology) {
      updateSystemPromptMutation.mutate(
        {
          id: editingMethodology.id,
          data: {
            name: currentMethodology.name,
            content: currentMethodology.content,
            type: 'methodology',
          },
        },
        {
          onSuccess: () => setEditingMethodology(null),
          onError: () => console.error('Failed to update methodology.'),
        },
      );
    } else {
      createSystemPromptMutation.mutate(
        {
          name: currentMethodology.name,
          content: currentMethodology.content,
          type: 'methodology',
        },
        {
          onSuccess: () => {
            setNewMethodologyName('');
            setNewMethodologyContent('');
            setIsAddingNewMethodology(false);
          },
          onError: () => console.error('Failed to add methodology.'),
        },
      );
    }
  };

  const handleDeleteMethodology = (methodologyId: string) => {
    const methodology = userMethodologies.find(
      (item) => item.id === methodologyId,
    );
    if (methodology)
      setPendingPromptDelete({ kind: 'methodology', prompt: methodology });
  };

  return (
    <div>
      {variant === 'page' && (
        <div className="flex flex-col pt-4">
          <div className="flex items-center space-x-2">
            <IconButton
              href="/"
              icon={ArrowLeft}
              label="Back to chat"
              className="lg:hidden"
            />
            <div className="flex flex-row space-x-0.5 items-center">
              <SettingsIcon size={23} />
              <h1 className="text-3xl font-medium p-2">Settings</h1>
            </div>
          </div>
          <hr className="border-t border-surface-2 my-4 w-full" />
        </div>
      )}

      {isLoading ? (
        <ListLoading
          layout={variant === 'page' ? 'page' : 'section'}
          size={32}
        />
      ) : (
        config && (
          <>
            <MobileSettingsNav
              activeSection={activeSection}
              onSelect={onSelectSection}
              onNavigateToHelp={onNavigateToHelp}
            />

            <div
              className={cn(
                'flex flex-row gap-8',
                variant === 'page' ? 'pb-28 lg:pb-8' : 'pb-2',
              )}
            >
              <DesktopSettingsNav
                activeSection={activeSection}
                onSelect={onSelectSection}
              />
              <div className="flex-1 min-w-0">
                {activeSection === 'voice' && <VoiceSection />}

                {activeSection === 'automation' && (
                  <AutomationSection
                    automaticSuggestions={automaticSuggestions}
                    onToggle={(checked) => {
                      setAutomaticSuggestions(checked);
                      saveConfig('automaticSuggestions', checked);
                    }}
                    autoTitleEnabled={autoTitleEnabled}
                    onToggleAutoTitle={(checked) => {
                      setAutoTitleEnabled(checked);
                      // Migrated key: the localStorage write syncs to the DB,
                      // where the chat route reads it server-side.
                      localStorage.setItem('autoTitleEnabled', String(checked));
                    }}
                    citationPassagesEnabled={citationPassagesEnabled}
                    onToggleCitationPassages={setCitationPassagesEnabled}
                    codeExecutionAutoRun={
                      codeExecutionTransition?.previous ?? codeExecutionAutoRun
                    }
                    codeExecutionAvailable={config.codeExecution.enabled}
                    codeExecutionSaving={codeExecutionTransition !== null}
                    onToggleCodeExecutionAutoRun={
                      handleCodeExecutionAutoRunToggle
                    }
                  />
                )}

                {activeSection === 'notifications' && (
                  <NotificationsSection
                    notificationsEnabled={notificationsEnabled}
                    onToggle={handleNotificationsToggle}
                  />
                )}

                {activeSection === 'appearance' && <AppearanceSection />}

                {activeSection === 'personalization' && (
                  <PersonalizationSection
                    location={personalizationLocation}
                    about={personalizationAbout}
                    onChange={handlePersonalizationChange}
                  />
                )}

                {activeSection === 'memory' && (
                  <MemorySection
                    memoryEnabled={memoryEnabled}
                    memoryRetrievalEnabled={memoryRetrievalEnabled}
                    memoryAutoDetectionEnabled={memoryAutoDetectionEnabled}
                    setMemoryEnabled={setMemoryEnabled}
                    setMemoryRetrievalEnabled={setMemoryRetrievalEnabled}
                    setMemoryAutoDetectionEnabled={
                      setMemoryAutoDetectionEnabled
                    }
                    config={config}
                  />
                )}

                {activeSection === 'browser-extension' && (
                  <BrowserExtensionSection />
                )}

                {activeSection === 'retention' && <RetentionSection />}

                {activeSection === 'security' && <SecuritySection />}

                {activeSection === 'skills' && <SkillsSection />}

                {activeSection === 'mcp-servers' && <McpServersSection />}

                {activeSection === 'persona-prompts' && (
                  <PersonaPromptsSection
                    userSystemPrompts={userSystemPrompts}
                    editingPrompt={editingPrompt}
                    newPromptName={newPromptName}
                    newPromptContent={newPromptContent}
                    isAddingNewPrompt={isAddingNewPrompt}
                    setEditingPrompt={setEditingPrompt}
                    setNewPromptName={setNewPromptName}
                    setNewPromptContent={setNewPromptContent}
                    setIsAddingNewPrompt={setIsAddingNewPrompt}
                    onAddOrUpdate={handleAddOrUpdateSystemPrompt}
                    onDelete={handleDeleteSystemPrompt}
                  />
                )}

                {activeSection === 'research-methodologies' && (
                  <ResearchMethodologiesSection
                    userMethodologies={userMethodologies}
                    editingMethodology={editingMethodology}
                    newMethodologyName={newMethodologyName}
                    newMethodologyContent={newMethodologyContent}
                    isAddingNewMethodology={isAddingNewMethodology}
                    setEditingMethodology={setEditingMethodology}
                    setNewMethodologyName={setNewMethodologyName}
                    setNewMethodologyContent={setNewMethodologyContent}
                    setIsAddingNewMethodology={setIsAddingNewMethodology}
                    onAddOrUpdate={handleAddOrUpdateMethodology}
                    onDelete={handleDeleteMethodology}
                  />
                )}

                {activeSection === 'search-providers' && (
                  <SearchProvidersSection
                    config={config}
                    savingStates={savingStates}
                    setConfig={setConfig}
                    saveConfig={saveConfig}
                  />
                )}

                {activeSection === 'default-search' && (
                  <DefaultSearchSection
                    searchChatModelProvider={searchChatModelProvider}
                    searchChatModel={searchChatModel}
                    onModelChange={(provider, model) => {
                      setSearchChatModelProvider(provider);
                      setSearchChatModel(model);
                      saveSearchSetting('searchChatModelProvider', provider);
                      saveSearchSetting('searchChatModel', model);
                    }}
                    onReset={() => {
                      setSearchChatModelProvider('');
                      setSearchChatModel('');
                      localStorage.removeItem('searchChatModelProvider');
                      localStorage.removeItem('searchChatModel');
                    }}
                  />
                )}

                {activeSection === 'model-settings' && (
                  <ModelSettingsSection
                    config={config}
                    selectedEmbeddingModelProvider={
                      selectedEmbeddingModelProvider
                    }
                    selectedEmbeddingModel={selectedEmbeddingModel}
                    setSelectedEmbeddingModelProvider={
                      setSelectedEmbeddingModelProvider
                    }
                    setSelectedEmbeddingModel={setSelectedEmbeddingModel}
                    saveConfig={saveConfig}
                  />
                )}

                {activeSection === 'model-presets' && (
                  <ModelPresetsSection
                    selectedChatModelProvider={selectedChatModelProvider}
                    selectedChatModel={selectedChatModel}
                    selectedSystemModelProvider={selectedSystemModelProvider}
                    selectedSystemModel={selectedSystemModel}
                    selectedChatReasoningEffort={selectedChatReasoningEffort}
                    selectedSystemReasoningEffort={
                      selectedSystemReasoningEffort
                    }
                    contextWindowSize={contextWindowSize}
                    setSelectedChatModelProvider={setSelectedChatModelProvider}
                    setSelectedChatModel={setSelectedChatModel}
                    setSelectedSystemModelProvider={
                      setSelectedSystemModelProvider
                    }
                    setSelectedSystemModel={setSelectedSystemModel}
                    setSelectedChatReasoningEffort={
                      setSelectedChatReasoningEffort
                    }
                    setSelectedSystemReasoningEffort={
                      setSelectedSystemReasoningEffort
                    }
                    setContextWindowSize={setContextWindowSize}
                    setIsCustomContextWindow={setIsCustomContextWindow}
                  />
                )}

                {activeSection === 'panel-presets' && <PanelPresetsSection />}

                {activeSection === 'model-visibility' && (
                  <ModelVisibilitySection
                    allModels={allModels}
                    providerMetadata={
                      modelsData?.providerMetadata ?? config.providerMetadata
                    }
                    hiddenModels={hiddenModels}
                    expandedProviders={expandedProviders}
                    onToggleModel={handleModelVisibilityToggle}
                    onToggleProvider={handleProviderVisibilityToggle}
                    onToggleExpand={toggleProviderExpansion}
                  />
                )}

                {activeSection === 'openai-compatible-providers' && (
                  <OpenAICompatibleProvidersSection />
                )}

                {activeSection === 'image-generation' && config && (
                  <ImageGenerationSection />
                )}

                {activeSection === 'api-keys' && (
                  <ApiKeysSection
                    config={config}
                    savingStates={savingStates}
                    setConfig={setConfig}
                    saveConfig={saveConfig}
                  />
                )}
              </div>
            </div>
          </>
        )
      )}

      {showAutoRunConfirmation && (
        <CodeExecutionWarning
          mode="auto-run"
          loading={codeExecutionTransition !== null}
          error={autoRunSaveError}
          onDecline={() => {
            if (codeExecutionTransition) return;
            setShowAutoRunConfirmation(false);
            setAutoRunSaveError(null);
          }}
          onAccept={() => persistCodeExecutionAutoRun(true)}
        />
      )}

      <ConfirmModal
        open={!!pendingPromptDelete}
        onClose={() => setPendingPromptDelete(null)}
        title={
          pendingPromptDelete?.kind === 'methodology'
            ? 'Delete methodology'
            : 'Delete prompt'
        }
        body={
          <p>
            {pendingPromptDelete?.kind === 'methodology'
              ? 'Are you sure you want to delete this methodology?'
              : 'Are you sure you want to delete this prompt?'}
          </p>
        }
        loading={deleteSystemPromptMutation.isPending}
        onConfirm={() => {
          if (!pendingPromptDelete) return;
          const { kind, prompt } = pendingPromptDelete;
          deleteSystemPromptMutation.mutate(prompt.id, {
            onSuccess: () => setPendingPromptDelete(null),
            onError: () =>
              console.error(
                kind === 'methodology'
                  ? 'Failed to delete methodology.'
                  : 'Failed to delete prompt.',
              ),
          });
        }}
      />
    </div>
  );
}

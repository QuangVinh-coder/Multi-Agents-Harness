/** Thu bản nháp và cấu hình của lượt kế tiếp, giữ riêng cấu hình đang chạy. */
import { useEffect, useRef, useState, type ReactNode } from 'react';
import { DesktopIcon } from '../application/desktop_icons.tsx';
import {
  formatDisabledModelOptionLabel,
  isModelHiddenFromDropdown,
  providerDisplayLabel,
  readProfileModelChoices,
  type AccountModel,
  type AccountProfile,
  type ModelAvailabilityStatus,
  type ModelChoice,
} from '../contracts/account_usage.ts';
import type { ChatContextUsage } from '../contracts/chat_events.ts';
import { isList, isNonemptyText, isRecord, type WorkspaceLane } from '../contracts/workspace_state.ts';
import { endpoint, type HarnessClient } from '../services/harness_client.ts';

export interface ChatOptions {
  model: string;
  effort: string;
  mode: 'plan_only' | 'workspace_write' | 'auto_orchestrate';
  fast: boolean;
  profileId: string;
  laneId?: string;
}

export interface StoredComposerSelection {
  profileId: string;
  model: string;
  effort: string;
  mode: ChatOptions['mode'];
  fast: boolean;
}

interface ComposerModelOption {
  value: string;
  label: string;
  disabled: boolean;
  title: string;
}

interface ComposerModelGroup {
  provider: string;
  label: string;
  options: ComposerModelOption[];
}

interface ChatComposerProperties {
  client: HarnessClient;
  projectId: string | null;
  projectLabel: string;
  children: ReactNode;
  models: AccountModel[];
  profiles: AccountProfile[];
  lanes: WorkspaceLane[];
  preferredModel?: { model: string; effort: string };
  fast: boolean;
  onFastChange: (enabled: boolean) => void;
  activeRun: boolean;
  canCompact: boolean;
  runningModel: string | null;
  contextUsage?: ChatContextUsage;
  onSend: (text: string, images: File[], options: ChatOptions | null, fileReferences: string[]) => Promise<boolean>;
  onOptions: (options: ChatOptions | null) => void;
  onOpenAccounts: () => void;
  onVoiceDraft: () => void;
  onStop: () => void;
  onCompact: () => void;
}

const imageSourceAttribute = 'src';
const minimumComposerHeight = 56;
const composerSelectionStoragePrefix = 'harness.desktop.composerSelection.v1';
const supportedComposerProviders = ['codex', 'antigravity'] as const;
const tokenNumberFormatter = new Intl.NumberFormat('vi-VN', {
  useGrouping: true, maximumFractionDigits: 0,
});

/** Đọc lựa chọn gần nhất của composer theo projectId để giữ qua F5. */
export function readStoredComposerSelection(projectId: string | null): StoredComposerSelection | null {
  if (!projectId) return null;
  try {
    const serialized = window.localStorage.getItem(`${composerSelectionStoragePrefix}.${projectId}`);
    const parsed: unknown = serialized === null ? null : JSON.parse(serialized);
    if (!isRecord(parsed)) return null;
    const { profileId, model, effort, mode, fast } = parsed;
    if (typeof profileId !== 'string' ||
      typeof model !== 'string' ||
      typeof effort !== 'string' ||
      (mode !== 'plan_only' && mode !== 'workspace_write' && mode !== 'auto_orchestrate') ||
      (fast !== undefined && typeof fast !== 'boolean')) {
      return null;
    }
    return { profileId, model, effort, mode, fast: fast === true };
  } catch {
    return null;
  }
}

/** Lưu lựa chọn composer theo projectId; bỏ qua an toàn khi trình duyệt chặn storage. */
export function writeStoredComposerSelection(projectId: string | null, selection: StoredComposerSelection) {
  if (!projectId) return;
  try {
    window.localStorage.setItem(`${composerSelectionStoragePrefix}.${projectId}`, JSON.stringify(selection));
  } catch {
    // Trình duyệt có thể chặn localStorage hoặc đã hết dung lượng.
  }
}

/** Kiểm một lựa chọn model và mức suy luận cụ thể có hỗ trợ Fast 1.5x hay không. */
export function isChoiceFastAvailable(choice: ModelChoice | undefined, effortValue?: string): boolean {
  if (!choice || choice.status !== 'AVAILABLE') return false;
  if (effortValue) {
    const effortChoice = choice.efforts.find((entry) => entry.value === effortValue);
    if (effortChoice) return effortChoice.fastStatus === 'AVAILABLE';
  }
  return choice.fastStatus === 'AVAILABLE';
}

/** Lấy danh sách effort khả dụng thực sự cho một ModelChoice cụ thể. */
function availableEffortsForChoice(choice: ModelChoice | undefined): string[] {
  if (!choice || choice.status !== 'AVAILABLE') return [];
  return choice.efforts
    .filter((effortEntry) => effortEntry.status === 'AVAILABLE')
    .map((effortEntry) => effortEntry.value);
}

/** Chọn mức effort hợp lệ theo lựa chọn hiện tại hoặc mặc định của danh mục. */
function resolveEffortForChoice(choice: ModelChoice | undefined, requestedEffort: string): string {
  const efforts = availableEffortsForChoice(choice);
  if (efforts.length === 0) return '';
  if (efforts.includes(requestedEffort)) return requestedEffort;
  if (choice?.defaultEffort && efforts.includes(choice.defaultEffort)) return choice.defaultEffort;
  return efforts[0] ?? '';
}

/** Tổng hợp danh sách ModelChoice theo từng hồ sơ từ dữ liệu v2 và fallback fixture cũ. */
export function buildChoicesByProfileId(
  candidateProfiles: AccountProfile[],
  models: AccountModel[],
): Map<string, ModelChoice[]> {
  const legacyCapabilitiesPayload = {
    capabilities: {
      models: models.map((model) => ({
        id: model.value,
        provider: model.provider,
        displayName: model.label,
        supportedEfforts: model.efforts,
        fastSupported: model.fastAvailable,
        profileIds: model.profileIds,
      })),
    },
  };
  const fallbackMap = readProfileModelChoices(legacyCapabilitiesPayload, candidateProfiles);
  const result = new Map<string, ModelChoice[]>();

  for (const candidateProfile of candidateProfiles) {
    const choiceMap = new Map<string, ModelChoice>();
    for (const choice of candidateProfile.modelChoices ?? []) {
      if (!isModelHiddenFromDropdown(choice) && !choiceMap.has(choice.modelId)) {
        choiceMap.set(choice.modelId, choice);
      }
    }
    for (const model of models) {
      const modelChoice = model.choicesByProfile?.[candidateProfile.profileId];
      if (modelChoice && !isModelHiddenFromDropdown(modelChoice) && !choiceMap.has(modelChoice.modelId)) {
        choiceMap.set(modelChoice.modelId, modelChoice);
      }
    }
    if (choiceMap.size === 0) {
      for (const fallbackChoice of fallbackMap[candidateProfile.profileId] ?? []) {
        if (!isModelHiddenFromDropdown(fallbackChoice) && !choiceMap.has(fallbackChoice.modelId)) {
          choiceMap.set(fallbackChoice.modelId, fallbackChoice);
        }
      }
    }
    result.set(candidateProfile.profileId, [...choiceMap.values()]);
  }

  return result;
}

/** Giới hạn chiều cao chỉnh tay và tự giãn theo cùng kích thước cửa sổ. */
function maximumComposerHeight() {
  return Math.max(minimumComposerHeight, Math.floor(window.innerHeight * 0.55));
}

/** Gắn URL tạm chỉ trong lúc ảnh còn trong bản nháp. */
function DraftImage({ image }: { image: File }) {
  const [imageUrl, setImageUrl] = useState('');
  useEffect(() => {
    const objectUrl = URL.createObjectURL(image);
    setImageUrl(objectUrl);
    return () => URL.revokeObjectURL(objectUrl);
  }, [image]);
  return imageUrl ? <img className="chat-draft-image" {...{ [imageSourceAttribute]: imageUrl }} alt={image.name} /> : null;
}

/** Gắn form thật với composer và chỉ gửi tối đa một request cho mỗi lần submit. */
export function ChatComposer(properties: ChatComposerProperties) {
  const {
    client, projectId, projectLabel, children, models, profiles, lanes, preferredModel, fast, onFastChange,
    activeRun, canCompact, runningModel, contextUsage, onSend, onOptions, onOpenAccounts, onVoiceDraft, onStop, onCompact,
  } = properties;
  const initialStoredSelection = useRef<StoredComposerSelection | null>(readStoredComposerSelection(projectId));
  const previousPreferredModel = useRef<{ model: string; effort: string } | undefined>(preferredModel);
  const [draft, setDraft] = useState('');
  const [selectedModel, setSelectedModel] = useState(
    () => initialStoredSelection.current?.model || preferredModel?.model || '',
  );
  const [selectedEffort, setSelectedEffort] = useState(
    () => initialStoredSelection.current?.effort || preferredModel?.effort || 'high',
  );
  const [mode, setMode] = useState<ChatOptions['mode']>(
    () => initialStoredSelection.current?.mode ?? 'plan_only',
  );
  const [profileId, setProfileId] = useState(
    () => initialStoredSelection.current?.profileId ?? '',
  );
  const [laneId, setLaneId] = useState('');
  const [images, setImages] = useState<File[]>([]);
  const [fileReferences, setFileReferences] = useState<string[]>([]);
  const [suggestions, setSuggestions] = useState<string[]>([]);
  const [submitting, setSubmitting] = useState(false);
  const [composerHeight, setComposerHeight] = useState(72);
  const [imageError, setImageError] = useState('');
  const [showContextDetails, setShowContextDetails] = useState(false);
  const submission = useRef(false);
  const manualComposerHeight = useRef(72);
  const composerDrag = useRef<AbortController | null>(null);

  const activePoolProfiles = profiles.filter((entry) =>
    entry.status === 'ACTIVE' &&
    (entry.provider === 'codex' || entry.provider === 'antigravity') &&
    entry.policyStatus !== 'BLOCKED' &&
    entry.policyStatus !== 'DENIED',
  );
  const scopedProfiles = activePoolProfiles.filter((entry) =>
    !entry.projectId || entry.projectId === 'global-account-pool' || entry.projectId === projectId,
  );
  const candidateProfiles = scopedProfiles.length > 0 ? scopedProfiles : activePoolProfiles;
  const choicesByProfileId = buildChoicesByProfileId(candidateProfiles, models);

  /** Tìm hồ sơ hỗ trợ trực tiếp model đang chọn khi chưa có profileId hợp lệ. */
  const modelMatchingProfile = selectedModel
    ? candidateProfiles.find((entry) =>
      (choicesByProfileId.get(entry.profileId) ?? []).some(
        (choice) => choice.modelId === selectedModel && choice.status === 'AVAILABLE',
      ),
    ) ?? candidateProfiles.find((entry) =>
      models.some((modelEntry) => modelEntry.value === selectedModel && modelEntry.provider === entry.provider),
    )
    : undefined;
  const profile = candidateProfiles.find((entry) => entry.profileId === profileId)
    ?? modelMatchingProfile
    ?? candidateProfiles[0];

  const activeProfileChoices = profile ? (choicesByProfileId.get(profile.profileId) ?? []) : [];
  const activeProfileAvailableChoices = activeProfileChoices.filter((choice) => choice.status === 'AVAILABLE');
  const activeChoice = activeProfileAvailableChoices.find((choice) => choice.modelId === selectedModel)
    ?? activeProfileAvailableChoices[0];
  const availableEfforts = availableEffortsForChoice(activeChoice);
  const effort = resolveEffortForChoice(activeChoice, selectedEffort);

  const modelGroups: ComposerModelGroup[] = [];
  for (const provider of supportedComposerProviders) {
    const providerProfiles = candidateProfiles.filter((entry) => entry.provider === provider);
    if (providerProfiles.length === 0) continue;
    const providerModelOrder = new Map<string, string>();
    for (const providerProfile of providerProfiles) {
      for (const choice of choicesByProfileId.get(providerProfile.profileId) ?? []) {
        if (!providerModelOrder.has(choice.modelId)) providerModelOrder.set(choice.modelId, choice.label);
      }
    }
    for (const modelEntry of models) {
      if (modelEntry.provider === provider && !providerModelOrder.has(modelEntry.value)) {
        providerModelOrder.set(modelEntry.value, modelEntry.label);
      }
    }
    const groupOptions: ComposerModelOption[] = [];
    for (const [modelId, defaultLabel] of providerModelOrder.entries()) {
      if (profile && profile.provider === provider) {
        const choice = activeProfileChoices.find((entry) => entry.modelId === modelId);
        if (choice?.status === 'AVAILABLE') {
          groupOptions.push({ value: modelId, label: choice.label, disabled: false, title: choice.label });
        } else {
          const status: ModelAvailabilityStatus = choice?.status
            ?? (profile.capabilities == null ? 'ENTITLEMENT_UNVERIFIED' : 'UNSUPPORTED_BY_ACCOUNT');
          const disabledLabel = formatDisabledModelOptionLabel(
            choice?.label ?? defaultLabel,
            status,
            choice?.reasonMessage,
          );
          groupOptions.push({ value: modelId, label: disabledLabel, disabled: true, title: disabledLabel });
        }
      } else {
        const availableOtherChoice = providerProfiles
          .flatMap((entry) => choicesByProfileId.get(entry.profileId) ?? [])
          .find((entry) => entry.modelId === modelId && entry.status === 'AVAILABLE');
        if (availableOtherChoice) {
          groupOptions.push({
            value: modelId,
            label: availableOtherChoice.label,
            disabled: false,
            title: availableOtherChoice.label,
          });
        } else {
          const unavailableOtherChoice = providerProfiles
            .flatMap((entry) => choicesByProfileId.get(entry.profileId) ?? [])
            .find((entry) => entry.modelId === modelId);
          const status: ModelAvailabilityStatus = unavailableOtherChoice?.status ?? 'UNSUPPORTED_BY_ACCOUNT';
          const disabledLabel = formatDisabledModelOptionLabel(
            unavailableOtherChoice?.label ?? defaultLabel,
            status,
            unavailableOtherChoice?.reasonMessage,
          );
          groupOptions.push({ value: modelId, label: disabledLabel, disabled: true, title: disabledLabel });
        }
      }
    }
    if (groupOptions.length > 0) {
      modelGroups.push({
        provider,
        label: providerDisplayLabel(provider),
        options: groupOptions,
      });
    }
  }

  const eligibleLanes = lanes.filter((lane) => lane.role === 'EXECUTOR' && lane.status !== 'INTEGRATED' &&
    lane.model === activeChoice?.modelId && lane.effort === effort);
  const selectedLane = eligibleLanes.find((lane) => lane.laneId === laneId) ??
    (eligibleLanes.length === 1 ? eligibleLanes[0] : undefined);

  const canUseFast = Boolean(profile && isChoiceFastAvailable(activeChoice, effort));
  const slashCommand = draft.trim() === '/status' || draft.trim() === '/compact';
  const hasAvailableSelection = Boolean(profile && activeChoice && activeChoice.status === 'AVAILABLE' && effort);
  const disabled = submitting || !hasAvailableSelection || !projectId || activeRun;

  useEffect(() => {
    const previous = previousPreferredModel.current;
    previousPreferredModel.current = preferredModel;
    if (!preferredModel) return;
    if (previous?.model === preferredModel.model && previous?.effort === preferredModel.effort) return;
    setProfileId('');
    setSelectedModel(preferredModel.model);
    setSelectedEffort(preferredModel.effort);
  }, [preferredModel]);

  /** Ghi bền vững cấu hình đang chọn vào localStorage cho dự án hiện tại. */
  function persistSelection(nextSelection: StoredComposerSelection) {
    writeStoredComposerSelection(projectId, nextSelection);
  }

  /** Đổi tài khoản và tự chuyển sang model/effort khả dụng đầu tiên nếu model hiện tại không được mở. */
  function handleProfileChange(nextProfileId: string) {
    const nextChoices = choicesByProfileId.get(nextProfileId) ?? [];
    const availableNextChoices = nextChoices.filter((choice) => choice.status === 'AVAILABLE');
    const matchingChoice = availableNextChoices.find((choice) => choice.modelId === selectedModel)
      ?? availableNextChoices[0];
    const nextModel = matchingChoice?.modelId ?? '';
    const nextEffort = resolveEffortForChoice(matchingChoice, effort);
    const nextFast = isChoiceFastAvailable(matchingChoice, nextEffort) && fast;
    if (!nextFast && fast) onFastChange(false);
    setProfileId(nextProfileId);
    setSelectedModel(nextModel);
    if (nextEffort) setSelectedEffort(nextEffort);
    persistSelection({
      profileId: nextProfileId,
      model: nextModel,
      effort: nextEffort || selectedEffort,
      mode,
      fast: nextFast,
    });
  }

  /** Đổi model và tự chuyển hồ sơ hợp lệ khi người dùng chọn model khả dụng ở nhóm nhà cung cấp khác. */
  function handleModelChange(nextModelId: string) {
    const choiceOnCurrentProfile = activeProfileAvailableChoices.find((choice) => choice.modelId === nextModelId);
    let nextProfileId = profile?.profileId ?? '';
    let resolvedChoice = choiceOnCurrentProfile;
    if (!resolvedChoice) {
      for (const candidateProfile of candidateProfiles) {
        const candidateChoice = (choicesByProfileId.get(candidateProfile.profileId) ?? [])
          .find((choice) => choice.modelId === nextModelId && choice.status === 'AVAILABLE');
        if (candidateChoice) {
          nextProfileId = candidateProfile.profileId;
          resolvedChoice = candidateChoice;
          break;
        }
      }
    }
    const nextEffort = resolveEffortForChoice(resolvedChoice, effort);
    const nextFast = isChoiceFastAvailable(resolvedChoice, nextEffort) && fast;
    if (!nextFast && fast) onFastChange(false);
    setSelectedModel(nextModelId);
    if (nextProfileId) setProfileId(nextProfileId);
    if (nextEffort) setSelectedEffort(nextEffort);
    persistSelection({
      profileId: nextProfileId,
      model: nextModelId,
      effort: nextEffort || selectedEffort,
      mode,
      fast: nextFast,
    });
  }

  /** Đổi mức suy luận trong phạm vi được hỗ trợ và lưu lại cho dự án. */
  function handleEffortChange(nextEffort: string) {
    const nextFast = isChoiceFastAvailable(activeChoice, nextEffort) && fast;
    if (!nextFast && fast) onFastChange(false);
    setSelectedEffort(nextEffort);
    persistSelection({
      profileId: profile?.profileId ?? profileId,
      model: activeChoice?.modelId ?? selectedModel,
      effort: nextEffort,
      mode,
      fast: nextFast,
    });
  }

  /** Đổi chế độ chạy và lưu lại cho dự án. */
  function handleModeChange(nextMode: ChatOptions['mode']) {
    setMode(nextMode);
    persistSelection({
      profileId: profile?.profileId ?? profileId,
      model: activeChoice?.modelId ?? selectedModel,
      effort: effort || selectedEffort,
      mode: nextMode,
      fast: canUseFast && fast,
    });
  }

  /** Bật hoặc tắt chế độ Fast 1.5x và lưu bền vững lựa chọn theo dự án. */
  function handleFastToggle() {
    if (!canUseFast) return;
    const nextFast = !fast;
    onFastChange(nextFast);
    persistSelection({
      profileId: profile?.profileId ?? profileId,
      model: activeChoice?.modelId ?? selectedModel,
      effort: effort || selectedEffort,
      mode,
      fast: nextFast,
    });
  }

  // Đổi phiên có thể tháo composer trước khi người dùng nhả chuột.
  useEffect(() => () => composerDrag.current?.abort(), []);

  /** Lấy cấu hình tại thời điểm bấm gửi hoặc sửa tin, theo capability và lane đang còn hiệu lực. */
  function selectedOptions(): ChatOptions | null {
    if (!activeChoice || !profile || !effort || (mode === 'workspace_write' && !selectedLane)) return null;
    return {
      model: activeChoice.modelId, effort, mode, profileId: profile.profileId, fast: canUseFast && fast,
      ...(mode === 'workspace_write' && selectedLane ? { laneId: selectedLane.laneId } : {}),
    };
  }
  useEffect(() => {
    onOptions(selectedOptions());
  });

  useEffect(() => {
    const match = /(?:^|\s)@([^\s@]*)$/u.exec(draft);
    if (!projectId || !match) { setSuggestions([]); return; }
    const controller = new AbortController();
    const timer = window.setTimeout(() => {
      void client.request(endpoint('/api/project/files', { projectId, q: match[1] ?? '', limit: '8' }), { signal: controller.signal })
        .then((result) => {
          if (!controller.signal.aborted && isRecord(result) && isList(result.suggestions, isNonemptyText)) {
            setSuggestions(result.suggestions);
          }
        }).catch(() => { if (!controller.signal.aborted) setSuggestions([]); });
    }, 160);
    return () => { window.clearTimeout(timer); controller.abort(); };
  }, [client, projectId, draft]);

  /** Dùng cờ đồng bộ vì hai lần submit có thể tới trước khi React cập nhật disabled. */
  async function submit(text = draft) {
    const command = text.trim() === '/status' || text.trim() === '/compact';
    if (submission.current || (disabled && !command) || (!text.trim() && !images.length)) return;
    submission.current = true;
    setSubmitting(true);
    try {
      const accepted = await onSend(text, images, selectedOptions(), fileReferences);
      if (accepted) {
        setDraft(''); setImages([]); setFileReferences([]);
        setComposerHeight(manualComposerHeight.current);
      }
    } finally {
      submission.current = false;
      setSubmitting(false);
    }
  }

  /** Dùng cùng giới hạn tải ảnh cho thao tác chọn tệp và dán từ clipboard. */
  function attachImages(files: File[]) {
    const supported = files.filter((file) => ['image/png', 'image/jpeg', 'image/webp'].includes(file.type) &&
      file.size > 0 && file.size <= 5 * 1024 * 1024);
    setImageError(files.length === supported.length ? '' : 'Chọn ảnh PNG, JPEG hoặc WebP không quá 5 MiB.');
    setImages((previousValue) => [...previousValue, ...supported]);
  }

  /** Ghi chiều cao chỉnh tay để tự giãn có thể quay về đúng mức Owner đã chọn. */
  function resizeComposer(height: number) {
    const boundedHeight = Math.max(minimumComposerHeight, Math.min(maximumComposerHeight(), height));
    manualComposerHeight.current = boundedHeight;
    setComposerHeight(boundedHeight);
  }

  /** Đo nội dung ở chiều cao tối thiểu để ô nhập có thể tự co sau khi xóa chữ. */
  function resizeForContent(input: HTMLTextAreaElement) {
    const previousHeight = input.style.height;
    input.style.height = `${minimumComposerHeight}px`;
    const contentHeight = input.scrollHeight + input.offsetHeight - input.clientHeight;
    input.style.height = previousHeight;
    setComposerHeight(Math.min(maximumComposerHeight(), Math.max(manualComposerHeight.current, contentHeight)));
  }

  const visibleComposerHeight = Math.min(maximumComposerHeight(), composerHeight);
  const totalModelOptions = modelGroups.reduce((count, group) => count + group.options.length, 0);
  return <>
    <header className="view-header">
      <div><div className="kicker">{projectLabel}</div><h2>Chat Orchestrator</h2></div>
      <div className="context-summary">
        <button type="button" className="context-button" data-testid="context-usage" title="Chi tiết ngữ cảnh"
          aria-expanded={showContextDetails} onClick={() => setShowContextDetails(!showContextDetails)}>Ngữ cảnh · {contextUsage ?
          `${tokenNumberFormatter.format(contextUsage.usedTokens)} / ${tokenNumberFormatter.format(contextUsage.maximumTokens)} (${Math.round(contextUsage.usedTokens / contextUsage.maximumTokens * 100)}% · ${contextUsage.source})` :
          'Chưa có số liệu tin cậy'}</button>
        {showContextDetails && <p className="card context-details small muted">{contextUsage ?
          'Số token đã dùng và giới hạn ngữ cảnh do phiên CLI đang chạy báo về.' :
          'Số token sẽ hiện khi phiên CLI đang chạy báo về dữ liệu ngữ cảnh.'}</p>}
      </div>
    </header>
    <div className="execution-bar">
      <span className={`execution-badge${activeRun ? ' running' : ''}`} data-testid="running-model">
        Đang chạy · {activeRun ? runningModel ?? 'Chưa có số liệu' : 'Không có lượt đang chạy'}</span>
      <span className="execution-badge" data-testid="next-model">Lượt kế tiếp · {activeChoice ?
        `${activeChoice.modelId} · ${effort}` : 'Chưa chọn model'}</span>
    </div>
    {children}
    <div className="composer-area">
      {!candidateProfiles.length && !models.length && <div className="notice warning composer-empty-pool" data-testid="composer-empty-pool-notice">
        <span>Chưa có tài khoản khả dụng.</span>
        <button type="button" className="compact-button" data-testid="composer-add-account-cta" onClick={onOpenAccounts}>Thêm tài khoản</button>
      </div>}
      <form className="composer chat-composer" data-testid="chat-composer"
        onSubmit={(event) => {
          event.preventDefault();
          const text = new FormData(event.currentTarget).get('prompt');
          if (typeof text === 'string') void submit(text);
        }}>
        <div role="separator" aria-label="Đổi chiều cao vùng soạn tin" aria-orientation="horizontal"
          aria-valuemin={minimumComposerHeight} aria-valuemax={maximumComposerHeight()} aria-valuenow={visibleComposerHeight}
          tabIndex={0} data-testid="composer-resizer" className="composer-resizer"
          onKeyDown={(event) => {
            if (event.key !== 'ArrowUp' && event.key !== 'ArrowDown') return;
            event.preventDefault();
            resizeComposer(visibleComposerHeight + (event.key === 'ArrowUp' ? 16 : -16));
          }} onPointerDown={(event) => {
            if (event.button !== 0 || !event.isPrimary) return;
            event.preventDefault();
            const target = event.currentTarget;
            target.focus({ preventScroll: true });
            const startingPointerHeight = event.clientY;
            const pointerIdentifier = event.pointerId;
            composerDrag.current?.abort();
            const dragController = new AbortController();
            composerDrag.current = dragController;
            const listenerOptions = { signal: dragController.signal };
            /** Tính chiều cao mới từ vị trí ban đầu để các bước kéo cộng đúng một lần. */
            function resize(pointer: PointerEvent) {
              if (pointer.pointerId === pointerIdentifier) {
                resizeComposer(visibleComposerHeight + startingPointerHeight - pointer.clientY);
              }
            }
            /** Gỡ các listener khi lượt kéo kết thúc hoặc cửa sổ mất focus. */
            function stopDrag() {
              dragController.abort();
              composerDrag.current = null;
            }
            /** Chỉ kết thúc lượt kéo khi đúng con trỏ được nhả hoặc bị hủy. */
            function finishDrag(pointer: PointerEvent) {
              if (pointer.pointerId === pointerIdentifier) stopDrag();
            }
            window.addEventListener('pointermove', resize, listenerOptions);
            window.addEventListener('pointerup', finishDrag, listenerOptions);
            window.addEventListener('pointercancel', finishDrag, listenerOptions);
            window.addEventListener('blur', stopDrag, listenerOptions);
            try {
              target.setPointerCapture(pointerIdentifier);
            } catch {
              // Listener trên window vẫn nhận thao tác kéo khi capture không khả dụng.
            }
          }} />
        <textarea id="composer-prompt" name="prompt" aria-label="Tin nhắn" value={draft} rows={3}
          style={{ height: `${visibleComposerHeight}px` }}
          aria-describedby="composer-keyboard-hint" placeholder="Giao việc hoặc đặt câu hỏi cho Orchestrator…"
          onPaste={(event) => {
            const files = Array.from(event.clipboardData.files);
            if (files.length) { event.preventDefault(); attachImages(files); }
          }}
          onInput={(event) => {
            setDraft(event.currentTarget.value);
            resizeForContent(event.currentTarget);
          }} onKeyDown={(event) => {
            if (event.key !== 'Enter' || event.nativeEvent.isComposing || event.keyCode === 229) return;
            event.preventDefault();
            if (event.repeat) return;
            if (event.shiftKey || event.ctrlKey) {
              const input = event.currentTarget;
              const start = input.selectionStart;
              input.setRangeText('\n', start, input.selectionEnd, 'end');
              setDraft(input.value);
              resizeForContent(input);
              return;
            }
            void submit(event.currentTarget.value);
          }} />
        {suggestions.length > 0 && <div className="action-row">{suggestions.map((path) =>
          <button type="button" key={path} data-testid="chat-file-option" onClick={() => {
            setDraft((previousValue) => previousValue.replace(/@[^\s@]*$/u, `@${path} `));
            setFileReferences([...new Set([...fileReferences, path])]);
            setSuggestions([]);
            document.getElementById('composer-prompt')?.focus();
          }}>{path}</button>)}</div>}
        {/^\/[a-z]*$/u.test(draft) && ['/status', '/compact', '/plan', '/review'].filter((command) => command.startsWith(draft))
          .map((command) => <button key={command} type="button" data-testid="chat-slash-option"
            onClick={() => { setDraft(command); document.getElementById('composer-prompt')?.focus(); }}>{command}</button>)}
        {!!images.length && <div className="action-row draft-images">{images.map((image, index) => <div key={`${image.name}-${index}`} className="draft-image">
            <DraftImage image={image} />
            <button type="button" onClick={() => setImages(images.filter((_, position) => position !== index))}>Bỏ {image.name}</button>
          </div>)}</div>}
        {imageError && <p className="composer-note" role="alert">{imageError}</p>}
        <div className="composer-toolbar">
          <label className="composer-field"><span>Chế độ</span><select data-testid="composer-mode" value={mode} onChange={(event) => {
            const value = event.currentTarget.value;
            if (value === 'plan_only' || value === 'auto_orchestrate' || value === 'workspace_write') handleModeChange(value);
          }}>
            <option value="auto_orchestrate">Auto-Orchestrate</option>
            <option value="plan_only">Plan Only</option>
            <option value="workspace_write">Workspace Write</option>
          </select></label>
          <label className="composer-field"><span>Model</span><select data-testid="composer-model" value={activeChoice?.modelId ?? ''}
            disabled={!totalModelOptions} onChange={(event) => handleModelChange(event.currentTarget.value)}>
            {!totalModelOptions && <option value="">Chưa có model khả dụng</option>}
            {totalModelOptions > 0 && !activeChoice && <option value="" disabled>Chưa có model khả dụng cho tài khoản này</option>}
            {modelGroups.map((group) => <optgroup key={group.provider} label={group.label}>
              {group.options.map((option) => <option key={`${group.provider}:${option.value}`} value={option.value}
                disabled={option.disabled} title={option.title}>{option.label}</option>)}
            </optgroup>)}
          </select></label>
          <label className="composer-field"><span>Mức suy luận</span><select data-testid="composer-effort" value={effort}
            disabled={!activeChoice || availableEfforts.length === 0} onChange={(event) => handleEffortChange(event.currentTarget.value)}>
            {availableEfforts.length === 0 && <option value="">Chưa có mức suy luận</option>}
            {availableEfforts.map((value) => <option key={value} value={value}>{value}</option>)}
          </select></label>
          {candidateProfiles.length > 0 && <label className="composer-field"><span>Tài khoản</span><select data-testid="composer-profile"
            value={profile?.profileId ?? ''} onChange={(event) => handleProfileChange(event.currentTarget.value)}>
            {candidateProfiles.map((account) => <option key={account.profileId} value={account.profileId}>
              {account.displayLabel ?? account.profileId}
            </option>)}
          </select></label>}
          {mode === 'workspace_write' && <label className="composer-field"><span>Làn</span><select data-testid="composer-lane" value={selectedLane?.laneId ?? ''}
            onChange={(event) => setLaneId(event.currentTarget.value)}>
            <option value="">Chọn làn được cấp quyền</option>
            {eligibleLanes.map((lane) => <option key={lane.laneId} value={lane.laneId}>{lane.laneId}</option>)}
          </select></label>}
          <button hidden={!canUseFast} disabled={!canUseFast} data-testid="composer-fast-toggle" type="button"
            aria-pressed={canUseFast && fast} onClick={() => handleFastToggle()}>Fast 1.5x</button>
          <div className="composer-actions">
            <button type="button" className="icon-button" title="Bản nháp giọng nói" aria-label="Bản nháp giọng nói"
              data-testid="chat-voice-draft" onClick={onVoiceDraft}><DesktopIcon name="microphone" /></button>
            <label className="compact-button attach-button"><DesktopIcon name="attach" />Đính kèm ảnh
              <input className="visually-hidden-file-input" type="file" accept="image/png,image/jpeg,image/webp" multiple
                data-testid="chat-image-input" onChange={(event) => {
                  attachImages(Array.from(event.currentTarget.files ?? []));
                  event.currentTarget.value = '';
                }} /></label>
            <button type="button" disabled={!canCompact} onClick={onCompact} data-testid="btn-compact-chat">Nén ngữ cảnh</button>
            <button type="button" disabled={!activeRun} onClick={onStop} data-testid="btn-stop-chat">Dừng</button>
            <button className="primary" type="submit" data-testid="btn-send-chat" disabled={disabled && !slashCommand}>Gửi</button>
          </div>
        </div>
        <p className="composer-note muted" id="composer-keyboard-hint">Enter để gửi · Shift+Enter hoặc Ctrl+Enter để xuống dòng</p>
      </form>
    </div>
  </>;
}

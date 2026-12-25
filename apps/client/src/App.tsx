import {
  Suspense,
  lazy,
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type CSSProperties,
  type PointerEvent as ReactPointerEvent,
} from 'react';
import { ArrowLeft, FolderOpen, Maximize2, Minimize2, X } from 'lucide-react';
import type {
  ApplyPreview,
  ArtifactPreview,
  Bootstrap,
  CharacterProfile,
  CommandResult,
  ForgetLifeInput,
  HostAPI,
  PartnerDialogueReference,
  ProjectNoteSource,
  ProjectSnapshot,
  SubmitInput,
} from '@astrisle/contracts';
import { DEFAULT_CHARACTERS } from '@astrisle/contracts';
import type { StudioDistrict } from './StudioCamera';
import { ArtifactWebSources } from './ArtifactReview';
import { ArtifactSourceExport } from './ArtifactSourceExport';
import { artifactVersionFamilies } from '../../../packages/artifacts/src/history';
import { DailyNewsPanel, supportsDailyNews } from './DailyNewsPanel';
import { ErrorBoundary } from './ErrorBoundary';
import { PartnerDialogue, type DialogueTarget } from './PartnerDialogue';
import { WritebackPreview } from './WritebackHistory';
import type { CharacterFocus, Panel } from './Scene';
import { useCompletionCelebration } from './celebration';
import { deriveDockAction, syncBootstrapCommission } from './dock-status';
import { islandAppearance } from './islands';
import { resolveEscAction } from './hooks/overlay-shortcuts';
import { useStudioAtmosphere } from './hooks/useStudioAtmosphere';
import { useStudioPreferences } from './hooks/useStudioPreferences';
import { useCommissionDraft } from './hooks/useCommissionDraft';
import { useIslandLife } from './hooks/useIslandLife';
import { islandActivityLabel } from './components/IslandActivity';
import { LifeJournal } from './components/LifeJournal';
import { partnerLabel } from './partner-label';
import { PartnerDetails } from './components/PartnerDetails';
import { Empty, Modal, Status, isDistrict, panelTitles } from './components/StudioPrimitives';
import { TopHud } from './components/TopHud';
import { NavRail } from './components/NavRail';
import { StageControls, StageTitle } from './components/StageHud';
import { FlatWorkbench } from './components/FlatWorkbench';
import { NoticeToast } from './components/NoticeToast';
import { WorkspaceModal } from './components/WorkspaceModal';
import { CommissionModal } from './components/CommissionModal';
import { SettingsPanel } from './components/SettingsPanel';
import {
  ArtifactsPanel,
  EvidencePanel,
  GoalPanel,
  RequestsPanel,
  TasksPanel,
} from './components/CommissionPanels';

const StudioScene = lazy(() => import('./Scene').then((m) => ({ default: m.StudioScene })));
const Archipelago = lazy(() => import('./Archipelago').then((m) => ({ default: m.Archipelago })));
const FALLBACK_CHARACTERS: CharacterProfile[] = [...DEFAULT_CHARACTERS];
type WorkUpdate = { commission: ProjectSnapshot['commission']; running: ReadonlySet<string> };

export function App() {
  const host = window.astrisle;
  const [bootstrap, setBootstrap] = useState<Bootstrap>();
  const bootstrapRef = useRef<Bootstrap>(undefined);
  bootstrapRef.current = bootstrap;
  const [loadError, setLoadError] = useState('');
  const refreshOrder = useRef({ issued: 0, applied: 0 });
  const pendingRefreshes = useRef(new Set<Map<string, WorkUpdate>>());
  const [snapshot, setSnapshot] = useState<ProjectSnapshot>();
  const [commissionId, setCommissionId] = useState('');
  const [loadingCommission, setLoadingCommission] = useState(false);
  const [failedCommissionId, setFailedCommissionId] = useState('');
  const selected = useRef('');

  const receiveSnapshot = useCallback((incoming: ProjectSnapshot) => {
    if (incoming.commission.id !== selected.current) return;
    setLoadingCommission(false);
    setFailedCommissionId('');
    setSnapshot((previous) =>
      previous?.commission.id === incoming.commission.id &&
      previous.lastSequence > incoming.lastSequence
        ? previous
        : incoming,
    );
  }, []);

  const [workspaceId, setWorkspaceId] = useState('');
  const activeIsland = useRef(workspaceId);
  activeIsland.current = workspaceId;
  const drafts = useCommissionDraft();
  const { closeDraft } = drafts;
  const [partner, setPartner] = useState<{ id: string; activity?: string }>();
  const celebration = useCompletionCelebration(snapshot?.commission, workspaceId);
  const [panel, setPanel] = useState<Panel>('goal');
  const [dialogueTarget, setDialogueTarget] = useState<DialogueTarget>();
  const [dialogueSource, setDialogueSource] = useState<{
    target: DialogueTarget;
    panel: 'goal' | 'tasks' | 'evidence';
    id: string;
  }>();
  const dialoguePreviewRequest = useRef(0);
  const [noteSource, setNoteSource] = useState<ProjectNoteSource>();
  const [modal, setModal] = useState<'workspace' | null>(null);
  const [notice, setNotice] = useState('');
  const [noticeIsError, setNoticeIsError] = useState(false);

  const showNotice = useCallback((text: string, isError = false) => {
    setNotice(text);
    setNoticeIsError(Boolean(text && isError));
  }, []);
  const dismissNotice = useCallback(() => showNotice(''), [showNotice]);

  const [busy, setBusy] = useState(false);
  const [preview, setPreview] = useState<ArtifactPreview>();
  const [applyPreview, setApplyPreview] = useState<ApplyPreview>();
  const [accepted, setAccepted] = useState<string[]>([]);
  const [taskId, setTaskId] = useState('');
  const [overview, setOverview] = useState(false);
  const [inspectorOpen, setInspectorOpen] = useState(false);
  const [isResizingInspector, setIsResizingInspector] = useState(false);
  const dailyNewsHeading = useRef<HTMLHeadingElement>(null);
  const dailyNewsTrigger = useRef<HTMLButtonElement | null>(null);
  const dailyNewsNav = useRef<HTMLButtonElement>(null);
  const [navOpen, setNavOpen] = useState(false);
  const [flat, setFlat] = useState(false);
  const [fixed, setFixed] = useState(false);
  const [reset, setReset] = useState(0);

  const prefs = useStudioPreferences(workspaceId, showNotice);
  const atmosphere = useStudioAtmosphere(prefs.lightMode);
  const activePalette = useMemo(
    () => islandAppearance(workspaceId || 'preview', prefs.islandTheme),
    [prefs.islandTheme, workspaceId],
  );

  const [viewpoint, setViewpoint] = useState<CharacterFocus | StudioDistrict>();
  const characterFocus = isDistrict(viewpoint) ? undefined : viewpoint;
  const district = isDistrict(viewpoint) ? viewpoint : undefined;
  const visitObservatory = useCallback(() => {
    setViewpoint('observatory');
    setFixed(false);
  }, []);

  const [reduced, setReduced] = useState(
    () => window.matchMedia?.('(prefers-reduced-motion: reduce)').matches || false,
  );
  useEffect(() => {
    const preference = window.matchMedia?.('(prefers-reduced-motion: reduce)');
    if (!preference) return;
    const changed = (event: MediaQueryListEvent) => setReduced(event.matches);
    preference.addEventListener('change', changed);
    return () => preference.removeEventListener('change', changed);
  }, []);

  const refresh = useCallback(async () => {
    if (!host) return;
    const request = ++refreshOrder.current.issued;
    // A task can finish while the desktop is still loading profiles and provider settings.
    const updates = new Map<string, WorkUpdate>();
    pendingRefreshes.current.add(updates);
    try {
      let next = await host.bootstrap();
      if (!next.characters && host.getCharacters) next.characters = await host.getCharacters();
      if (request < refreshOrder.current.applied) return;
      refreshOrder.current.applied = request;
      for (const { commission, running } of updates.values())
        next = syncBootstrapCommission(next, commission, running) ?? next;
      bootstrapRef.current = next;
      setLoadError('');
      setBootstrap(next);
      setWorkspaceId((current) => current || next.workspaces[0]?.id || '');
    } finally {
      pendingRefreshes.current.delete(updates);
    }
  }, [host]);

  const loadStudio = useCallback(() => {
    setLoadError('');
    refresh().catch((error) =>
      setLoadError(error instanceof Error ? error.message : String(error)),
    );
  }, [refresh]);
  useEffect(loadStudio, [loadStudio]);

  useEffect(() => {
    selected.current = commissionId;
    setSnapshot(undefined);
    setAccepted([]);
    setPreview(undefined);
    setTaskId('');
    setFailedCommissionId('');
    if (host && commissionId) {
      setLoadingCommission(true);
      host
        .snapshot(commissionId)
        .then((incoming) => {
          receiveSnapshot(incoming);
          if (selected.current === commissionId) setLoadingCommission(false);
        })
        .catch((e) => {
          if (selected.current === commissionId) {
            setLoadingCommission(false);
            setFailedCommissionId(commissionId);
          }
          showNotice(String(e), true);
        });
    } else {
      setLoadingCommission(false);
    }
  }, [commissionId, host, receiveSnapshot, showNotice]);

  useEffect(
    () =>
      host?.onSnapshot((s) => {
        receiveSnapshot(s);
        const running = new Set(
          s.tasks.filter((t) => t.status === 'running').map((t) => t.agentId),
        );
        for (const updates of pendingRefreshes.current)
          updates.set(s.commission.id, { commission: s.commission, running });
        const current = bootstrapRef.current;
        if (!current || !current.commissions.some((c) => c.id === s.commission.id)) {
          void refresh().catch(() => {});
          return;
        }
        setBootstrap((previous) => {
          const next = syncBootstrapCommission(previous, s.commission, running);
          bootstrapRef.current = next;
          return next;
        });
      }),
    [host, refresh, receiveSnapshot],
  );

  useEffect(() => {
    if (!inspectorOpen || !dialogueSource || dialogueSource.target.commissionId !== commissionId)
      return;
    if (panel === 'tasks' && dialogueSource.panel === 'tasks' && taskId === dialogueSource.id) {
      const detail = document.getElementById('focused-task-detail');
      detail?.scrollIntoView?.({ block: 'nearest' });
      detail?.focus();
    }
    if (panel === 'evidence' && dialogueSource.panel === 'evidence') {
      const evidence = document.getElementById(`evidence-${dialogueSource.id}`);
      if (evidence instanceof HTMLDetailsElement) {
        evidence.open = true;
        evidence.querySelector('summary')?.focus();
      }
    }
  }, [commissionId, dialogueSource, inspectorOpen, panel, taskId]);

  useEffect(
    () => () => {
      dialoguePreviewRequest.current++;
    },
    [commissionId, inspectorOpen],
  );

  useEffect(() => {
    if (inspectorOpen && panel === 'dailyNews') {
      dailyNewsHeading.current?.focus({ preventScroll: true });
    }
  }, [inspectorOpen, panel]);

  const closeInspector = useCallback(() => {
    setInspectorOpen(false);
    if (panel === 'dailyNews') {
      const trigger = dailyNewsTrigger.current;
      (trigger?.isConnected ? trigger : dailyNewsNav.current)?.focus({ preventScroll: true });
    }
  }, [panel]);

  // Global Esc dismissal that respects native <dialog open> modals
  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key !== 'Escape' || event.defaultPrevented) return;
      const action = resolveEscAction({
        hasOpenDialog: Boolean(document.querySelector('dialog[open]')),
        navOpen,
        inspectorOpen,
      });
      if (action === 'close-nav') {
        event.preventDefault();
        setNavOpen(false);
      } else if (action === 'close-inspector') {
        event.preventDefault();
        closeInspector();
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [closeInspector, inspectorOpen, navOpen]);

  const resizeCleanupRef = useRef<(() => void) | null>(null);
  useEffect(() => () => resizeCleanupRef.current?.(), []);

  const startInspectorResize = useCallback(
    (event: ReactPointerEvent<HTMLDivElement>) => {
      event.preventDefault();
      resizeCleanupRef.current?.();
      const handle = event.currentTarget;
      const pointerId = event.pointerId;
      handle.setPointerCapture?.(pointerId);
      setIsResizingInspector(true);
      const finish = () => {
        setIsResizingInspector(false);
        window.removeEventListener('pointermove', onMove);
        window.removeEventListener('pointerup', finish);
        window.removeEventListener('pointercancel', finish);
        window.removeEventListener('blur', finish);
        if (handle.hasPointerCapture?.(pointerId)) {
          handle.releasePointerCapture?.(pointerId);
        }
        resizeCleanupRef.current = null;
      };
      const onMove = (moveEvent: PointerEvent) => {
        if (moveEvent.buttons === 0) {
          finish();
          return;
        }
        prefs.setInspectorWidth(window.innerWidth - moveEvent.clientX - 16);
      };
      resizeCleanupRef.current = finish;
      window.addEventListener('pointermove', onMove);
      window.addEventListener('pointerup', finish);
      window.addEventListener('pointercancel', finish);
      window.addEventListener('blur', finish);
    },
    [prefs],
  );

  const run = useCallback(
    async (action: () => Promise<CommandResult | unknown>, success?: string) => {
      setBusy(true);
      try {
        const result = (await action()) as Partial<CommandResult> | undefined;
        if (result && 'ok' in result && !result.ok) {
          if (result.code === 'cancelled') {
            showNotice(result.message || '操作已取消');
            return undefined;
          }
          throw new Error(result.message || '操作未完成');
        }
        showNotice(
          result && 'message' in result
            ? result.message || success || '已保存'
            : success || '已保存',
        );
        await refresh();
        if (host && selected.current) {
          const s = await host.snapshot(selected.current);
          receiveSnapshot(s);
        }
        return result;
      } catch (e) {
        showNotice(e instanceof Error ? e.message : String(e), true);
        return undefined;
      } finally {
        setBusy(false);
      }
    },
    [host, receiveSnapshot, refresh, showNotice],
  );

  const workspace = bootstrap?.workspaces.find((w) => w.id === workspaceId);
  const activeCommission = bootstrap?.commissions.find(
    (c) => c.workspaceId === workspaceId && !['cancelled', 'accepted', 'failed'].includes(c.status),
  );
  const dailyNewsHost = supportsDailyNews(host) ? host : undefined;
  const dailyNewsAvailable = !!workspace && !!dailyNewsHost;
  const openRequests = useMemo(
    () => snapshot?.requests.filter((r) => r.status === 'open') || [],
    [snapshot],
  );
  const dockAction = deriveDockAction(snapshot);
  const showDockJump =
    Boolean(dockAction) &&
    !(
      inspectorOpen &&
      (panel === dockAction!.targetPanel ||
        (panel === 'requests' && dockAction!.targetPanel === 'artifacts'))
    );
  const provider = bootstrap?.provider;
  const characters = bootstrap?.characters ?? FALLBACK_CHARACTERS;
  const workingElsewhere = useMemo(
    () =>
      new Set(
        bootstrap?.runningPartners
          ?.filter((p) => p.workspaceId !== workspaceId)
          .map((p) => p.agentId),
      ),
    [bootstrap?.runningPartners, workspaceId],
  );
  const liveLifeView = useIslandLife(
    overview ? '' : workspaceId || (host ? '' : 'preview'),
    prefs.weatherMode,
    characters,
    snapshot,
    workingElsewhere,
  );
  const [lifeDeletion, setLifeDeletion] = useState<ForgetLifeInput>();
  const lifeView = useMemo(() => {
    if (
      !liveLifeView ||
      lifeDeletion?.workspaceId !== liveLifeView.workspaceId ||
      (liveLifeView.memoryEpoch ?? 0) > lifeDeletion.expectedMemoryEpoch
    )
      return liveLifeView;
    return {
      ...liveLifeView,
      memories:
        lifeDeletion.scope === 'island'
          ? []
          : liveLifeView.memories.filter((event) => event.eventId !== lifeDeletion.eventId),
      appointments: [],
    };
  }, [liveLifeView, lifeDeletion]);
  useEffect(() => {
    if (
      lifeDeletion &&
      liveLifeView?.workspaceId === lifeDeletion.workspaceId &&
      (liveLifeView.memoryEpoch ?? 0) > lifeDeletion.expectedMemoryEpoch
    )
      setLifeDeletion(undefined);
  }, [liveLifeView, lifeDeletion]);
  const forgetLife = useCallback<HostAPI['forgetLife']>(
    async (input) => {
      setLifeDeletion(input);
      let ok = false;
      try {
        const result = await host!.forgetLife(input);
        ok = result.ok;
        return result;
      } finally {
        if (!ok)
          setLifeDeletion((current) =>
            current?.requestId === input.requestId ? undefined : current,
          );
      }
    },
    [host],
  );
  const currentPartners = useMemo(
    () =>
      characters
        .filter((p) => p.id !== 'user')
        .map((p) => ({
          id: p.id,
          name: p.displayName,
          workingElsewhere: workingElsewhere.has(p.id),
        })),
    [characters, workingElsewhere],
  );
  const commissionPartners = useMemo(
    () =>
      snapshot?.commission.id === commissionId
        ? snapshot.agents.filter((agent) => agent.id !== 'user')
        : [],
    [commissionId, snapshot],
  );
  const displayRoster = useMemo(
    () => [
      ...currentPartners,
      ...commissionPartners.filter((agent) => !currentPartners.some((p) => p.id === agent.id)),
    ],
    [commissionPartners, currentPartners],
  );
  const characterName = useCallback(
    (id: string) =>
      id === 'user'
        ? (characters.find((p) => p.id === id)?.displayName ?? '我')
        : partnerLabel(id, displayRoster),
    [characters, displayRoster],
  );
  const activeDialogue =
    dialogueTarget?.commissionId === commissionId &&
    commissionPartners.some((agent) => agent.id === dialogueTarget.partnerId)
      ? dialogueTarget
      : undefined;
  const isLoadingCommission =
    loadingCommission ||
    (Boolean(host && commissionId) && !snapshot && failedCommissionId !== commissionId);
  const panelTitle =
    panel === 'dialogue' && activeDialogue
      ? `与${characterName(activeDialogue.partnerId)}对话`
      : panelTitles[panel];

  const partnerCreated = (profile: CharacterProfile) => {
    refreshOrder.current.applied = ++refreshOrder.current.issued;
    setBootstrap((previous) => {
      if (!previous || previous.characters?.some((entry) => entry.id === profile.id))
        return previous;
      const next = {
        ...previous,
        characters: [...(previous.characters ?? DEFAULT_CHARACTERS), profile],
      };
      bootstrapRef.current = next;
      return next;
    });
    showNotice(`${profile.displayName} 已加入工作室`);
    void refresh().catch(() => {});
  };

  const artifactFamilies = useMemo(
    () => (snapshot ? artifactVersionFamilies(snapshot) : []),
    [snapshot],
  );

  const openArtifactPreview = useCallback(
    async (id: string, expectedVersionId?: string) => {
      if (!host || !snapshot) return;
      const idAtOpen = snapshot.commission.id;
      const request = ++dialoguePreviewRequest.current;
      const fromDialogue = expectedVersionId !== undefined;
      const isCurrent = () =>
        selected.current === idAtOpen && dialoguePreviewRequest.current === request;
      if (!fromDialogue) setBusy(true);
      try {
        const artifact = await host.artifact(id);
        if (
          fromDialogue &&
          (artifact.artifact.versionId !== expectedVersionId ||
            artifact.artifact.commissionId !== idAtOpen)
        ) {
          throw new Error('The preview version does not match the requested reference.');
        }
        if (isCurrent()) {
          setPreview(artifact);
          if (!fromDialogue) showNotice('');
        }
      } catch {
        if (isCurrent()) showNotice('无法读取该版本的成果文件。', true);
      } finally {
        if (!fromDialogue) setBusy(false);
      }
    },
    [host, showNotice, snapshot],
  );

  const handlePreviewArtifact = useCallback(
    (id: string) => {
      void openArtifactPreview(id);
    },
    [openArtifactPreview],
  );

  const requestArtifactRework: HostAPI['requestArtifactRework'] = useCallback(
    async (input) => {
      setBusy(true);
      try {
        const response = await host!.requestArtifactRework(input);
        void host!
          .snapshot(input.commissionId)
          .then(receiveSnapshot)
          .catch(() => {});
        if (response.ok) void refresh().catch(() => {});
        return response;
      } finally {
        setBusy(false);
      }
    },
    [host, receiveSnapshot, refresh],
  );

  const openPanel = useCallback((next: Panel) => {
    if (next === 'dailyNews') {
      dailyNewsTrigger.current =
        document.activeElement instanceof HTMLButtonElement ? document.activeElement : null;
    }
    dialoguePreviewRequest.current++;
    setDialogueSource(undefined);
    setNoteSource(undefined);
    setPanel(next);
    setInspectorOpen(true);
    setNavOpen(false);
  }, []);

  const openTask = useCallback(
    (id: string) => {
      setTaskId(id);
      openPanel('tasks');
    },
    [openPanel],
  );
  const openEvidence = useCallback(() => openPanel('evidence'), [openPanel]);
  const openRequestsPanel = useCallback(() => openPanel('requests'), [openPanel]);
  const openArtifacts = useCallback(() => openPanel('artifacts'), [openPanel]);
  const handleSelectArtifact = useCallback((id: string, checked: boolean) => {
    setAccepted((ids) => (checked ? [...ids, id] : ids.filter((item) => item !== id)));
  }, []);
  const clearAccepted = useCallback(() => setAccepted([]), []);

  const openDialogue = useCallback(
    (partnerId: string) => {
      if (!commissionPartners.some((agent) => agent.id === partnerId)) {
        openPanel('tasks');
        return;
      }
      setDialogueTarget({ commissionId, partnerId });
      openPanel('dialogue');
    },
    [commissionId, commissionPartners, openPanel],
  );

  const openDialogueReference = ({ kind, id }: PartnerDialogueReference) => {
    if (!activeDialogue || !snapshot || selected.current !== activeDialogue.commissionId) return;
    if (kind === 'commission' && id === snapshot.commission.id) {
      openPanel('goal');
      setDialogueSource({ target: activeDialogue, panel: 'goal', id });
      return;
    }
    if (kind === 'task' && snapshot.tasks.some((entry) => entry.id === id)) {
      setTaskId(id);
      openPanel('tasks');
      setDialogueSource({ target: activeDialogue, panel: 'tasks', id });
      return;
    }
    if (kind === 'evidence' && snapshot.evidence.some((entry) => entry.id === id)) {
      openPanel('evidence');
      setDialogueSource({ target: activeDialogue, panel: 'evidence', id });
      return;
    }
    if (kind === 'artifact') {
      const artifact = snapshot.artifacts.find((entry) => entry.versionId === id);
      if (artifact) {
        void openArtifactPreview(artifact.id, artifact.versionId);
        return;
      }
    }
    showNotice('这份引用资料在当前委托中暂不可用。');
  };

  const openPartner = useCallback(
    (id: string, activity?: string) => {
      if (id === 'user') return;
      setPartner({ id, activity });
      openPanel('partner');
    },
    [openPanel],
  );

  const newCommission = (leadAgentId?: string, goal?: string) => {
    if (!workspace) return setModal('workspace');
    drafts.openDraft(workspace.id, leadAgentId, goal);
  };
  const viewCommission = (id: string) => {
    closeDraft();
    setCommissionId(id);
    openPanel('goal');
  };
  const openNoteSource = (source: ProjectNoteSource) => {
    if (
      !bootstrap?.commissions.some(
        (c) => c.id === source.commissionId && c.workspaceId === workspaceId,
      )
    ) {
      showNotice('这份来源在当前岛屿中暂不可用。', true);
      return;
    }
    setCommissionId(source.commissionId);
    openPanel(source.kind === 'review' ? 'evidence' : 'goal');
    setNoteSource(source);
  };
  useEffect(() => {
    if (
      !noteSource ||
      !snapshot ||
      !inspectorOpen ||
      noteSource.commissionId !== commissionId ||
      snapshot.commission.id !== commissionId ||
      snapshot.workspace.id !== workspaceId
    )
      return;
    setNoteSource(undefined);
    if (noteSource.kind === 'acceptance') {
      const artifact = snapshot.artifacts.find((item) => item.versionId === noteSource.id);
      if (artifact) {
        void openArtifactPreview(artifact.id, noteSource.id);
        return;
      }
    } else if (noteSource.kind === 'commission') {
      document.querySelector('.goal-summary')?.scrollIntoView({ block: 'nearest' });
      if (snapshot.commission.revision !== noteSource.revision)
        showNotice(`原笔记引用修订 ${noteSource.revision}，当前显示最新修订。`);
      return;
    } else {
      const prefix = noteSource.kind === 'review' ? 'evidence' : 'plan';
      const record = document.getElementById(`${prefix}-${noteSource.id}`);
      if (record instanceof HTMLDetailsElement) {
        record.open = true;
        record.querySelector('summary')?.focus();
        return;
      }
    }
    showNotice('找不到原笔记引用的记录。', true);
  }, [
    noteSource,
    snapshot,
    commissionId,
    workspaceId,
    inspectorOpen,
    openArtifactPreview,
    showNotice,
  ]);
  const submitDraft = async (payload?: Omit<SubmitInput, 'requestId'>) => {
    if (!host || !workspace) return;
    const result = payload
      ? await drafts.submit(payload, host.submit)
      : await drafts.retry(host.submit);
    if (!result) return;
    if (result.ok && result.commissionId && activeIsland.current === workspace.id) {
      viewCommission(result.commissionId);
      showNotice('委托已提交');
    }
    // Refresh failures do not invalidate an already received submit receipt.
    void refresh().catch(() => showNotice('暂时无法更新工作室列表，请稍后重试。', true));
  };

  const switchWorkspace = useCallback(
    (id: string) => {
      closeDraft();
      setPartner(undefined);
      setPanel('goal');
      setNoteSource(undefined);
      selected.current = '';
      setSnapshot(undefined);
      setWorkspaceId(id);
      setCommissionId('');
      setInspectorOpen(false);
      setNavOpen(false);
    },
    [closeDraft],
  );

  const selectWorkspaceAndEnter = useCallback(
    (id: string) => {
      switchWorkspace(id);
      setOverview(false);
    },
    [switchWorkspace],
  );

  const showOverview = useCallback(() => {
    setOverview(true);
    setInspectorOpen(false);
    setNavOpen(false);
  }, []);

  const toggleNav = useCallback(() => {
    setNavOpen((previous) => {
      const next = !previous;
      if (next && window.innerWidth < 1000) setInspectorOpen(false);
      return next;
    });
  }, []);

  const studioStyle = {
    '--inspector-width': `${prefs.inspectorWidth}px`,
  } as CSSProperties;

  return (
    <div
      className={`studio ${inspectorOpen ? 'inspector-open' : ''} ${prefs.inspectorWidth > 480 ? 'inspector-wide' : ''} ${navOpen ? 'navigator-open' : ''}`}
      data-atmosphere={atmosphere}
      data-island-accent={activePalette.id}
      style={studioStyle}
    >
      <TopHud
        workspaces={bootstrap?.workspaces}
        workspaceId={workspaceId}
        overview={overview}
        connected={Boolean(host)}
        busy={busy}
        inspectorOpen={inspectorOpen}
        onShowOverview={showOverview}
        onSelectWorkspace={selectWorkspaceAndEnter}
        onCreateWorkspace={() => setModal('workspace')}
        onOpenSettings={() => openPanel('settings')}
        onToggleInspector={(trigger) => {
          if (!inspectorOpen && panel === 'dailyNews') {
            dailyNewsTrigger.current = trigger;
          }
          setInspectorOpen((previous) => {
            const next = !previous;
            if (next && window.innerWidth < 1000) setNavOpen(false);
            return next;
          });
        }}
      />
      <NavRail
        bootstrap={bootstrap}
        workspaceId={workspaceId}
        workspace={workspace}
        commissionId={commissionId}
        connected={Boolean(host)}
        busy={busy}
        navOpen={navOpen}
        inspectorOpen={inspectorOpen}
        panel={panel}
        openRequestCount={openRequests.length}
        dailyNewsAvailable={dailyNewsAvailable}
        dailyNewsNavRef={dailyNewsNav}
        onShowOverview={showOverview}
        onToggleNav={toggleNav}
        onCloseNav={() => setNavOpen(false)}
        onSelectWorkspace={selectWorkspaceAndEnter}
        onNewWorkspace={() => setModal('workspace')}
        onNewCommission={() => newCommission()}
        onSelectCommission={viewCommission}
        onOpenPanel={openPanel}
      />
      <main
        className={`stage ${!flat && !characterFocus ? 'stage-cosmic' : ''} ${!flat && characterFocus ? 'stage-closeup' : ''}`}
        data-testid="island-stage"
      >
        {!flat && (
          <StageTitle
            overview={overview}
            flat={flat}
            characterFocus={characterFocus}
            district={district}
            snapshot={snapshot}
            workspace={workspace}
            characters={characters}
            characterName={characterName}
            lightMode={prefs.lightMode}
            weatherMode={prefs.weatherMode}
            weatherMuted={prefs.weatherMuted}
            celebrationBurst={celebration.burst}
            onLightMode={prefs.changeLightMode}
            onWeatherMode={prefs.changeWeatherMode}
            onWeatherMuted={prefs.changeWeatherMuted}
            onCelebrate={celebration.celebrate}
          />
        )}
        {host && !bootstrap && !flat ? (
          <div className="scene-loading" role="status">
            {loadError ? (
              <>
                <span>工作室加载失败：{loadError}</span>
                <button type="button" onClick={loadStudio}>
                  重新加载
                </button>
              </>
            ) : (
              '正在读取工作室和角色配置…'
            )}
          </div>
        ) : overview && !flat ? (
          <Suspense fallback={<div className="stage-loading">正在加载星岛场景…</div>}>
            <Archipelago
              quality={prefs.sceneQuality}
              lightMode={prefs.lightMode}
              workspaces={bootstrap?.workspaces || []}
              themeOverrides={prefs.islandThemeOverrides}
              selectedId={workspaceId}
              onSelect={switchWorkspace}
              reduced={reduced}
            />
          </Suspense>
        ) : !flat ? (
          <Suspense fallback={<div className="stage-loading">正在加载星岛场景…</div>}>
            <StudioScene
              quality={prefs.sceneQuality}
              workspaceId={workspaceId || 'preview'}
              themeId={prefs.islandTheme}
              snapshot={snapshot}
              onPanel={openPanel}
              dailyNewsAvailable={dailyNewsAvailable}
              onPartner={openPartner}
              workingElsewhere={workingElsewhere}
              lifeView={lifeView}
              lifeBubbles={prefs.lifeBubbles}
              reduced={reduced}
              reset={reset}
              fixed={fixed}
              focus={characterFocus}
              district={district}
              lightMode={prefs.lightMode}
              weatherMode={prefs.weatherMode}
              weatherMuted={prefs.weatherMuted}
              onVisitObservatory={visitObservatory}
              characters={characters}
              celebration={celebration.burst}
            />
          </Suspense>
        ) : (
          <FlatWorkbench
            overview={overview}
            workspaces={bootstrap?.workspaces || []}
            commissions={bootstrap?.commissions || []}
            workspaceId={workspaceId}
            workspace={workspace}
            islandThemeOverrides={prefs.islandThemeOverrides}
            snapshot={snapshot}
            currentPartners={currentPartners}
            lifeView={lifeView}
            forgetLife={host?.forgetLife ? forgetLife : undefined}
            commissionPartners={commissionPartners}
            openRequestsCount={openRequests.length}
            artifactFamilyCount={artifactFamilies.length}
            dailyNewsAvailable={dailyNewsAvailable}
            connected={Boolean(host)}
            busy={busy}
            characterName={characterName}
            onSelectWorkspace={switchWorkspace}
            onEnterIsland={() => {
              setOverview(false);
              setReset((r) => r + 1);
            }}
            onOpenPanel={openPanel}
            onOpenTask={openTask}
            onOpenDialogue={openDialogue}
            onOpenPartner={openPartner}
            onCreateCommission={() => newCommission()}
          />
        )}
        <StageControls
          overview={overview}
          flat={flat}
          fixed={fixed}
          characterFocus={characterFocus}
          viewpoint={viewpoint}
          bootstrap={bootstrap}
          workspace={workspace}
          snapshot={snapshot}
          characters={characters}
          characterName={characterName}
          dockAction={dockAction}
          showDockJump={showDockJump}
          connected={Boolean(host)}
          busy={busy}
          onResetView={() => {
            setViewpoint(undefined);
            setReset((r) => r + 1);
          }}
          onChangeViewpoint={(next) => {
            setViewpoint(next);
            setFixed(false);
          }}
          onToggleFixed={() => setFixed((v) => !v)}
          onToggleFlat={() => setFlat((v) => !v)}
          onCreateWorkspace={() => setModal('workspace')}
          onEnterIsland={() => {
            setOverview(false);
            setReset((r) => r + 1);
          }}
          onOpenDockPanel={openPanel}
          onCreateCommission={() => newCommission()}
        />
      </main>
      <aside
        className={`inspector ${panel === 'dialogue' ? 'inspector-dialogue' : ''} ${isResizingInspector ? 'is-resizing' : ''}`}
        aria-hidden={!inspectorOpen}
        inert={!inspectorOpen}
        aria-label={panelTitle}
      >
        <div
          className="inspector-resize-handle"
          aria-hidden="true"
          title="拖动调整面板宽度，双击恢复默认"
          onPointerDown={startInspectorResize}
          onDoubleClick={prefs.resetInspectorWidth}
        />
        <header className="inspector-header">
          <div>
            <h2 ref={dailyNewsHeading} tabIndex={panel === 'dailyNews' ? -1 : undefined}>
              {panelTitle}
            </h2>
          </div>
          <div>
            {snapshot && panel !== 'dailyNews' && panel !== 'partner' && (
              <span className="revision">修订 {snapshot.commission.revision}</span>
            )}
            <button
              type="button"
              className="icon-button inspector-wide-toggle"
              aria-label={prefs.isInspectorWide ? '恢复标准面板宽度' : '展开宽屏面板'}
              title={prefs.isInspectorWide ? '恢复标准面板宽度' : '展开宽屏面板'}
              onClick={prefs.toggleInspectorWide}
            >
              {prefs.isInspectorWide ? <Minimize2 size={16} /> : <Maximize2 size={16} />}
            </button>
            <button
              type="button"
              className="icon-button"
              aria-label="收起工作面板"
              onClick={closeInspector}
            >
              <X size={18} />
            </button>
          </div>
        </header>
        <div className="inspector-body">
          <ErrorBoundary resetKey={panel} fallbackTitle="面板内容加载失败">
            {dialogueSource?.target.commissionId === commissionId &&
              dialogueSource.panel === panel && (
                <button
                  className="dialogue-return"
                  type="button"
                  onClick={() => openDialogue(dialogueSource.target.partnerId)}
                >
                  <ArrowLeft size={14} aria-hidden="true" /> 返回对话
                </button>
              )}
            {panel === 'partner' && partner ? (
              inspectorOpen && (
                <PartnerDetails
                  key={`${workspaceId}:${partner.id}`}
                  name={partnerLabel(partner.id, currentPartners)}
                  currentActivity={islandActivityLabel(lifeView, partner.id, characterName)}
                  activityId={
                    lifeView?.activities.find((a) => a.partnerIds.includes(partner.id))?.id
                  }
                  recent={
                    <LifeJournal
                      view={lifeView}
                      partnerId={partner.id}
                      name={characterName}
                      forget={host?.forgetLife ? forgetLife : undefined}
                    />
                  }
                  workingElsewhere={
                    currentPartners.find((p) => p.id === partner.id)?.workingElsewhere
                  }
                  activity={partner.activity}
                  task={snapshot?.tasks.find(
                    (t) => t.agentId === partner.id && t.status === 'running',
                  )}
                  canAssign={Boolean(
                    host && workspace && currentPartners.some((p) => p.id === partner.id),
                  )}
                  assignmentHint={
                    !host
                      ? '在桌面版中可以委托伙伴工作。'
                      : !workspace
                        ? '请先创建或选择一座岛屿。'
                        : '这位伙伴已不在当前名单中。'
                  }
                  canAsk={commissionPartners.some((p) => p.id === partner.id)}
                  onAssign={() => newCommission(partner.id)}
                  onAsk={() => openDialogue(partner.id)}
                />
              )
            ) : panel === 'dailyNews' ? (
              workspace && dailyNewsHost ? (
                inspectorOpen && (
                  <DailyNewsPanel
                    key={workspace.id}
                    host={dailyNewsHost}
                    workspaceId={workspace.id}
                  />
                )
              ) : (
                <Empty title="尚未选择岛屿">选择一座岛屿后，可查看它的日报邮箱。</Empty>
              )
            ) : panel === 'settings' ? (
              <SettingsPanel
                provider={provider}
                busy={busy || (!!host && !bootstrap)}
                reduced={reduced}
                onReduced={setReduced}
                quality={prefs.sceneQuality}
                onQuality={prefs.changeSceneQuality}
                lightMode={prefs.lightMode}
                onLightMode={prefs.changeLightMode}
                weatherMode={prefs.weatherMode}
                onWeatherMode={prefs.changeWeatherMode}
                weatherMuted={prefs.weatherMuted}
                onWeatherMuted={prefs.changeWeatherMuted}
                lifeBubbles={prefs.lifeBubbles}
                onLifeBubbles={prefs.changeLifeBubbles}
                visible={inspectorOpen}
                workspace={workspace}
                commission={
                  bootstrap?.commissions.find(
                    (item) => item.id === commissionId && item.workspaceId === workspace?.id,
                  ) ?? activeCommission
                }
                sequence={snapshot?.lastSequence}
                islandTheme={prefs.islandTheme}
                onIslandTheme={prefs.changeIslandTheme}
                run={run}
                host={host}
                characters={characters}
                onPartnerCreated={partnerCreated}
              />
            ) : !snapshot ? (
              isLoadingCommission ? (
                <div className="empty" role="status">
                  <h3>正在加载委托…</h3>
                  <p>正在读取当前委托的任务、证据与成果状态。</p>
                </div>
              ) : (
                <>
                  <Empty title={host ? '尚未选择委托' : '在桌面版开始协作'}>
                    {host
                      ? '从左侧选择已有委托，或新建一份。'
                      : '浏览器可以浏览岛屿。创建项目和执行任务需要使用桌面版。'}
                  </Empty>
                  {host && (
                    <button type="button" className="primary wide" onClick={() => newCommission()}>
                      {workspace ? '新建委托' : '创建岛屿'}
                    </button>
                  )}
                </>
              )
            ) : (
              <>
                {inspectorOpen && panel === 'dialogue' && activeDialogue && (
                  <PartnerDialogue
                    key={`${activeDialogue.commissionId}:${activeDialogue.partnerId}`}
                    target={activeDialogue}
                    name={characterName(activeDialogue.partnerId)}
                    commission={snapshot.commission.title}
                    ask={provider?.configured ? host?.askPartner : undefined}
                    loadHistory={host?.getPartnerDialogue}
                    supported={Boolean(host?.askPartner)}
                    configured={provider?.configured === true}
                    onBack={() => openPanel('tasks')}
                    onSettings={() => {
                      openPanel('settings');
                      requestAnimationFrame(() =>
                        document.getElementById('model-preferences')?.focus(),
                      );
                    }}
                    onReference={openDialogueReference}
                    onCreateCommission={(question) =>
                      newCommission(activeDialogue.partnerId, question)
                    }
                  />
                )}
                {panel === 'goal' && (
                  <GoalPanel
                    snapshot={snapshot}
                    commissionId={commissionId}
                    busy={busy}
                    host={host}
                    characterName={characterName}
                    provider={provider}
                    onOpenNoteSource={openNoteSource}
                    onOpenTask={openTask}
                    onOpenVersion={openArtifactPreview}
                    onOpenRequests={openRequestsPanel}
                    run={run}
                  />
                )}
                {panel === 'tasks' && (
                  <TasksPanel
                    snapshot={snapshot}
                    commissionPartners={commissionPartners}
                    taskId={taskId}
                    characterName={characterName}
                    onSelectTask={setTaskId}
                    onOpenDialogue={openDialogue}
                    onOpenEvidence={openEvidence}
                  />
                )}
                {panel === 'requests' && (
                  <RequestsPanel
                    snapshot={snapshot}
                    openRequests={openRequests}
                    busy={busy}
                    host={host}
                    characterName={characterName}
                    run={run}
                    onOpenArtifacts={openArtifacts}
                  />
                )}
                {panel === 'evidence' && <EvidencePanel evidence={snapshot.evidence} />}
                {panel === 'artifacts' && (
                  <ArtifactsPanel
                    snapshot={snapshot}
                    commissionId={commissionId}
                    artifactFamilies={artifactFamilies}
                    accepted={accepted}
                    busy={busy}
                    host={host}
                    characterName={characterName}
                    onSelectArtifact={handleSelectArtifact}
                    onClearAccepted={clearAccepted}
                    onPreviewArtifact={handlePreviewArtifact}
                    onOpenTask={openTask}
                    onApplyPreview={setApplyPreview}
                    requestArtifactRework={requestArtifactRework}
                    run={run}
                  />
                )}
              </>
            )}
          </ErrorBoundary>
        </div>
      </aside>
      <NoticeToast notice={notice} isError={noticeIsError} onDismiss={dismissNotice} />
      {modal === 'workspace' && (
        <WorkspaceModal
          busy={busy}
          onClose={() => setModal(null)}
          onCreate={(name, sourcePath) =>
            run(async () => {
              const w = await host!.createWorkspace({ name, sourcePath });
              switchWorkspace(w.id);
              setModal(null);
              setOverview(true);
              setInspectorOpen(false);
            }, '岛屿已创建')
          }
          onChoose={() => host!.chooseDirectory()}
        />
      )}
      {workspace && drafts.workspaceId === workspace.id && drafts.draft && (
        <CommissionModal
          key={workspace.id}
          workspace={workspace}
          activeCommission={activeCommission}
          draft={drafts.draft}
          onChange={drafts.updateDraft}
          onOpenCommission={viewCommission}
          characters={characters}
          busy={busy}
          provider={provider}
          host={host}
          onSettings={() => {
            closeDraft();
            openPanel('settings');
          }}
          onClose={closeDraft}
          onSubmit={submitDraft}
          onRetry={() => submitDraft()}
        />
      )}
      {preview && (
        <Modal title={preview.artifact.name} onClose={() => setPreview(undefined)}>
          <p className="quiet">
            {preview.artifact.relativePath} · {preview.artifact.size.toLocaleString()} 字节
          </p>
          <Status value={preview.artifact.validity} />
          {preview.format === 'text' ? (
            <pre className="artifact-preview">{preview.content || '文件为空'}</pre>
          ) : (
            <p className="panel-intro">此文件为二进制格式，请在系统应用中打开查看。</p>
          )}
          <ArtifactWebSources
            key={preview.artifact.versionId}
            artifact={preview.artifact}
            evidence={snapshot?.evidence ?? []}
          />
          <div className="button-row">
            <button
              type="button"
              disabled={busy}
              onClick={() => run(() => host!.openArtifact(preview.artifact.id))}
            >
              <FolderOpen size={16} />
              在系统中打开
            </button>
          </div>
          <ArtifactSourceExport
            key={preview.artifact.versionId}
            artifact={preview.artifact}
            disabled={busy}
            exportSource={(input) => host!.exportSourceArtifact(input)}
          />
        </Modal>
      )}
      {applyPreview && (
        <Modal
          title={applyPreview.mode === 'rollback' ? '确认恢复写回前的文件' : '确认写回原项目'}
          onClose={() => setApplyPreview(undefined)}
        >
          <WritebackPreview preview={applyPreview} />
          <div className="button-row">
            <button type="button" onClick={() => setApplyPreview(undefined)}>
              返回
            </button>
            <button
              type="button"
              className="primary"
              disabled={
                busy ||
                !applyPreview.supported ||
                applyPreview.conflicts.length > 0 ||
                !applyPreview.changes.length
              }
              onClick={() =>
                run(() => host!.apply(applyPreview.operationId)).then((result) => {
                  if (result) setApplyPreview(undefined);
                })
              }
            >
              {applyPreview.mode === 'rollback' ? '确认恢复' : '确认写回'}{' '}
              {applyPreview.changes.length} 项更改
            </button>
          </div>
        </Modal>
      )}
    </div>
  );
}

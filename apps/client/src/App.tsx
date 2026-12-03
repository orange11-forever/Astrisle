import { Suspense, lazy, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  Archive,
  ArrowLeft,
  ArrowRight,
  Compass,
  FileCheck2,
  FolderOpen,
  Inbox,
  Layers,
  ListTodo,
  Map as MapIcon,
  Maximize2,
  Newspaper,
  PanelRightOpen,
  PartyPopper,
  Plus,
  Settings2,
  Volume2,
  VolumeX,
  X,
  ZoomIn,
} from 'lucide-react';
import astrisleMark from '../../../docs/assets/astrisle-logo.svg';
import type {
  ApplyPreview,
  ArtifactPreview,
  Bootstrap,
  CharacterProfile,
  CommandResult,
  HostAPI,
  PartnerDialogueReference,
  ProjectSnapshot,
} from '@astrisle/contracts';
import { DEFAULT_CHARACTERS } from '@astrisle/contracts';
import type { StudioDistrict } from './StudioCamera';
import type { IslandLightMode } from './island-daylight';
import type { IslandWeatherMode } from './island-weather';
import { ArtifactWebSources } from './ArtifactReview';
import { ArtifactSourceExport } from './ArtifactSourceExport';
import { artifactVersionFamilies } from '../../../packages/artifacts/src/history';
import { DailyNewsPanel, supportsDailyNews } from './DailyNewsPanel';
import { ErrorBoundary } from './ErrorBoundary';
import { PartnerDialogue, type DialogueTarget } from './PartnerDialogue';
import { WritebackPreview } from './WritebackHistory';
import type { SceneQuality } from './render-quality';
import type { CharacterFocus, Panel } from './Scene';
import { useCompletionCelebration } from './celebration';
import { deriveDockAction, syncBootstrapCommission } from './dock-status';
import { islandAppearance, parseIslandThemeOverrides } from './islands';
import type { IslandThemeId } from './islands';
import {
  Empty,
  LightOptions,
  Modal,
  Status,
  WeatherOptions,
  districtNames,
  isDistrict,
  panelTitles,
  statusText,
} from './components/StudioPrimitives';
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

const islandThemeStorageKey = 'astrisle-island-themes';
const lightStorageKey = 'astrisle-island-light-mode';
const weatherModeStorageKey = 'astrisle.weatherMode';
const weatherMutedStorageKey = 'astrisle.weatherMuted';
const validWeatherModes: readonly IslandWeatherMode[] = ['clear', 'auto', 'rain', 'clearing'];

function isIslandWeatherMode(value: string | null): value is IslandWeatherMode {
  return value !== null && (validWeatherModes as readonly string[]).includes(value);
}

export function App() {
  const host = window.astrisle;
  const [bootstrap, setBootstrap] = useState<Bootstrap>();
  const bootstrapRef = useRef<Bootstrap>(undefined);
  bootstrapRef.current = bootstrap;
  const [loadError, setLoadError] = useState('');
  const refreshOrder = useRef({ issued: 0, applied: 0 });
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
  const celebration = useCompletionCelebration(snapshot?.commission, workspaceId);
  const [panel, setPanel] = useState<Panel>('goal');
  const [dialogueTarget, setDialogueTarget] = useState<DialogueTarget>();
  const [dialogueSource, setDialogueSource] = useState<{
    target: DialogueTarget;
    panel: 'goal' | 'tasks' | 'evidence';
    id: string;
  }>();
  const dialoguePreviewRequest = useRef(0);
  const [modal, setModal] = useState<'workspace' | 'commission' | null>(null);
  const [notice, setNotice] = useState('');
  const [noticeIsError, setNoticeIsError] = useState(false);
  const showNotice = useCallback((text: string, isError = false) => {
    setNotice(text);
    setNoticeIsError(Boolean(text && isError));
  }, []);
  const [busy, setBusy] = useState(false);
  const [preview, setPreview] = useState<ArtifactPreview>();
  const [applyPreview, setApplyPreview] = useState<ApplyPreview>();
  const [accepted, setAccepted] = useState<string[]>([]);
  const [taskId, setTaskId] = useState('');
  const [overview, setOverview] = useState(false);
  const [inspectorOpen, setInspectorOpen] = useState(false);
  const dailyNewsHeading = useRef<HTMLHeadingElement>(null);
  const dailyNewsTrigger = useRef<HTMLButtonElement | null>(null);
  const dailyNewsNav = useRef<HTMLButtonElement>(null);
  const [navOpen, setNavOpen] = useState(false);
  const [flat, setFlat] = useState(false);
  const [fixed, setFixed] = useState(false);
  const [islandThemeOverrides, setIslandThemeOverrides] = useState(() => {
    try {
      return parseIslandThemeOverrides(localStorage.getItem(islandThemeStorageKey));
    } catch {
      return new Map<string, IslandThemeId>();
    }
  });
  const islandTheme = islandThemeOverrides.get(workspaceId);
  const changeIslandTheme = (themeId?: IslandThemeId) => {
    const next = new Map(islandThemeOverrides);
    if (themeId) next.set(workspaceId, themeId);
    else next.delete(workspaceId);
    setIslandThemeOverrides(next);
    try {
      localStorage.setItem(islandThemeStorageKey, JSON.stringify(Object.fromEntries(next)));
    } catch {
      showNotice('主题已应用到当前会话。无法保存到本机。');
    }
  };
  const [sceneQuality, setSceneQuality] = useState<SceneQuality>(() => {
    try {
      return localStorage.getItem('astrisle-scene-quality') === 'balanced' ? 'balanced' : 'clear';
    } catch {
      return 'clear';
    }
  });
  const changeSceneQuality = (quality: SceneQuality) => {
    setSceneQuality(quality);
    try {
      localStorage.setItem('astrisle-scene-quality', quality);
    } catch {
      /* Session preference still applies. */
    }
  };
  const [reset, setReset] = useState(0);
  const [lightMode, setLightMode] = useState<IslandLightMode>(() => {
    try {
      const saved = localStorage.getItem(lightStorageKey);
      return saved === 'day' || saved === 'dusk' || saved === 'night' ? saved : 'auto';
    } catch {
      return 'auto';
    }
  });
  const changeLightMode = (mode: IslandLightMode) => {
    setLightMode(mode);
    try {
      localStorage.setItem(lightStorageKey, mode);
    } catch {
      showNotice('天色已应用到当前会话。无法保存到本机。');
    }
  };
  const [weatherMode, setWeatherMode] = useState<IslandWeatherMode>(() => {
    try {
      const saved = localStorage.getItem(weatherModeStorageKey);
      return isIslandWeatherMode(saved) ? saved : 'clear';
    } catch {
      return 'clear';
    }
  });
  const changeWeatherMode = (mode: IslandWeatherMode) => {
    setWeatherMode(mode);
    try {
      localStorage.setItem(weatherModeStorageKey, mode);
    } catch {
      showNotice('天气已应用到当前会话。无法保存到本机。');
    }
  };
  const [weatherMuted, setWeatherMuted] = useState<boolean>(() => {
    try {
      return localStorage.getItem(weatherMutedStorageKey) === 'true';
    } catch {
      return false;
    }
  });
  const changeWeatherMuted = (muted: boolean) => {
    setWeatherMuted(muted);
    try {
      localStorage.setItem(weatherMutedStorageKey, String(muted));
    } catch {
      showNotice('雨声设置已应用到当前会话。无法保存到本机。');
    }
  };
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
    const next = await host.bootstrap();
    if (!next.characters && host.getCharacters) next.characters = await host.getCharacters();
    if (request < refreshOrder.current.applied) return;
    refreshOrder.current.applied = request;
    bootstrapRef.current = next;
    setLoadError('');
    setBootstrap(next);
    setWorkspaceId((current) => current || next.workspaces[0]?.id || '');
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
        const current = bootstrapRef.current;
        if (!current || !current.commissions.some((c) => c.id === s.commission.id)) {
          void refresh().catch(() => {});
          return;
        }
        setBootstrap((previous) => {
          const next = syncBootstrapCommission(previous, s.commission);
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
      document.getElementById('focused-task-detail')?.focus();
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
  const dailyNewsHost = supportsDailyNews(host) ? host : undefined;
  const dailyNewsAvailable = !!workspace && !!dailyNewsHost;
  const openRequests = useMemo(
    () => snapshot?.requests.filter((r) => r.status === 'open') || [],
    [snapshot],
  );
  const dockAction = deriveDockAction(snapshot);
  const showDockJump =
    dockAction &&
    !(
      inspectorOpen &&
      (panel === dockAction.targetPanel ||
        (panel === 'requests' && dockAction.targetPanel === 'artifacts'))
    );
  const provider = bootstrap?.provider;
  const characters = bootstrap?.characters ?? FALLBACK_CHARACTERS;
  const characterName = useCallback(
    (id: string) =>
      characters.find((profile) => profile.id === id)?.displayName ||
      snapshot?.agents.find((agent) => agent.id === id)?.name ||
      id,
    [characters, snapshot],
  );
  const commissionPartners = useMemo(
    () =>
      snapshot?.commission.id === commissionId
        ? snapshot.agents.filter((agent) => agent.id !== 'user')
        : [],
    [commissionId, snapshot],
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
    // A bootstrap read started before this write can still be in flight.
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
  const openArtifacts = useCallback(() => openPanel('artifacts'), [openPanel]);
  const handleSelectArtifact = useCallback((id: string, checked: boolean) => {
    setAccepted((ids) => (checked ? [...ids, id] : ids.filter((item) => item !== id)));
  }, []);
  const clearAccepted = useCallback(() => setAccepted([]), []);
  const closeInspector = () => {
    setInspectorOpen(false);
    if (panel === 'dailyNews') {
      const trigger = dailyNewsTrigger.current;
      (trigger?.isConnected ? trigger : dailyNewsNav.current)?.focus({ preventScroll: true });
    }
  };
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
  const switchWorkspace = useCallback((id: string) => {
    setWorkspaceId(id);
    setCommissionId('');
    setInspectorOpen(false);
    setNavOpen(false);
  }, []);
  const showOverview = () => {
    setOverview(true);
    setInspectorOpen(false);
    setNavOpen(false);
  };
  return (
    <div
      className={`studio ${flat ? 'studio-flat' : ''} ${inspectorOpen ? 'inspector-open' : ''} ${navOpen ? 'navigator-open' : ''}`}
    >
      <header className="topbar">
        <a
          className="brand"
          href="#"
          onClick={(e) => {
            e.preventDefault();
            showOverview();
          }}
          aria-label="Astrisle 星岛工作室"
        >
          <img className="brand-orbit" src={astrisleMark} alt="" width={30} height={30} />
          <span>
            Astrisle<small>星岛工作室</small>
          </span>
        </a>
        <div className="island-switcher">
          <MapIcon size={16} />
          <select
            aria-label="切换岛屿"
            value={workspaceId}
            disabled={!bootstrap?.workspaces.length}
            onChange={(e) => {
              switchWorkspace(e.target.value);
              setOverview(false);
            }}
          >
            <option value="">我的星岛</option>
            {bootstrap?.workspaces.map((w) => (
              <option key={w.id} value={w.id}>
                {w.name}
              </option>
            ))}
          </select>
          <button onClick={showOverview} aria-pressed={overview}>
            群岛总览
          </button>
        </div>
        <div className="top-actions">
          <button
            className="create-island"
            disabled={!host || busy}
            onClick={() => setModal('workspace')}
          >
            <Plus size={15} />
            新建岛屿
          </button>
          <span className={`connection ${host ? 'connected' : ''}`}>
            <i />
            {host ? '桌面已连接' : '浏览器预览（内置角色）'}
          </span>
          <button
            className="icon-button"
            title="工作室设置"
            aria-label="工作室设置"
            onClick={() => openPanel('settings')}
          >
            <Settings2 size={18} />
          </button>
          <button
            className="panel-toggle"
            aria-label={inspectorOpen ? '收起工作面板' : '打开工作面板'}
            aria-expanded={inspectorOpen}
            onClick={(event) => {
              if (!inspectorOpen && panel === 'dailyNews') {
                dailyNewsTrigger.current = event.currentTarget;
              }
              setInspectorOpen((v) => !v);
            }}
          >
            <PanelRightOpen size={17} />
            <span>工作面板</span>
          </button>
        </div>
      </header>
      <aside className="navigator">
        <div className="rail-tools">
          <button aria-label="查看群岛" title="查看群岛" onClick={showOverview}>
            <MapIcon size={19} />
          </button>
          <button
            aria-label="展开项目与委托"
            title="项目与委托"
            aria-expanded={navOpen}
            onClick={() => setNavOpen((v) => !v)}
          >
            <ListTodo size={19} />
          </button>
        </div>
        <div className="project-switch">
          <FolderOpen size={17} />
          <select
            aria-label="选择工作空间"
            value={workspaceId}
            onChange={(e) => switchWorkspace(e.target.value)}
            disabled={!bootstrap?.workspaces.length}
          >
            <option value="">选择工作空间</option>
            {bootstrap?.workspaces.map((w) => (
              <option key={w.id} value={w.id}>
                {w.name}
              </option>
            ))}
          </select>
        </div>
        <button
          className="new-project"
          disabled={!host || busy}
          onClick={() => setModal('workspace')}
        >
          <Plus size={16} />
          新建 / 导入岛屿
        </button>
        <div className="nav-label">
          我的委托
          <button
            className="icon-button"
            disabled={!host || !workspace}
            aria-label="新建委托"
            onClick={() => setModal('commission')}
          >
            <Plus size={15} />
          </button>
        </div>
        <div className="commission-list">
          {bootstrap?.commissions
            .filter((c) => c.workspaceId === workspaceId)
            .map((c) => (
              <button
                key={c.id}
                className={`commission-item ${commissionId === c.id ? 'selected' : ''}`}
                onClick={() => {
                  setCommissionId(c.id);
                  openPanel('goal');
                }}
              >
                <span className={`commission-dot dot-${c.status}`} />
                <span>
                  {c.title}
                  <small>{statusText[c.status] || c.status}</small>
                </span>
              </button>
            ))}
          {!bootstrap?.commissions.some((c) => c.workspaceId === workspaceId) && (
            <p className="nav-empty">暂无委托</p>
          )}
        </div>
        <div className="nav-spacer" />
        <nav aria-label="工作室导航">
          {(
            [
              ['goal', Compass],
              ['tasks', Layers],
              ['requests', Inbox],
              ['dailyNews', Newspaper],
              ['artifacts', Archive],
              ['evidence', FileCheck2],
            ] as const
          )
            .filter(([key]) => key !== 'dailyNews' || dailyNewsAvailable)
            .map(([key, Icon]) => (
              <button
                key={key}
                ref={key === 'dailyNews' ? dailyNewsNav : undefined}
                title={panelTitles[key]}
                aria-label={panelTitles[key]}
                className={panel === key && inspectorOpen ? 'active' : ''}
                onClick={() => openPanel(key)}
              >
                <Icon size={17} />
                {panelTitles[key]}
                {key === 'requests' && openRequests.length > 0 && (
                  <span className="count">{openRequests.length}</span>
                )}
              </button>
            ))}
        </nav>
      </aside>
      <main
        className={`stage ${!flat && !characterFocus ? 'stage-cosmic' : ''}`}
        data-testid="island-stage"
      >
        <div className="stage-title">
          <div>
            <h1>
              {overview
                ? '你的群岛'
                : characterFocus && !flat
                  ? `${characterName(characterFocus)}的角色特写`
                  : district && !flat
                    ? districtNames[district]
                    : snapshot?.commission.title || workspace?.name || '星岛工作室'}
            </h1>
            {!overview && !flat && district === 'observatory' && (
              <div className="observatory-bar">
                <select
                  className="observatory-time"
                  aria-label="观星台天色"
                  value={lightMode}
                  onChange={(event) => changeLightMode(event.target.value as IslandLightMode)}
                >
                  <LightOptions />
                </select>
                <select
                  className="observatory-weather"
                  aria-label="观星台天气"
                  value={weatherMode}
                  onChange={(event) => changeWeatherMode(event.target.value as IslandWeatherMode)}
                >
                  <WeatherOptions />
                </select>
                <button
                  type="button"
                  className="observatory-mute"
                  aria-pressed={weatherMuted}
                  aria-label={weatherMuted ? '开启环境雨声' : '静音环境雨声'}
                  title={weatherMuted ? '开启环境雨声' : '静音环境雨声'}
                  onClick={() => changeWeatherMuted(!weatherMuted)}
                >
                  {weatherMuted ? (
                    <VolumeX size={14} aria-hidden="true" />
                  ) : (
                    <Volume2 size={14} aria-hidden="true" />
                  )}
                </button>
              </div>
            )}
            {!overview && characterFocus && !flat && (
              <p>
                {characters.find((profile) => profile.id === characterFocus)?.model?.filename ||
                  '内置鲸鱼角色'}
              </p>
            )}
          </div>
          {snapshot && !overview && !characterFocus && (
            <div className="stage-actions">
              {snapshot.commission.status === 'accepted' && (
                <button className="celebration-action" onClick={celebration.celebrate}>
                  <PartyPopper size={16} />
                  庆祝一下
                </button>
              )}
              <Status value={snapshot.commission.status} />
            </div>
          )}
        </div>
        {celebration.burst !== null && (
          <div className="completion-note" role="status">
            委托已完成
          </div>
        )}
        {host && !bootstrap && !flat ? (
          <div className="scene-loading" role="status">
            {loadError ? (
              <>
                <span>工作室加载失败：{loadError}</span>
                <button onClick={loadStudio}>重新加载</button>
              </>
            ) : (
              '正在读取工作室和角色配置…'
            )}
          </div>
        ) : overview && !flat ? (
          <Suspense fallback={<div className="stage-loading">正在加载星岛场景…</div>}>
            <Archipelago
              quality={sceneQuality}
              lightMode={lightMode}
              workspaces={bootstrap?.workspaces || []}
              themeOverrides={islandThemeOverrides}
              selectedId={workspaceId}
              onSelect={switchWorkspace}
              reduced={reduced}
            />
          </Suspense>
        ) : !flat ? (
          <Suspense fallback={<div className="stage-loading">正在加载星岛场景…</div>}>
            <StudioScene
              quality={sceneQuality}
              workspaceId={workspaceId || 'preview'}
              themeId={islandTheme}
              snapshot={snapshot}
              onPanel={openPanel}
              dailyNewsAvailable={dailyNewsAvailable}
              onPartner={openDialogue}
              reduced={reduced}
              reset={reset}
              fixed={fixed}
              focus={characterFocus}
              district={district}
              lightMode={lightMode}
              weatherMode={weatherMode}
              weatherMuted={weatherMuted}
              onVisitObservatory={visitObservatory}
              characters={characters}
              celebration={celebration.burst}
            />
          </Suspense>
        ) : (
          <div className="flat-world">
            <Compass size={58} strokeWidth={0.8} />
            <h2>{overview ? '群岛列表' : '工作概览'}</h2>
            {overview && (
              <div className="island-access-list">
                {bootstrap?.workspaces.map((w) => (
                  <button
                    key={w.id}
                    aria-pressed={w.id === workspaceId}
                    onClick={() => switchWorkspace(w.id)}
                  >
                    {w.name}
                    <small className="island-theme-label">
                      {islandAppearance(w.id, islandThemeOverrides.get(w.id)).name}
                    </small>
                  </button>
                ))}
              </div>
            )}
            <p>{snapshot?.commission.goal || '尚未选择委托。'}</p>
            <div className="flat-links">
              <button onClick={() => openPanel('tasks')}>
                <Layers />
                任务 {snapshot?.tasks.length || 0}
              </button>
              <button onClick={() => openPanel('requests')}>
                <Inbox />
                待回复 {openRequests.length}
              </button>
              <button onClick={() => openPanel('artifacts')}>
                <Archive />
                成果 {artifactFamilies.length}
              </button>
              {dailyNewsAvailable && (
                <button onClick={() => openPanel('dailyNews')}>
                  <Newspaper />
                  日报邮箱
                </button>
              )}
            </div>
          </div>
        )}
        {(overview || !flat) && (
          <div
            className={`scene-caption${!overview && !flat && !characterFocus ? ' camera-hint' : ''}`}
          >
            <span className="caption-line" />
            <span>
              {overview
                ? `${bootstrap?.workspaces.length || 0} 座持久岛屿 · 每座对应一个项目`
                : characterFocus && !flat
                  ? `${characterName(characterFocus)} · 拖动旋转，滚轮缩放`
                  : fixed
                    ? '镜头已固定'
                    : '拖动环绕 · 右键平移 · 滚轮缩放 / 单指环绕 · 双指平移缩放'}
            </span>
          </div>
        )}
        <div className="view-controls">
          <button
            aria-label="回到全景"
            title="回到全景"
            onClick={() => {
              setViewpoint(undefined);
              setReset((r) => r + 1);
            }}
          >
            <Maximize2 size={16} />
          </button>
          <span />
          {!flat && !overview && (
            <select
              aria-label="场景视角与角色特写"
              value={viewpoint ?? ''}
              onChange={(event) => {
                setViewpoint((event.target.value || undefined) as typeof viewpoint);
                setFixed(false);
              }}
            >
              <option value="">工作室全景</option>
              {Object.entries(districtNames).map(([id, name]) => (
                <option key={id} value={id}>
                  {name}
                </option>
              ))}
              {characters.map((profile) => (
                <option key={profile.id} value={profile.id}>
                  {profile.displayName}
                </option>
              ))}
            </select>
          )}
          <button
            className={fixed ? 'selected' : ''}
            title="固定镜头"
            aria-label="固定镜头"
            aria-pressed={fixed}
            onClick={() => setFixed((v) => !v)}
          >
            <ZoomIn size={16} />
          </button>
          <button className={flat ? 'selected' : ''} onClick={() => setFlat((v) => !v)}>
            {flat ? '3D 场景' : '2D 模式'}
          </button>
        </div>
        {overview ? (
          <div className="archipelago-dock">
            <div>
              <strong>{workspace?.name || '暂无岛屿'}</strong>
              {workspace && (
                <p>
                  {bootstrap?.commissions.filter((entry) => entry.workspaceId === workspace.id)
                    .length ?? 0}{' '}
                  份委托
                </p>
              )}
            </div>
            <button disabled={!host || busy} onClick={() => setModal('workspace')}>
              <Plus size={15} />
              新建岛屿
            </button>
            {workspace && (
              <button
                className="primary"
                onClick={() => {
                  setOverview(false);
                  setReset((r) => r + 1);
                }}
              >
                进入岛屿
                <ArrowRight size={15} />
              </button>
            )}
          </div>
        ) : (
          <div className={`commission-dock${snapshot ? '' : ' empty-dock'}`}>
            {snapshot && (
              <div>
                <strong>
                  已完成 {snapshot.tasks.filter((t) => t.status === 'passed').length} /{' '}
                  {snapshot.tasks.length} 项任务
                </strong>
                {dockAction && <p title={dockAction.summary}>{dockAction.summary}</p>}
              </div>
            )}
            {snapshot && showDockJump && (
              <button
                type="button"
                className="dock-jump"
                onClick={() => openPanel(dockAction.targetPanel)}
              >
                {dockAction.actionLabel}
              </button>
            )}
            <button
              className="primary"
              disabled={!host || busy}
              onClick={() => setModal(workspace ? 'commission' : 'workspace')}
            >
              <Plus size={16} />
              新委托
            </button>
          </div>
        )}
      </main>
      <aside
        className={`inspector ${panel === 'dialogue' ? 'inspector-dialogue' : ''}`}
        aria-hidden={!inspectorOpen}
        inert={!inspectorOpen}
        aria-label={panelTitle}
      >
        <header className="inspector-header">
          <div>
            <h2 ref={dailyNewsHeading} tabIndex={panel === 'dailyNews' ? -1 : undefined}>
              {panelTitle}
            </h2>
          </div>
          <div>
            {snapshot && panel !== 'dailyNews' && (
              <span className="revision">修订 {snapshot.commission.revision}</span>
            )}
            <button className="icon-button" aria-label="收起工作面板" onClick={closeInspector}>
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
            {panel === 'dailyNews' ? (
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
                quality={sceneQuality}
                onQuality={changeSceneQuality}
                lightMode={lightMode}
                onLightMode={changeLightMode}
                weatherMode={weatherMode}
                onWeatherMode={changeWeatherMode}
                weatherMuted={weatherMuted}
                onWeatherMuted={changeWeatherMuted}
                workspace={workspace}
                islandTheme={islandTheme}
                onIslandTheme={changeIslandTheme}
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
                    <button
                      className="primary wide"
                      onClick={() => setModal(workspace ? 'commission' : 'workspace')}
                    >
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
                  />
                )}
                {panel === 'goal' && (
                  <GoalPanel
                    snapshot={snapshot}
                    commissionId={commissionId}
                    busy={busy}
                    host={host}
                    characterName={characterName}
                    onOpenTask={openTask}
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
      <div
        className={`notice${notice ? '' : ' notice-empty'}`}
        role={notice && noticeIsError ? 'alert' : 'status'}
        aria-live="polite"
      >
        {notice && (
          <>
            <span>{notice}</span>
            <button className="icon-button" aria-label="关闭提示" onClick={() => showNotice('')}>
              <X size={16} />
            </button>
          </>
        )}
      </div>
      {modal === 'workspace' && (
        <WorkspaceModal
          busy={busy}
          onClose={() => setModal(null)}
          onCreate={(name, sourcePath) =>
            run(async () => {
              const w = await host!.createWorkspace({ name, sourcePath });
              setWorkspaceId(w.id);
              setCommissionId('');
              setModal(null);
              setOverview(true);
              setInspectorOpen(false);
            }, '岛屿已创建')
          }
          onChoose={() => host!.chooseDirectory()}
        />
      )}
      {modal === 'commission' && workspace && (
        <CommissionModal
          workspace={workspace}
          characters={characters}
          busy={busy}
          configured={provider?.configured || false}
          onSettings={() => {
            setModal(null);
            openPanel('settings');
          }}
          onClose={() => setModal(null)}
          onSubmit={(input) =>
            run(async () => {
              const result = await host!.submit(input);
              if (result.ok && result.commissionId) {
                setCommissionId(result.commissionId);
                openPanel('goal');
                setModal(null);
              }
              return result;
            })
          }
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
            <button onClick={() => setApplyPreview(undefined)}>返回</button>
            <button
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

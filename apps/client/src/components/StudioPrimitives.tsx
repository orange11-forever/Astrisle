import { useEffect, useRef, type ReactNode } from 'react';
import { ChevronDown, X } from 'lucide-react';
import type { Workspace } from '@astrisle/contracts';
import type { StudioDistrict } from '../StudioCamera';
import type { CharacterFocus, Panel } from '../Scene';
import { islandAppearance, islandThemes, isIslandThemeId, type IslandThemeId } from '../islands';

export const districtNames: Record<StudioDistrict, string> = {
  harbor: '花港街景',
  lane: '制帆巷与码头',
  garden: '温室花园',
  nursery: '温室育苗区',
  glasshouse: '温室内景',
  coast: '潮池外岛',
  observatory: '观星台',
};

export function isDistrict(
  value: CharacterFocus | StudioDistrict | undefined,
): value is StudioDistrict {
  return value !== undefined && Object.hasOwn(districtNames, value);
}

export const statusText: Record<string, string> = {
  draft: '草稿',
  active: '进行中',
  paused: '已暂停',
  awaiting_acceptance: '待验收',
  accepted: '已接受',
  cancelling: '正在取消',
  cancelled: '已取消',
  failed: '失败',
  queued: '排队中',
  waiting_dependency: '等待前置任务',
  running: '工作中',
  waiting_input: '等待输入',
  waiting_approval: '等待审批',
  awaiting_review: '等待复核',
  rework_required: '需要返工',
  passed: '通过',
  not_run: '未运行',
  current: '当前版本',
  stale: '历史版本',
  missing: '文件缺失',
};

export const panelTitles: Record<Panel, string> = {
  goal: '目标与计划',
  tasks: '伙伴与任务',
  partner: '伙伴详情',
  dialogue: '伙伴对话',
  evidence: '检查与证据',
  artifacts: '成果与验收',
  requests: '输入与审批',
  dailyNews: '日报邮箱',
  settings: '工作室设置',
};

export function LightOptions() {
  return (
    <>
      <option value="auto">跟随本机时间</option>
      <option value="day">白昼</option>
      <option value="dusk">黄昏</option>
      <option value="night">夜晚</option>
    </>
  );
}

export function WeatherOptions() {
  return (
    <>
      <option value="clear">晴朗</option>
      <option value="auto">自动天气</option>
      <option value="rain">阵雨</option>
      <option value="clearing">雨后放晴</option>
    </>
  );
}

export function SelectPill({
  compact = false,
  className = '',
  children,
}: {
  compact?: boolean;
  className?: string;
  children: ReactNode;
}) {
  return (
    <span
      className={`select-pill${compact ? ' select-pill-compact' : ''}${className ? ` ${className}` : ''}`}
    >
      {children}
      <ChevronDown className="select-pill-chevron" size={compact ? 13 : 15} aria-hidden="true" />
    </span>
  );
}

export function Status({ value }: { value: string }) {
  return <span className={`status status-${value}`}>{statusText[value] || value}</span>;
}

export function Empty({ title, children }: { title: string; children: ReactNode }) {
  return (
    <div className="empty">
      <h3>{title}</h3>
      <p>{children}</p>
    </div>
  );
}

export function Modal({
  title,
  children,
  onClose,
}: {
  title: string;
  children: ReactNode;
  onClose: () => void;
}) {
  const ref = useRef<HTMLDialogElement>(null);
  useEffect(() => {
    const previousFocus =
      document.activeElement instanceof HTMLElement ? document.activeElement : null;
    const dialog = ref.current;
    dialog?.showModal();
    return () => {
      dialog?.close();
      if (previousFocus?.isConnected) previousFocus.focus({ preventScroll: true });
    };
  }, []);
  return (
    <dialog
      ref={ref}
      className="modal"
      aria-label={title}
      onCancel={(event) => {
        event.preventDefault();
        onClose();
      }}
      onClick={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
    >
      <header>
        <h2>{title}</h2>
        <button className="icon-button" aria-label="关闭对话框" onClick={onClose}>
          <X size={20} />
        </button>
      </header>
      {children}
    </dialog>
  );
}

export function IslandThemeSelect({
  workspace,
  themeId,
  onChange,
}: {
  workspace: Workspace;
  themeId?: IslandThemeId;
  onChange: (themeId?: IslandThemeId) => void;
}) {
  const palette = islandAppearance(workspace.id, themeId);
  const automatic = islandAppearance(workspace.id);
  return (
    <section className="island-theme-settings">
      <label htmlFor="island-theme">岛屿主题</label>
      <div className="island-theme-picker">
        <SelectPill>
          <select
            id="island-theme"
            aria-describedby="island-theme-scope"
            value={themeId ?? ''}
            onChange={(event) => {
              const value = event.target.value;
              onChange(isIslandThemeId(value) ? value : undefined);
            }}
          >
            <option value="">自动（{automatic.name}）</option>
            {islandThemes.map((theme) => (
              <option key={theme.id} value={theme.id}>
                {theme.name}
              </option>
            ))}
          </select>
        </SelectPill>
        <div className="island-theme-swatches" aria-hidden="true">
          {[palette.grass, palette.water, palette.flower, palette.flag].map((color) => (
            <span key={color} style={{ backgroundColor: color }} />
          ))}
        </div>
      </div>
      <p className="quiet" id="island-theme-scope">
        仅应用于「{workspace.name}」并保存在本机。
      </p>
    </section>
  );
}

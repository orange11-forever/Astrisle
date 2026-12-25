import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import type {
  Bootstrap,
  CharacterProfile,
  Commission,
  ProviderInput,
  Workspace,
} from '@astrisle/contracts';
import { isValidCharacterName } from '@astrisle/contracts';
import type { IslandLightMode } from '../island-daylight';
import type { IslandWeatherMode } from '../island-weather';
import type { IslandThemeId } from '../islands';
import { PartnerCreator } from '../PartnerCreator';
import { SceneQualitySelect, type SceneQuality } from '../render-quality';
import { LifeSettingsPanel } from './LifeSettingsPanel';
import { ProfileSkillEditor, SkillCenter } from './SkillCenter';
import { IslandThemeSelect, LightOptions, SelectPill, WeatherOptions } from './StudioPrimitives';

const protocolPresets: Record<
  ProviderInput['kind'],
  { name: string; baseUrl: string; model: string }
> = {
  'openai-compatible': {
    name: 'OpenAI 兼容 · DeepSeek / 通义等',
    baseUrl: 'https://api.openai.com/v1',
    model: '',
  },
  'openai-responses': { name: 'OpenAI Responses', baseUrl: 'https://api.openai.com/v1', model: '' },
  anthropic: { name: 'Anthropic 原生', baseUrl: 'https://api.anthropic.com', model: '' },
  gemini: {
    name: 'Google Gemini 原生',
    baseUrl: 'https://generativelanguage.googleapis.com',
    model: '',
  },
};

export function SettingsPanel({
  provider,
  busy,
  reduced,
  onReduced,
  quality,
  onQuality,
  lightMode,
  onLightMode,
  weatherMode,
  onWeatherMode,
  weatherMuted,
  onWeatherMuted,
  lifeBubbles,
  onLifeBubbles,
  visible,
  workspace,
  commission,
  sequence,
  islandTheme,
  onIslandTheme,
  run,
  host,
  characters,
  onPartnerCreated,
}: {
  provider?: Bootstrap['provider'];
  busy: boolean;
  reduced: boolean;
  onReduced: (v: boolean) => void;
  quality: SceneQuality;
  onQuality: (quality: SceneQuality) => void;
  lightMode: IslandLightMode;
  onLightMode: (mode: IslandLightMode) => void;
  weatherMode: IslandWeatherMode;
  onWeatherMode: (mode: IslandWeatherMode) => void;
  weatherMuted: boolean;
  onWeatherMuted: (muted: boolean) => void;
  lifeBubbles: boolean;
  onLifeBubbles: (enabled: boolean) => void;
  visible: boolean;
  workspace?: Workspace;
  commission?: Commission;
  sequence?: number;
  islandTheme?: IslandThemeId;
  onIslandTheme: (themeId?: IslandThemeId) => void;
  run: (fn: () => Promise<unknown>, message?: string) => Promise<unknown>;
  host: Window['astrisle'];
  characters: CharacterProfile[];
  onPartnerCreated: (profile: CharacterProfile) => void;
}) {
  const [showSkills, setShowSkills] = useState<boolean>();
  const skillLink = useRef<HTMLAnchorElement>(null);
  const skillHeading = useRef<HTMLHeadingElement>(null);
  useLayoutEffect(() => {
    if (!visible || showSkills === undefined) return;
    const target = showSkills ? skillHeading.current : skillLink.current;
    target?.focus({ preventScroll: true });
    target?.scrollIntoView({ block: 'start' });
  }, [showSkills, visible]);
  const [addedPartner, setAddedPartner] = useState<CharacterProfile['id']>();
  const [kind, setKind] = useState<ProviderInput['kind']>(provider?.kind || 'openai-compatible');
  const [baseUrl, setBaseUrl] = useState(provider?.baseUrl || protocolPresets[kind].baseUrl);
  const [model, setModel] = useState(provider?.model || protocolPresets[kind].model);
  const keyRef = useRef<HTMLInputElement>(null);
  useEffect(() => {
    if (provider) {
      setKind(provider.kind);
      setBaseUrl(provider.baseUrl);
      setModel(provider.model);
    }
  }, [provider?.kind, provider?.baseUrl, provider?.model]);
  const settings = (
    <>
      <nav className="settings-index" aria-label="设置分区">
        {(
          [
            ['scene-preferences', '岛屿与场景'],
            ['life-preferences', '生活对话与费用'],
            ['character-preferences', '角色外观'],
            ['model-preferences', '模型连接'],
          ] as const
        ).map(([id, name]) => (
          <a
            key={id}
            href={`#${id}`}
            onClick={(event) => {
              event.preventDefault();
              const heading = document.getElementById(id);
              heading?.focus({ preventScroll: true });
              heading?.scrollIntoView({ block: 'start' });
            }}
          >
            {name}
          </a>
        ))}
        <a
          href="#skill-center"
          ref={skillLink}
          onClick={(event) => {
            event.preventDefault();
            setShowSkills(true);
          }}
        >
          技能中心
        </a>
      </nav>
      <h4 id="scene-preferences" tabIndex={-1} className="settings-heading">
        岛屿与场景
      </h4>
      <div className="settings-card">
        {workspace && (
          <IslandThemeSelect workspace={workspace} themeId={islandTheme} onChange={onIslandTheme} />
        )}
        <SceneQualitySelect value={quality} onChange={onQuality} />
        <label htmlFor="island-daylight">岛上天色</label>
        <SelectPill>
          <select
            id="island-daylight"
            value={lightMode}
            onChange={(e) => onLightMode(e.target.value as IslandLightMode)}
          >
            <LightOptions />
          </select>
        </SelectPill>
        <label htmlFor="island-weather">岛上天气</label>
        <SelectPill>
          <select
            id="island-weather"
            aria-label="岛上天气"
            value={weatherMode}
            onChange={(e) => onWeatherMode(e.target.value as IslandWeatherMode)}
          >
            <WeatherOptions />
          </select>
        </SelectPill>
        <label className="check-label">
          <input
            type="checkbox"
            aria-label="静音环境雨声"
            checked={weatherMuted}
            onChange={(e) => onWeatherMuted(e.target.checked)}
          />
          静音环境雨声
        </label>
        <label className="check-label">
          <input type="checkbox" checked={reduced} onChange={(e) => onReduced(e.target.checked)} />
          减少角色动作
        </label>
        <label className="check-label">
          <input
            type="checkbox"
            checked={lifeBubbles}
            onChange={(e) => onLifeBubbles(e.target.checked)}
          />
          显示生活对话气泡
        </label>
        <p className="field-hint">气泡仅控制 3D 场景中的显示。自动生成与额度请在生活设置中调整。</p>
      </div>
      <h4 id="life-preferences" tabIndex={-1} className="settings-heading">
        生活对话与费用
      </h4>
      <LifeSettingsPanel host={host} provider={provider} busy={busy} visible={visible} />
      <h4 id="character-preferences" tabIndex={-1} className="settings-heading">
        角色外观与名称
      </h4>
      <p className="field-hint">所有岛屿共用这组角色。</p>
      <PartnerCreator
        create={host?.createCharacter}
        busy={busy}
        onCreated={(profile) => {
          setAddedPartner(profile.id);
          onPartnerCreated(profile);
        }}
      />
      <details className="model-format-help">
        <summary>支持的模型格式</summary>
        <p>
          支持 GLB、自包含 glTF 2、3MF、STL、OBJ 和 FBX。模型与资源合计上限 100 MB。OBJ 的 MTL、OBJ
          和 FBX 的贴图应放在模型目录中。STL 主要保留几何，3MF 和 OBJ 不含角色骨骼动画。暂不支持
          Draco、Meshopt、KTX2 和部分 3MF 扩展。
        </p>
      </details>
      {characters.map((profile) => (
        <CharacterSettings
          key={profile.id}
          profile={profile}
          focusImport={profile.id === addedPartner}
          busy={busy}
          host={host}
          run={run}
        />
      ))}
      <h4 id="model-preferences" tabIndex={-1} className="settings-heading">
        模型连接
      </h4>
      <div className="settings-card">
        <p className="field-hint">
          {provider?.configured ? `当前模型　${provider.model}` : '尚未配置模型服务'}
        </p>
        <form
          onSubmit={(e) => {
            e.preventDefault();
            const apiKey = keyRef.current?.value;
            run(async () => {
              try {
                return await host!.saveProvider({
                  kind,
                  baseUrl,
                  model,
                  ...(apiKey ? { apiKey } : {}),
                });
              } finally {
                if (keyRef.current) keyRef.current.value = '';
              }
            }, '模型设置已保存');
          }}
        >
          <label htmlFor="provider-kind">API 协议</label>
          <SelectPill>
            <select
              id="provider-kind"
              disabled={!!host && !provider}
              value={kind}
              onChange={(e) => {
                const next = e.target.value as ProviderInput['kind'];
                setKind(next);
                setBaseUrl(protocolPresets[next].baseUrl);
                setModel(protocolPresets[next].model);
              }}
            >
              {Object.entries(protocolPresets).map(([value, p]) => (
                <option value={value} key={value}>
                  {p.name}
                </option>
              ))}
            </select>
          </SelectPill>
          <label htmlFor="provider-url">API 基础地址</label>
          <input
            id="provider-url"
            disabled={!!host && !provider}
            value={baseUrl}
            onChange={(e) => setBaseUrl(e.target.value)}
            required
            type="url"
          />
          <p className="field-hint">兼容协议可填写 DeepSeek、通义、硅基流动或本地服务地址。</p>
          <label htmlFor="provider-model">模型名称</label>
          <input
            id="provider-model"
            disabled={!!host && !provider}
            value={model}
            onChange={(e) => setModel(e.target.value)}
            required
          />
          <label htmlFor="provider-key">API 密钥 {provider?.hasApiKey ? '· 已保存' : ''}</label>
          <input
            id="provider-key"
            disabled={!!host && !provider}
            ref={keyRef}
            type="password"
            autoComplete="new-password"
            placeholder={provider?.hasApiKey ? '留空保留已有密钥' : '输入你的 API 密钥'}
          />
          <p className="field-hint">密钥保存在本机，不写入委托记录。</p>
          <div className="button-row">
            <button className="primary" disabled={!host || busy} type="submit">
              保存设置
            </button>
            <button
              type="button"
              disabled={!host || busy || !provider?.configured}
              onClick={() => run(() => host!.testProvider())}
            >
              测试连接
            </button>
          </div>
        </form>
      </div>
    </>
  );
  return (
    <>
      <div hidden={!!showSkills}>{settings}</div>
      <section hidden={!showSkills} aria-labelledby="skill-center" className="skill-center">
        <header>
          <h3 id="skill-center" ref={skillHeading} tabIndex={-1}>
            技能中心
          </h3>
          <button type="button" className="text-button" onClick={() => setShowSkills(false)}>
            返回设置
          </button>
        </header>
        <SkillCenter
          characters={characters}
          host={host}
          busy={busy}
          run={run}
          workspace={workspace}
          commission={commission}
          sequence={sequence}
          visible={!!showSkills && visible}
        />
      </section>
    </>
  );
}

export function CharacterSettings({
  profile,
  focusImport,
  busy,
  host,
  run,
}: {
  profile: CharacterProfile;
  focusImport: boolean;
  busy: boolean;
  host: Window['astrisle'];
  run: (fn: () => Promise<unknown>, message?: string) => Promise<unknown>;
}) {
  const [name, setName] = useState(profile.displayName);
  const importButton = useRef<HTMLButtonElement>(null);
  useEffect(() => {
    if (focusImport) importButton.current?.focus();
  }, [focusImport]);
  useEffect(() => setName(profile.displayName), [profile.displayName]);
  const validName = isValidCharacterName(name);
  return (
    <section className="character-settings" aria-label={`${profile.displayName} 的角色设置`}>
      <div className="character-card-head">
        <div className="character-card-title">
          <span
            className={`partner-small ${profile.id === 'mori' || profile.id === 'luma' ? profile.id : 'custom-partner'}`}
            aria-hidden="true"
          >
            {[...profile.displayName][0]}
          </span>
          <strong>{profile.displayName}</strong>
        </div>
        <span className={`status ${profile.model ? 'status-current' : ''}`}>
          {profile.model ? '自定义模型' : '默认外观'}
        </span>
      </div>
      <form
        onSubmit={(event) => {
          event.preventDefault();
          if (validName && host?.updateCharacter)
            run(
              () => host.updateCharacter!(profile.id, { displayName: name.trim() }),
              '角色名称已保存',
            );
        }}
      >
        <label htmlFor={`character-name-${profile.id}`}>{profile.displayName} 的显示名称</label>
        <input
          id={`character-name-${profile.id}`}
          value={name}
          onChange={(event) => setName(event.target.value)}
          required
          maxLength={80}
        />
        <div className="button-row">
          <button
            type="submit"
            disabled={busy || !host?.updateCharacter || !validName}
            aria-label={`保存 ${profile.displayName} 的名称`}
          >
            保存名称
          </button>
          <button
            type="button"
            ref={importButton}
            disabled={busy || (!host?.importCharacter && !host?.prepareCharacterImport)}
            aria-label={`为${profile.displayName}导入模型`}
            onClick={() =>
              run(async () => {
                let imported: CharacterProfile | null;
                if (host?.prepareCharacterImport && host.completeCharacterImport) {
                  const pending = await host.prepareCharacterImport(profile.id);
                  if (!pending) return { ok: true, message: '已取消导入，角色保持不变' };
                  try {
                    const { inspectCharacterImport } = await import('../characters/model-cache');
                    const inspection = await inspectCharacterImport(pending.bytes);
                    imported = await host.completeCharacterImport(
                      profile.id,
                      pending.importId,
                      inspection,
                    );
                  } finally {
                    await host.cancelCharacterImport?.(pending.importId);
                  }
                } else {
                  imported = await host!.importCharacter!(profile.id);
                }
                return {
                  ok: true,
                  message: imported ? '角色模型已保存，场景正在加载' : '已取消导入，角色保持不变',
                };
              })
            }
          >
            {profile.model ? '替换模型' : '导入模型'}
          </button>
        </div>
      </form>
      {profile.model ? (
        <>
          <p className="field-hint">
            {profile.model.filename} · {(profile.model.byteLength / 1024 / 1024).toFixed(1)} MB ·{' '}
            {profile.model.triangleCount.toLocaleString()} 个三角形
          </p>
          <p className="quiet">
            {profile.model.animationCount > 0
              ? `包含 ${profile.model.animationCount} 个动画片段。`
              : profile.model.hasSkins
                ? '包含骨骼，没有动画片段；角色整体移动。'
                : '没有内置动画；适合的直立模型会尝试基础步态。'}
          </p>
          {profile.model.triangleCount > 200_000 && (
            <p className="field-hint">
              模型面数较高；多个角色共用网格和贴图。若仍卡顿，可导出面数更低的模型替换。
            </p>
          )}
          <label htmlFor={`character-orientation-${profile.id}`}>
            {profile.displayName} 的模型朝向
          </label>
          <SelectPill>
            <select
              id={`character-orientation-${profile.id}`}
              value={profile.rotationY ?? 0}
              disabled={busy || !host?.updateCharacter}
              onChange={(event) =>
                run(
                  () =>
                    host!.updateCharacter!(profile.id, {
                      rotationY: Number(event.target.value) as NonNullable<
                        CharacterProfile['rotationY']
                      >,
                    }),
                  '角色朝向已保存',
                )
              }
            >
              <option value={0}>原始朝向</option>
              <option value={90}>右转90°</option>
              <option value={180}>转180°</option>
              <option value={270}>左转90°</option>
            </select>
          </SelectPill>
          <button
            type="button"
            className="text-button"
            disabled={busy || !host?.updateCharacter}
            aria-label={`重置${profile.displayName}的模型`}
            onClick={() =>
              run(
                () => host!.updateCharacter!(profile.id, { resetModel: true }),
                '已恢复默认角色模型',
              )
            }
          >
            恢复默认模型
          </button>
        </>
      ) : (
        <p className="field-hint">使用默认角色模型（蓝发女仆3d模型.glb）。</p>
      )}
      {profile.id !== 'user' && host?.updateCharacter && (
        <ProfileSkillEditor profile={profile} host={host} busy={busy} run={run} />
      )}
    </section>
  );
}

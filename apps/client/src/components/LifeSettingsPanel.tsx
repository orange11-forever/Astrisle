import { useEffect, useState } from 'react';
import type { HostAPI, LifeSettingsView, Bootstrap } from '@astrisle/contracts';

const outcomes = {
  pending: '等待回复',
  success: '已生成',
  failed: '失败',
  expired: '已过期',
  cancelled: '已取消',
  interrupted: '已中断',
};

export const lifeEventLabels = {
  first_tea: '第一次一起喝茶',
  tea_completed: '一起喝了茶',
  appointment_kept: '如约再聚茶席',
  joint_delivery_accepted: '共同交付的成果已验收',
};

export function LifeSettingsPanel({
  host,
  provider,
  busy,
  visible,
}: {
  host?: HostAPI;
  provider?: Bootstrap['provider'];
  busy: boolean;
  visible: boolean;
}) {
  const [view, setView] = useState<LifeSettingsView>();
  const [readError, setReadError] = useState('');
  const [saveError, setSaveError] = useState('');
  const [saving, setSaving] = useState(false);
  useEffect(() => {
    if (!visible || saving || !host?.getLifeSettings) return;
    let active = true;
    let timer: ReturnType<typeof setTimeout>;
    const refresh = async () => {
      try {
        const next = await host.getLifeSettings();
        if (active) {
          setView(next);
          setReadError('');
        }
      } catch {
        if (active) {
          setView(undefined);
          setReadError('暂时无法读取生活设置。');
        }
      } finally {
        if (active) timer = setTimeout(refresh, 3000);
      }
    };
    void refresh();
    return () => {
      active = false;
      clearTimeout(timer);
    };
  }, [host, visible, saving, provider?.kind, provider?.model, provider?.baseUrl]);

  return (
    <section className="settings-card" aria-label="生活对话与费用">
      <p className="field-hint">所有岛屿共用每天的生活额度。仅在符合条件的共同经历后生成对话。</p>
      <p className="field-hint">
        发送的数据仅含临时角色代号、兴趣、场所、时段及结构化经历。委托内容、姓名、文件和工具均不发送。
      </p>
      {!host?.getLifeSettings ? (
        <p className="quiet">浏览器预览使用本地短句。</p>
      ) : !view ? (
        <p role="status" className="quiet">
          {readError || '正在读取生活设置…'}
        </p>
      ) : (
        <>
          <p className="field-hint">
            当前服务{' '}
            {view.provider ? `${view.provider.kind} · ${view.provider.model}` : '尚未配置模型服务'}
          </p>
          {view.provider && <p className="quiet">{view.provider.baseUrl}</p>}
          <LifeConsentForm
            key={view.revision}
            view={view}
            busy={busy || saving || !!view.degraded}
            onSave={async (enabled, dailyLimit) => {
              setSaving(true);
              setSaveError('');
              try {
                setView(
                  await host.updateLifeSettings({
                    requestId: crypto.randomUUID(),
                    expectedRevision: view.revision,
                    enabled,
                    dailyLimit,
                  }),
                );
              } catch {
                setSaveError('无法保存生活设置，请检查当前状态后重试。');
              } finally {
                setSaving(false);
              }
            }}
          />
          <p className="quiet">
            状态 · {view.enabled ? '已启用' : '已关闭'}。更换服务或模型后需重新启用。
          </p>
          {view.degraded && (
            <p role="status" className="error-text">
              生活额度暂不可写，自动生成暂停。
            </p>
          )}
          <dl className="facts">
            <dt>今日已用 ({view.effectiveDay})</dt>
            <dd>
              {view.used} / {view.dailyLimit} 次
            </dd>
            <dt>已知输入 / 输出 token</dt>
            <dd>
              {view.usage
                ? `${view.usage.inputTokens.toLocaleString()} / ${view.usage.outputTokens.toLocaleString()}`
                : '未知'}
            </dd>
            <dt>未知 token 的调用</dt>
            <dd>{view.unknownUsage} 次</dd>
          </dl>
          <p className="quiet">
            每天最多 10 次，每次间隔至少 30
            分钟。失败或中断的已发送请求也占用次数。模型费用取决于服务商。
          </p>
          {view.calls.length > 0 && (
            <details className="life-call-records">
              <summary>生活调用记录</summary>
              {view.calls.map((call) => (
                <div key={call.id} className="life-call-record">
                  <p>
                    {call.day} · {lifeEventLabels[call.kind]} · {outcomes[call.outcome]}
                  </p>
                  {call.charged === false && <p className="quiet">发送前取消 · 未使用次数</p>}
                  <p className="quiet">
                    岛屿 {call.workspaceId} · 事件 {call.eventId}
                  </p>
                  <p className="quiet">
                    {call.usage
                      ? `输入 ${call.usage.inputTokens} / 输出 ${call.usage.outputTokens} token`
                      : 'token 未知'}
                  </p>
                </div>
              ))}
            </details>
          )}
          {saveError && (
            <p className="error-text" role="alert">
              {saveError}
            </p>
          )}
        </>
      )}
    </section>
  );
}

function LifeConsentForm({
  view,
  busy,
  onSave,
}: {
  view: LifeSettingsView;
  busy: boolean;
  onSave: (enabled: boolean, dailyLimit: number) => Promise<void>;
}) {
  const [enabled, setEnabled] = useState(view.enabled);
  const [dailyLimit, setDailyLimit] = useState(String(view.dailyLimit));
  const limit = Number(dailyLimit);
  const valid = dailyLimit !== '' && Number.isInteger(limit) && limit >= 0 && limit <= 10;
  return (
    <form
      onSubmit={(event) => {
        event.preventDefault();
        if (valid) void onSave(enabled && limit > 0, limit);
      }}
    >
      <label className="check-label">
        <input
          type="checkbox"
          checked={enabled}
          disabled={busy || (!view.provider && !enabled)}
          onChange={(event) => setEnabled(event.target.checked)}
        />
        自动生成生活对话
      </label>
      <label htmlFor="life-daily-limit">每日生成上限（次）</label>
      <input
        id="life-daily-limit"
        type="number"
        min={0}
        max={10}
        step={1}
        required
        value={dailyLimit}
        disabled={busy}
        onChange={(event) => setDailyLimit(event.target.value)}
      />
      <p className="quiet">上限为 0 时关闭自动生成。</p>
      <button
        className="primary"
        type="submit"
        disabled={
          busy ||
          !valid ||
          (enabled && limit > 0 && !view.provider) ||
          (view.enabled === (enabled && limit > 0) && view.dailyLimit === limit)
        }
      >
        保存生活设置
      </button>
    </form>
  );
}

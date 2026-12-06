import { useEffect, useState } from 'react';
import type { Budget, Commission } from '@astrisle/contracts';

function formatTokens(count: number): string {
  if (count >= 1_000_000) return `${(count / 1_000_000).toFixed(2)}M`;
  if (count >= 10_000) return `${(count / 1_000).toFixed(1)}k`;
  return count.toLocaleString('zh-CN');
}

export function BudgetPanel({
  commission,
  reworks,
  busy,
  onSave,
}: {
  commission: Commission;
  reworks: number;
  busy: boolean;
  onSave: (budget: Budget, revision: number) => Promise<unknown>;
}) {
  const [edit, setEdit] = useState<{ budget: Budget; revision: number }>();
  const baseMs = commission.activeMilliseconds ?? 0;
  const [extraMs, setExtraMs] = useState(0);

  useEffect(() => {
    setExtraMs(0);
    if (commission.status !== 'active') return;
    const startedAt = Date.now();
    const timer = window.setInterval(() => {
      const delta = Date.now() - startedAt;
      setExtraMs((previous) => {
        const prevLabel = ((baseMs + previous) / 60000).toFixed(1);
        const nextLabel = ((baseMs + delta) / 60000).toFixed(1);
        return prevLabel === nextLabel ? previous : delta;
      });
    }, 1_000);
    return () => window.clearInterval(timer);
  }, [baseMs, commission.status, commission.updatedAt]);

  const baseMinutes = baseMs / 60000;
  const minutes = (baseMs + extraMs) / 60000;
  const exhausted =
    commission.stepsUsed >= commission.budget.maxSteps ||
    baseMinutes >= commission.budget.maxMinutes;
  const editable = commission.status === 'paused';
  const tokenUsage = commission.tokenUsage;
  const ratio = (used: number, max: number) =>
    max > 0 ? Math.min(100, Math.round((used / max) * 100)) : 0;
  const barTone = (pct: number) => (pct >= 100 ? ' is-danger' : pct >= 80 ? ' is-warn' : '');
  const stepsPct = ratio(commission.stepsUsed, commission.budget.maxSteps);
  const minutesPct = ratio(minutes, commission.budget.maxMinutes);
  const reworkPct = ratio(reworks, commission.budget.maxRework);
  return (
    <section aria-label="委托预算">
      <h4>工作预算</h4>
      <div className="budget-meters">
        <div className="budget-meter-row">
          <div className="budget-meter-head">
            <span>模型调用</span>
            <strong>
              {commission.stepsUsed} / {commission.budget.maxSteps} 步
            </strong>
          </div>
          <div className={`progress-track${barTone(stepsPct)}`} aria-hidden="true">
            <span style={{ width: `${stepsPct}%` }} />
          </div>
        </div>
        <div className="budget-meter-row">
          <div className="budget-meter-head">
            <span>运行时间</span>
            <strong>
              {minutes.toFixed(1)} / {commission.budget.maxMinutes} 分钟
            </strong>
          </div>
          <div className={`progress-track${barTone(minutesPct)}`} aria-hidden="true">
            <span style={{ width: `${minutesPct}%` }} />
          </div>
        </div>
        <div className="budget-meter-row">
          <div className="budget-meter-head">
            <span>自动返工</span>
            <strong>
              {reworks} / {commission.budget.maxRework} 轮
            </strong>
          </div>
          <div className={`progress-track${barTone(reworkPct)}`} aria-hidden="true">
            <span style={{ width: `${reworkPct}%` }} />
          </div>
        </div>
        {tokenUsage && (
          <div className="budget-tokens" aria-label="Token 用量">
            <span className="budget-token-chip">输入 {formatTokens(tokenUsage.inputTokens)}</span>
            <span className="budget-token-chip">输出 {formatTokens(tokenUsage.outputTokens)}</span>
            {tokenUsage.cachedTokens ? (
              <span className="budget-token-chip">
                缓存 {formatTokens(tokenUsage.cachedTokens)}
              </span>
            ) : null}
          </div>
        )}
      </div>
      <p className="field-hint">
        步数包含规划和执行请求。时间显示截至最近更新，暂停期间不计时；额度用尽后停止发起新请求。
      </p>
      {exhausted && (
        <p role="status" className="error-text">
          预算已用尽。提高总额度后可继续当前委托。
        </p>
      )}
      {edit && editable ? (
        <form
          className="revision-form"
          onSubmit={async (e) => {
            e.preventDefault();
            const data = new FormData(e.currentTarget);
            const saved = await onSave(
              {
                maxSteps: Number(data.get('steps')),
                maxMinutes: Number(data.get('minutes')),
                maxRework: Number(data.get('rework')),
              },
              edit.revision,
            );
            if (saved) setEdit(undefined);
          }}
        >
          <p className="quiet">填写这份委托的总额度，已使用量会保留。保存后仍保持暂停。</p>
          <label htmlFor="budget-steps">总步数上限</label>
          <input
            id="budget-steps"
            name="steps"
            type="number"
            min={Math.max(1, commission.stepsUsed)}
            max={10000}
            step={1}
            required
            defaultValue={edit.budget.maxSteps}
          />
          <label htmlFor="budget-minutes">总运行分钟</label>
          <input
            id="budget-minutes"
            name="minutes"
            type="number"
            min={Math.max(1, Math.ceil(minutes))}
            max={1440}
            step={1}
            required
            defaultValue={edit.budget.maxMinutes}
          />
          <label htmlFor="budget-rework">自动返工上限</label>
          <input
            id="budget-rework"
            name="rework"
            type="number"
            min={reworks}
            max={20}
            step={1}
            required
            defaultValue={edit.budget.maxRework}
          />
          {(commission.budgetRevision ?? 0) !== edit.revision && (
            <p role="status" className="error-text">
              预算已在其他操作中更新，请收起后重新编辑。
            </p>
          )}
          <div className="button-row">
            <button
              className="primary"
              type="submit"
              disabled={busy || (commission.budgetRevision ?? 0) !== edit.revision}
            >
              保存预算
            </button>
            <button type="button" disabled={busy} onClick={() => setEdit(undefined)}>
              收起编辑
            </button>
          </div>
        </form>
      ) : (
        <>
          <button
            disabled={busy || !editable}
            onClick={() =>
              setEdit({
                budget: { ...commission.budget },
                revision: commission.budgetRevision ?? 0,
              })
            }
          >
            调整预算
          </button>
          {commission.status === 'active' && (
            <p className="field-hint">先暂停委托，即可调整额度。</p>
          )}
        </>
      )}
    </section>
  );
}

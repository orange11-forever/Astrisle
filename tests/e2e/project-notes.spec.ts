import { expect, test, type Page } from '@playwright/test';
import type {
  ChangeProjectNoteInput,
  DraftProjectNoteInput,
  ProjectNote,
  ProjectNoteSourcePreview,
  ProjectSnapshot,
  SaveProjectNoteInput,
  SubmitInput,
} from '../../packages/contracts/src/index';

const createdAt = '2026-12-25T01:00:00Z';
const provider = {
  kind: 'openai-compatible' as const,
  baseUrl: 'https://model.example.test/v1',
  model: 'fixture-model',
};
const workspace = { id: 'a', name: '资料岛', workPath: 'fixture/a', sourcePath: '', createdAt };
const snapshot: ProjectSnapshot = {
  workspace,
  commission: {
    id: 'commission-a',
    workspaceId: workspace.id,
    title: '整理资料',
    goal: '汇总档案',
    status: 'accepted',
    criteria: [],
    scope: {
      readRoots: [],
      writeRoots: [],
      allowProcess: false,
      allowNetwork: false,
      allowedHosts: [],
    },
    budget: { maxSteps: 30, maxMinutes: 5, maxRework: 2 },
    revision: 2,
    planningMode: 'review_first',
    stepsUsed: 3,
    createdAt,
    updatedAt: createdAt,
    acceptedArtifactIds: ['file-a'],
    summary: '',
    projectNotes: [{ id: 'prior', version: 1 }],
  },
  agents: [],
  tasks: [],
  artifacts: [
    {
      id: 'file-a',
      versionId: 'version-a',
      commissionId: 'commission-a',
      taskId: 'task-a',
      name: '档案.txt',
      relativePath: '档案.txt',
      mediaType: 'text/plain',
      sha256: 'a'.repeat(64),
      size: 20,
      createdAt,
      inputVersions: [],
      validity: 'current',
    },
  ],
  events: [],
  requests: [],
  evidence: [],
  lastSequence: 5,
};
const source: ProjectNoteSourcePreview = {
  source: { commissionId: 'commission-a', revision: 2, kind: 'acceptance', id: 'version-a' },
  label: '已验收 · 档案.txt',
  sourceHash: 'a'.repeat(64),
  excerpt: '保留原始日期。\n按月归档。',
};
const prior: ProjectNote = {
  id: 'prior',
  version: 1,
  workspaceId: 'a',
  title: '日期格式',
  body: '使用年月日',
  source: source.source,
  sourceLabel: source.label,
  sourceHash: source.sourceHash,
  status: 'active',
  createdAt,
  updatedAt: createdAt,
};

type Fixture = {
  drafts: DraftProjectNoteInput[];
  saves: SaveProjectNoteInput[];
  changes: ChangeProjectNoteInput[];
  submits: SubmitInput[];
  notes: ProjectNote[];
  finishDraft?: () => void;
};

async function openFixture(page: Page, mode: 'normal' | 'lost' | 'late' | 'missing' = 'normal') {
  await page.emulateMedia({ reducedMotion: 'reduce' });
  await page.addInitScript(
    ({ snapshot, source, prior, provider, mode }) => {
      const data: Fixture = { drafts: [], saves: [], changes: [], submits: [], notes: [prior] };
      Object.assign(window, { data });
      const host = {
        bootstrap: async () => ({
          workspaces: [snapshot.workspace, { ...snapshot.workspace, id: 'b', name: '另一座岛' }],
          commissions: [snapshot.commission],
          provider: { ...provider, hasApiKey: true, configured: true },
          capabilities: [],
          version: 'fixture',
        }),
        onSnapshot: () => () => {},
        snapshot: async () => structuredClone(snapshot),
        artifact: async (id: string) => ({
          artifact: snapshot.artifacts.find((a) => a.id === id),
          format: 'text',
          content: '验收版本内容',
        }),
        submit: async (input: SubmitInput) => {
          data.submits.push(input);
          if (mode === 'lost' && data.submits.length === 1) throw new Error('lost receipt');
          return { ok: true, commissionId: snapshot.commission.id, message: '已提交' };
        },
        ...(mode === 'missing'
          ? {}
          : {
              listProjectNotes: async (id: string) =>
                structuredClone(data.notes.filter((note) => note.workspaceId === id)),
              getProjectNoteSources: async () => [source],
              draftProjectNote: async (input: DraftProjectNoteInput) => {
                data.drafts.push(input);
                if (mode === 'late')
                  await new Promise<void>((resolve) => (data.finishDraft = resolve));
                return { title: '归档规则', body: '保留原始日期' };
              },
              saveProjectNote: async (input: SaveProjectNoteInput) => {
                data.saves.push(input);
                const note: ProjectNote = {
                  ...prior,
                  ...input,
                  id: input.expected?.id ?? 'new',
                  version: (input.expected?.version ?? 0) + 1,
                };
                data.notes = [note, ...data.notes.filter((item) => item.id !== note.id)];
                return {
                  ok: true,
                  note: { id: note.id, version: note.version },
                  message: '已保存',
                };
              },
              changeProjectNote: async (input: ChangeProjectNoteInput) => {
                data.changes.push(input);
                const note = data.notes.find((item) => item.id === input.note.id)!;
                if (input.action === 'delete')
                  data.notes = data.notes.filter((item) => item !== note);
                else
                  Object.assign(note, { status: 'revoked', body: '', version: note.version + 1 });
                return { ok: true, message: '已更新' };
              },
            }),
      };
      window.astrisle = host as unknown as NonNullable<Window['astrisle']>;
    },
    { snapshot, source, prior, provider, mode },
  );
  await page.goto('/');
  await page.getByRole('button', { name: '2D 模式', exact: true }).click();
  await page.getByRole('button', { name: '展开项目与委托' }).click();
  await page.getByRole('button', { name: '整理资料 已接受' }).click();
  await expect(page.getByRole('complementary', { name: '目标与计划' })).toBeVisible();
}

async function fixture(page: Page) {
  return page.evaluate(() => (window as unknown as { data: Fixture }).data);
}

async function openNotebook(page: Page) {
  const panel = page.getByRole('complementary', { name: '目标与计划' });
  await panel.getByRole('button', { name: '项目笔记', exact: true }).click();
  return panel.getByRole('region', { name: '项目笔记' });
}

async function openDraft(page: Page) {
  const nav = page.getByRole('button', { name: '展开项目与委托' });
  if ((await nav.getAttribute('aria-expanded')) === 'false') await nav.click();
  await page.locator('.navigator').getByRole('button', { name: '新建委托' }).click();
  const draft = page.getByRole('dialog', { name: '新建委托' });
  if (!(await draft.locator('.project-notes').evaluate((el) => (el as HTMLDetailsElement).open)))
    await draft.getByText(/项目笔记（已选/).click();
  return draft;
}

test('reviews model input and saves, edits, revokes and deletes only on explicit confirmation', async ({
  page,
}) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await openFixture(page);
  const notebook = await openNotebook(page);
  await expect(notebook.getByRole('region', { name: '本次委托所选笔记' })).toContainText(
    '日期格式 · 版本 1',
  );
  await notebook.getByRole('button', { name: '新建笔记' }).click();
  await expect(notebook.getByLabel('笔记来源')).toBeEnabled();
  await expect(notebook.getByLabel('笔记来源')).toHaveValue('');
  await expect(notebook.getByRole('button', { name: '请模型起草' })).toHaveCount(0);
  await expect(notebook.getByRole('button', { name: '保存笔记' })).toHaveCount(0);
  await notebook.getByLabel('笔记来源').selectOption({ label: source.label });
  await notebook.getByRole('button', { name: '请模型起草' }).click();
  await expect(notebook).toContainText(provider.model);
  await expect(notebook).toContainText(provider.baseUrl);
  await expect(notebook).toContainText('保留原始日期。');
  await expect(notebook).toContainText('按月归档。');
  expect((await fixture(page)).drafts).toEqual([]);
  await notebook.getByRole('button', { name: '发送来源并起草' }).click();
  await expect(notebook.getByLabel('笔记标题')).toHaveValue('归档规则');
  expect((await fixture(page)).drafts).toEqual([
    {
      requestId: expect.any(String),
      workspaceId: 'a',
      source: source.source,
      sourceHash: source.sourceHash,
      provider,
    },
  ]);
  expect((await fixture(page)).saves).toEqual([]);
  await notebook.getByLabel('笔记正文').fill('按月归档，保存原始时间。');
  await notebook.getByRole('button', { name: '保存笔记' }).click();
  await notebook.getByText('归档规则 · 版本 1', { exact: true }).click();
  await notebook.getByRole('button', { name: '查看成果版本' }).click();
  await expect(page.getByRole('dialog', { name: '档案.txt' })).toContainText('验收版本内容');
  await page.keyboard.press('Escape');
  await notebook.getByRole('button', { name: '编辑笔记' }).click();
  await notebook.getByLabel('笔记标题').fill('归档要求');
  await notebook.getByRole('button', { name: '保存笔记' }).click();
  await notebook.getByText('归档要求 · 版本 2', { exact: true }).click();
  expect((await fixture(page)).saves[1]).toMatchObject({
    expected: { id: 'new', version: 1 },
    source: source.source,
  });
  await notebook.getByRole('button', { name: '撤销笔记' }).click();
  expect((await fixture(page)).changes).toEqual([]);
  await notebook.getByRole('button', { name: '确认撤销' }).click();
  await notebook.getByText('归档要求 · 版本 3', { exact: true }).click();
  await expect(notebook).toContainText('已撤销');
  await notebook.getByRole('button', { name: '删除笔记' }).click();
  expect((await fixture(page)).changes).toHaveLength(1);
  await notebook.getByRole('button', { name: '确认删除' }).click();
  await expect(notebook).not.toContainText('归档要求');
  expect((await fixture(page)).changes.map(({ action }) => action)).toEqual(['revoke', 'delete']);
  expect(
    await page.locator('.inspector-body').evaluate((el) => el.scrollWidth <= el.clientWidth),
  ).toBe(true);
});

test('leaves notes unselected, requires a fresh choice for stale versions and retries the exact payload', async ({
  page,
}) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await openFixture(page, 'lost');
  const draft = await openDraft(page);
  const check = draft.getByRole('checkbox', { name: '日期格式 · 版本 1' });
  await expect(check).not.toBeChecked();
  await draft.getByLabel('工作目标').fill('整理资料');
  await draft.getByLabel('验收条件').fill('保留原始日期');
  await check.check();
  await expect(draft).toContainText('使用年月日');
  await expect(draft).toContainText(provider.model);
  await draft.getByRole('button', { name: '取消', exact: true }).click();
  await page.evaluate(() => {
    (window as unknown as { data: Fixture }).data.notes[0].version++;
  });
  await openDraft(page);
  await expect(draft.getByRole('button', { name: '提交委托' })).toBeDisabled();
  await expect(draft.getByRole('checkbox', { name: '日期格式 · 版本 2' })).not.toBeChecked();
  await draft.getByRole('button', { name: '移除失效版本' }).click();
  await draft.getByRole('checkbox', { name: '日期格式 · 版本 2' }).check();
  expect(await draft.evaluate((el) => el.scrollWidth <= el.clientWidth)).toBe(true);
  await draft.getByRole('button', { name: '提交委托' }).click();
  await expect(draft.getByRole('button', { name: '重试原请求' })).toBeVisible();
  await expect(draft.getByRole('checkbox', { name: '日期格式 · 版本 2' })).toBeDisabled();
  await draft.getByRole('button', { name: '重试原请求' }).click();
  await expect(draft).toBeHidden();
  const { submits } = await fixture(page);
  expect(submits[0].projectNotes).toEqual([{ id: 'prior', version: 2 }]);
  expect(submits).toEqual([submits[0], submits[0]]);
  await openDraft(page);
  await expect(draft.getByRole('checkbox', { name: '日期格式 · 版本 2' })).not.toBeChecked();
  await draft.getByLabel('工作目标').fill('另一个任务');
  await draft.getByLabel('验收条件').fill('核对结果');
  await draft.getByRole('button', { name: '提交委托' }).click();
  await expect(draft).toBeHidden();
  expect((await fixture(page)).submits[2]).not.toHaveProperty('projectNotes');
});

test('does not show a late model draft on a different island', async ({ page }) => {
  await openFixture(page, 'late');
  const notebook = await openNotebook(page);
  await notebook.getByRole('button', { name: '新建笔记' }).click();
  await notebook.getByLabel('笔记来源').selectOption({ label: source.label });
  await notebook.getByRole('button', { name: '请模型起草' }).click();
  await notebook.getByRole('button', { name: '发送来源并起草' }).click();
  await expect.poll(async () => (await fixture(page)).drafts.length).toBe(1);
  await page.getByRole('button', { name: '展开项目与委托' }).click();
  await page.getByLabel('选择工作空间').selectOption('b');
  await page.evaluate(() => (window as unknown as { data: Fixture }).data.finishDraft!());
  const draft = await openDraft(page);
  await expect(draft).toContainText('另一座岛');
  await expect(draft).not.toContainText('日期格式');
  await expect(draft).not.toContainText('归档规则');
  expect((await fixture(page)).saves).toEqual([]);
});

test('an older host can still submit with no notebook', async ({ page }) => {
  await openFixture(page, 'missing');
  const notebook = await openNotebook(page);
  await expect(notebook).toContainText('项目笔记暂不可用');
  const draft = await openDraft(page);
  await draft.getByLabel('工作目标').fill('整理资料');
  await draft.getByLabel('验收条件').fill('核对清单');
  await draft.getByRole('button', { name: '提交委托' }).click();
  await expect(draft).toBeHidden();
  expect((await fixture(page)).submits[0]).not.toHaveProperty('projectNotes');
});

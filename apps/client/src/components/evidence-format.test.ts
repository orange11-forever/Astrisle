import { describe, expect, it } from 'vitest';
import { evidenceKindLabel, parseEvidenceDetail, taskKindLabel } from './evidence-format';

describe('taskKindLabel and evidenceKindLabel', () => {
  it('maps all contract Task kinds to Chinese labels and falls back gracefully', () => {
    expect(taskKindLabel('investigate')).toBe('调研');
    expect(taskKindLabel('implement')).toBe('实现');
    expect(taskKindLabel('review')).toBe('复核');
    expect(taskKindLabel('integrate')).toBe('整合');
    expect(taskKindLabel('office')).toBe('办公');
    expect(taskKindLabel('custom_kind')).toBe('custom_kind');
  });

  it('maps all contract Evidence kinds to Chinese labels and falls back gracefully', () => {
    expect(evidenceKindLabel('tool')).toBe('工具回执');
    expect(evidenceKindLabel('test')).toBe('自动测试');
    expect(evidenceKindLabel('review')).toBe('独立复核');
    expect(evidenceKindLabel('render')).toBe('文档渲染');
    expect(evidenceKindLabel('note')).toBe('运行记录');
    expect(evidenceKindLabel('other')).toBe('other');
  });
});

describe('parseEvidenceDetail', () => {
  it('extracts structured summary fields from a tool receipt JSON', () => {
    const raw = JSON.stringify({
      name: 'web_read',
      result: {
        ok: true,
        output: '第一段正文摘要\n第二段内容',
        metadata: { url: 'https://docs.example.com/spec', exitCode: 0 },
      },
    });
    const parsed = parseEvidenceDetail(raw);
    expect(parsed).not.toBeNull();
    expect(parsed?.fields).toEqual(
      expect.arrayContaining([
        { label: '工具', value: 'web_read' },
        { label: '执行结果', value: '成功' },
        { label: '来源地址', value: 'https://docs.example.com/spec' },
      ]),
    );
    expect(parsed?.preview).toContain('第一段正文摘要');
  });

  it('extracts structured summary fields from a review receipt JSON', () => {
    const raw = JSON.stringify({
      decision: 'passed',
      summary: '格式与内容均已核对',
      evidenceIds: ['ev-1', 'ev-2'],
    });
    const parsed = parseEvidenceDetail(raw);
    expect(parsed).not.toBeNull();
    expect(parsed?.fields).toEqual(
      expect.arrayContaining([
        { label: '结论', value: '通过' },
        { label: '关联检查', value: '2 项' },
      ]),
    );
    expect(parsed?.preview).toBe('格式与内容均已核对');
  });

  it('extracts structured summary fields from runtime review verdict receipts and tool args', () => {
    const passReceipt = JSON.stringify({
      verdict: 'pass',
      evidenceIds: ['ev-1'],
      authorTaskIds: ['task-1'],
    });
    expect(parseEvidenceDetail(passReceipt)?.fields).toEqual(
      expect.arrayContaining([
        { label: '结论', value: '通过' },
        { label: '关联检查', value: '1 项' },
      ]),
    );

    const unableReceipt = JSON.stringify({
      verdict: 'unable_to_verify',
      evidenceIds: [],
      authorTaskIds: [],
    });
    expect(parseEvidenceDetail(unableReceipt)?.fields).toEqual(
      expect.arrayContaining([{ label: '结论', value: '无法核验' }]),
    );

    const toolArgsReceipt = JSON.stringify({
      name: 'write_file',
      args: { path: 'docs/summary.md' },
      result: { ok: true, output: 'written' },
    });
    expect(parseEvidenceDetail(toolArgsReceipt)?.fields).toEqual(
      expect.arrayContaining([
        { label: '工具', value: 'write_file' },
        { label: '文件路径', value: 'docs/summary.md' },
      ]),
    );
  });

  it('returns null safely for plain text, malformed JSON, and non-object JSON values', () => {
    expect(parseEvidenceDetail('')).toBeNull();
    expect(parseEvidenceDetail('plain log output')).toBeNull();
    expect(parseEvidenceDetail('{broken json')).toBeNull();
    expect(parseEvidenceDetail('null')).toBeNull();
    expect(parseEvidenceDetail('[1, 2, 3]')).toBeNull();
    expect(parseEvidenceDetail('"just a string"')).toBeNull();
    expect(parseEvidenceDetail('{}')).toBeNull();
  });
});

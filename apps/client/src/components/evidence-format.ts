const taskKindLabels: Record<string, string> = {
  investigate: '调研',
  implement: '实现',
  review: '复核',
  integrate: '整合',
  office: '办公',
};

const evidenceKindLabels: Record<string, string> = {
  tool: '工具回执',
  test: '自动测试',
  review: '独立复核',
  render: '文档渲染',
  note: '运行记录',
};

const reviewDecisionLabels: Record<string, string> = {
  pass: '通过',
  passed: '通过',
  approved: '通过',
  failed: '要求修改',
  changes_requested: '要求修改',
  rejected: '未通过',
  unable_to_verify: '无法核验',
};

export function taskKindLabel(kind: string): string {
  return taskKindLabels[kind] ?? kind;
}

export function evidenceKindLabel(kind: string): string {
  return evidenceKindLabels[kind] ?? kind;
}

export interface ParsedEvidenceDetail {
  fields: Array<{ label: string; value: string }>;
  preview?: string;
}

function truncatePreview(text: string, limit = 260): string {
  const clean = text.trim();
  if (clean.length <= limit) return clean;
  return `${clean.slice(0, limit).trimEnd()}…`;
}

export function parseEvidenceDetail(detail: string): ParsedEvidenceDetail | null {
  const trimmed = detail.trim();
  if (!trimmed || trimmed[0] !== '{') return null;

  let parsed: unknown;
  try {
    parsed = JSON.parse(trimmed);
  } catch {
    return null;
  }

  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return null;
  const record = parsed as Record<string, unknown>;
  const fields: Array<{ label: string; value: string }> = [];
  let preview: string | undefined;

  if (typeof record.name === 'string' && record.name.trim()) {
    fields.push({ label: '工具', value: record.name.trim() });
  }

  const args =
    record.args && typeof record.args === 'object' && !Array.isArray(record.args)
      ? (record.args as Record<string, unknown>)
      : undefined;

  if (record.result && typeof record.result === 'object' && !Array.isArray(record.result)) {
    const result = record.result as Record<string, unknown>;
    if (typeof result.ok === 'boolean') {
      fields.push({ label: '执行结果', value: result.ok ? '成功' : '失败' });
    }
    const meta =
      result.metadata && typeof result.metadata === 'object' && !Array.isArray(result.metadata)
        ? (result.metadata as Record<string, unknown>)
        : undefined;
    const url =
      (typeof meta?.url === 'string' && meta.url.trim()) ||
      (typeof args?.url === 'string' && args.url.trim()) ||
      '';
    const path =
      (typeof meta?.path === 'string' && meta.path.trim()) ||
      (typeof args?.path === 'string' && args.path.trim()) ||
      '';
    const command =
      (typeof meta?.command === 'string' && meta.command.trim()) ||
      (typeof args?.command === 'string' && args.command.trim()) ||
      '';
    if (url) fields.push({ label: '来源地址', value: url });
    if (path) fields.push({ label: '文件路径', value: path });
    if (command) fields.push({ label: '命令', value: command });
    if (typeof meta?.exitCode === 'number') {
      fields.push({ label: '退出码', value: String(meta.exitCode) });
    }
    if (typeof result.output === 'string' && result.output.trim()) {
      preview = truncatePreview(result.output);
    } else if (typeof result.error === 'string' && result.error.trim()) {
      preview = truncatePreview(result.error);
    }
  }

  const verdict =
    (typeof record.verdict === 'string' && record.verdict.trim()) ||
    (typeof record.decision === 'string' && record.decision.trim()) ||
    '';
  if (verdict) {
    fields.push({
      label: '结论',
      value: reviewDecisionLabels[verdict] ?? verdict,
    });
  }

  if (Array.isArray(record.evidenceIds) && record.evidenceIds.length > 0) {
    fields.push({ label: '关联检查', value: `${record.evidenceIds.length} 项` });
  }

  if (!preview && typeof record.summary === 'string' && record.summary.trim()) {
    preview = truncatePreview(record.summary);
  }

  if (fields.length === 0 && !preview) return null;
  return { fields, ...(preview ? { preview } : {}) };
}

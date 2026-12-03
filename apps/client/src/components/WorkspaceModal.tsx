import { useState } from 'react';
import { ArrowRight, FolderOpen } from 'lucide-react';
import { Modal } from './StudioPrimitives';

export function WorkspaceModal({
  busy,
  onClose,
  onCreate,
  onChoose,
}: {
  busy: boolean;
  onClose: () => void;
  onCreate: (name: string, path?: string) => unknown;
  onChoose: () => Promise<string | null>;
}) {
  const [path, setPath] = useState('');
  const [error, setError] = useState('');
  return (
    <Modal title="创建一座新岛屿" onClose={onClose}>
      <form
        onSubmit={(e) => {
          e.preventDefault();
          onCreate(String(new FormData(e.currentTarget).get('name')), path || undefined);
        }}
      >
        <p className="modal-intro">新建空白项目，或从本地目录导入工作副本。</p>
        <label htmlFor="workspace-name">岛屿名称</label>
        <input
          id="workspace-name"
          name="name"
          placeholder="例如：我的产品网站 / 月度报告"
          required
          maxLength={100}
          autoFocus
        />
        <label>已有项目目录（可选）</label>
        <div className="directory-picker">
          <span>{path || '从空白项目开始'}</span>
          <button
            type="button"
            onClick={() =>
              onChoose()
                .then((p) => {
                  if (p) setPath(p);
                })
                .catch((e) => setError(String(e)))
            }
          >
            <FolderOpen size={16} />
            选择目录
          </button>
        </div>
        {path && (
          <button type="button" className="text-button" onClick={() => setPath('')}>
            改为空白项目
          </button>
        )}
        {error && <p className="error-text">{error}</p>}
        <div className="modal-actions">
          <button type="button" onClick={onClose}>
            取消
          </button>
          <button className="primary" disabled={busy} type="submit">
            创建岛屿
            <ArrowRight size={16} />
          </button>
        </div>
      </form>
    </Modal>
  );
}

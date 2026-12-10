// 资料夹上传：拖进来的东西摊成「文件 + 它在哪个子文件夹里」，一个个传（带进度）。
import { ApiError, getToken, terminalId } from '../../lib/api';
import type { DriveFileRow } from '../../lib/types';

/** 一个要传的文件；dirs 是它相对拖进来那一层的文件夹路径（直接拖文件就是空的）。 */
export interface Picked { file: File; dirs: string[] }

/** 拖进来的东西：文件直接收；文件夹一层层往里读（浏览器的 webkitGetAsEntry）。隐藏文件（.DS_Store 之类）跳过。 */
export async function pickedFromDrop(dt: DataTransfer): Promise<Picked[]> {
  const entries = Array.from(dt.items ?? [])
    .map((it) => (it.kind === 'file' ? it.webkitGetAsEntry?.() ?? null : null))
    .filter((e): e is FileSystemEntry => e !== null);
  if (entries.length === 0) return Array.from(dt.files ?? []).map((file) => ({ file, dirs: [] }));
  const out: Picked[] = [];
  const walk = async (entry: FileSystemEntry, dirs: string[]): Promise<void> => {
    if (entry.name.startsWith('.') || entry.name.startsWith('~$')) return;
    if (entry.isFile) {
      const file = await new Promise<File>((res, rej) => (entry as FileSystemFileEntry).file(res, rej));
      out.push({ file, dirs });
      return;
    }
    const reader = (entry as FileSystemDirectoryEntry).createReader();
    // readEntries 一次最多给 100 个，要读到空为止
    for (;;) {
      const batch = await new Promise<FileSystemEntry[]>((res, rej) => reader.readEntries(res, rej));
      if (batch.length === 0) break;
      for (const child of batch) await walk(child, [...dirs, entry.name]);
    }
  };
  for (const e of entries) await walk(e, []);
  return out;
}

/** 传一个文件，onProgress 给 0–100。出错时抛 ApiError（同名冲突 code = NAME_TAKEN）。 */
export function uploadOne(file: File, opts: { folderId: string | null; replaceId?: string; asCopy?: boolean; visibility?: string; shareDeptIds?: string[] },
  onProgress: (pct: number) => void): Promise<DriveFileRow> {
  return new Promise((resolve, reject) => {
    const form = new FormData();
    form.append('file', file);
    if (opts.folderId) form.append('folderId', opts.folderId);
    if (opts.replaceId) form.append('replaceId', opts.replaceId);
    form.append('asCopy', opts.asCopy ? 'true' : 'false');
    if (opts.visibility) form.append('visibility', opts.visibility);
    for (const id of opts.shareDeptIds ?? []) form.append('shareDeptIds', id);
    const x = new XMLHttpRequest();
    x.open('POST', '/api/drive/files');
    const token = getToken();
    if (token) x.setRequestHeader('Authorization', `Bearer ${token}`);
    x.setRequestHeader('X-Terminal-Id', terminalId());
    x.upload.onprogress = (e) => { if (e.lengthComputable) onProgress(Math.min(99, Math.round((e.loaded * 100) / e.total))); };
    x.onload = () => {
      if (x.status >= 200 && x.status < 300) { onProgress(100); resolve(JSON.parse(x.responseText) as DriveFileRow); return; }
      let code = 'UPLOAD_FAILED';
      let message = x.status === 413 ? '文件太大，传不上去' : '没传上去';
      try { const j = JSON.parse(x.responseText) as { code?: string; message?: string }; code = j.code ?? code; message = j.message ?? message; } catch { /* 不是 JSON */ }
      reject(new ApiError(code, message, x.status));
    };
    x.onerror = () => reject(new ApiError('NETWORK', '网络断了，没传上去', 0));
    x.send(form);
  });
}

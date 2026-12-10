// 文件类型图标：一张折角的纸，下面一条带颜色的类型标签（PDF 红、Word 蓝、Excel 绿、PPT 橙……）。
// 是通常的「文档」样子，不用微软、Adobe 的官方标志（商标）。卡片上用「方块」样式（带字），按钮、小标签里用不带字的小图标。

export type FileKind = 'word' | 'excel' | 'ppt' | 'pdf' | 'image' | 'cad' | 'web' | 'other';

const KIND: Record<FileKind, { color: string; label: string }> = {
  word: { color: '#2B5FB4', label: 'DOC' },
  excel: { color: '#1F7A45', label: 'XLS' },
  ppt: { color: '#C8541E', label: 'PPT' },
  pdf: { color: '#D93831', label: 'PDF' },
  image: { color: '#6B3FA0', label: 'IMG' },
  cad: { color: '#4B5160', label: 'CAD' },
  web: { color: '#2A4A85', label: 'WEB' },
  other: { color: '#6B7280', label: '' },
};

/** 文件名或扩展名（「报价单.xlsx」「XLSX」「pdf」都行）→ 种类。 */
export function fileKind(nameOrExt: string): FileKind {
  const s = (nameOrExt || '').toLowerCase();
  const ext = s.includes('.') ? s.slice(s.lastIndexOf('.') + 1) : s;
  if (['doc', 'docx', 'docm', 'dotx', 'wps', 'rtf', 'odt'].includes(ext)) return 'word';
  if (['xls', 'xlsx', 'xlsm', 'csv', 'et', 'ods'].includes(ext)) return 'excel';
  if (['ppt', 'pptx', 'potx', 'odp'].includes(ext)) return 'ppt';
  if (ext === 'pdf') return 'pdf';
  if (['png', 'jpg', 'jpeg', 'webp', 'gif', 'bmp', 'svg'].includes(ext)) return 'image';
  if (['dxf', 'dwg', 'step', 'stp'].includes(ext)) return 'cad';
  if (ext === '网页' || ext === 'web' || ext === 'html') return 'web';
  return 'other';
}

function labelOf(nameOrExt: string, kind: FileKind): string {
  if (KIND[kind].label) return KIND[kind].label;
  const s = nameOrExt || '';
  return (s.includes('.') ? s.slice(s.lastIndexOf('.') + 1) : s).toUpperCase().slice(0, 3);
}

/** 折角的纸。h 是高度；label 为空就只画色带不写字（小尺寸用）。 */
function DocIcon({ color, label, h }: { color: string; label: string; h: number }) {
  return (
    <svg className="ft-doc" width={Math.round((h * 22) / 26)} height={h} viewBox="0 0 22 26" aria-hidden="true">
      <path d="M3.5 .75h10.2l6.55 6.55V23.5a1.75 1.75 0 0 1-1.75 1.75H3.5a1.75 1.75 0 0 1-1.75-1.75V2.5A1.75 1.75 0 0 1 3.5.75z" fill="#fff" stroke="#CDD2DA" strokeWidth={1.2} />
      <path d="M13.7.75V5.5a1.8 1.8 0 0 0 1.8 1.8h4.75" fill="#EEF0F3" stroke="#CDD2DA" strokeWidth={1.2} strokeLinejoin="round" />
      <path d="M5 9.5h7M5 12h10" stroke="#D9DDE3" strokeWidth={1.2} strokeLinecap="round" />
      <rect x={0} y={14.2} width={17.5} height={7.8} rx={1.6} fill={color} />
      {label && <text x={8.75} y={20.15} textAnchor="middle" fontFamily="Inter, Arial, sans-serif" fontSize={5.6} fontWeight={700} fill="#fff" letterSpacing={0.2}>{label}</text>}
    </svg>
  );
}

/** 卡片上的文件图标（带类型字）。size 和以前一样，大致是宽度。 */
export function FileTile({ name, size = 34 }: { name: string; size?: number }) {
  const kind = fileKind(name);
  return <DocIcon color={KIND[kind].color} label={labelOf(name, kind)} h={size + 4} />;
}

/** 按钮、小标签里的小图标：不写字。 */
export function FileGlyph({ name, size = 14 }: { name: string; size?: number }) {
  const kind = fileKind(name);
  return <DocIcon color={KIND[kind].color} label={size >= 20 ? labelOf(name, kind) : ''} h={size + 2} />;
}

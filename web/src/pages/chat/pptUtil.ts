// PPT 模板库：能选的模板清单、封面图地址（选择窗、换个风格、输入框「＋」都用）。
import { useQuery } from '@tanstack/react-query';
import { get } from '../../lib/api';
import type { PptTemplateRow } from '../../lib/types';

/** 同事能不能自己挑 PPT 模板。现在关着：做 PPT 一律用「自由设计」（助手按内容逐页设计版式和图示），
 *  输入框「＋」里的「PPT 模板」、选了做 PPT 的技能时弹出的选择窗、文件卡上的「换个风格」都不显示。
 *  模板库和这几处的代码都留着，要放开改成 true 就行。 */
export const PPT_TEMPLATE_PICK: boolean = false;

export const coverOf = (t: { id: string }) => `/api/ppt-templates/${t.id}/preview/1`;

export function usePptTemplates(enabled = true) {
  return useQuery({ queryKey: ['ppt-templates'], staleTime: 300_000, enabled, queryFn: () => get<PptTemplateRow[]>('/api/ppt-templates') });
}

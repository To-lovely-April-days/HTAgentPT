// 与后端契约对应的最小类型集。
import type React from 'react';

export type Classification = 'Confidential' | 'Internal' | 'Public';

export interface UserProfile {
  id: string;
  username: string;
  displayName: string;
  roleCode: string;
  roleName: string;
  companyId: string;
  companyName: string;
  classifications: Classification[];
  permissions: string[];
  customerNo: string | null;
  /** 只开资料夹对这个人生效：只摆资料夹（权限服务端已经收好） */
  driveOnly?: boolean;
  /** 默认口令、被重置过：先改口令才能用 */
  mustChangePassword?: boolean;
  /** 头像的地址（从钉钉同步来、服务器存着的）；没有头像是 null，显示默认的 */
  avatar?: string | null;
}

export interface LoginResponse {
  token: string;
  profile: UserProfile;
  supersededOther: boolean;
}

export interface QaSessionRow { id: string; title: string; createdAt: string; updatedAt: string; projectId?: string | null }

/** 一条对话的完整时间线：问答的轮次与这条对话里起过的生成会话的轮次，按时间并成一串。 */
export interface QaTimelineTurn {
  kind: 'qa' | 'gen';
  id: string; role: 'user' | 'assistant'; text: string;
  sources: string | null; payload: string | null;
  genSessionId: string | null; templateName: string | null; at: string;
  /** 问答分流结果；通用回答重开历史时仍显示同一提示。 */
  intent?: string | null;
  /** 存下来的那条回答，和本人给过的反馈 */
  messageId?: string | null; helpful?: boolean | null; feedbackReason?: string | null;
}
export interface QaTimeline {
  turns: QaTimelineTurn[];
  /** 还没生成完的那一份，可以接着填 */
  resume: { sessionId: string; templateName: string } | null;
}

export interface QaMessageRow {
  id: string; question: string; rewrittenQuery: string | null; answer: string | null;
  sources: string | null; noResultHints: string | null; helpful: boolean | null; at: string;
  /** 这一轮长出来的结果件（jsonb 字符串）：{kind,data}，打开历史对话时照着重建 */
  payload?: string | null;
  intent?: string | null;
}

export interface Source {
  index: number; chunkId: number; docId: string; docTitle: string;
  section: string | null; pageNo: number | null; score: number;
  classification: Classification; excerpt: string;
  /** 该来源页上的解析图片（FR-4.9 来源出图）；内容经 /api/files/{docId}/images/{id} 鉴权取。 */
  images?: SourceImage[];
}

export interface SourceImage { id: number; caption: string | null; pageNo: number | null; }

export interface ProjectRow {
  projectNo: string; customerName: string; year: number; deviceType: string;
  deviceModel: string | null; specParams: string | null; contractAmount: number | null;
  deliveryStatus: string | null; ownerId: string | null; ownerName: string | null; updatedAt: string;
  /** 地域等条件未落到权威字段时，服务端可将结果标成待核实候选。 */
  isCandidate?: boolean;
  truncated?: boolean;
}

export interface ProjectSearchResult {
  rows: ProjectRow[];
  /** 金额列是否在结果中——由服务端按角色裁剪决定，前端只是照着渲染。 */
  amountVisible: boolean;
  /** 带了金额筛选但无金额可见权限：条件被忽略，需如实告知。 */
  amountFilterIgnored: boolean;
}

export interface ProjectDocRow {
  docId: string; title: string; docCategory: string;
  classification: Classification; parseStatus: string; uploadedAt: string;
}

export interface ProjectDetail { row: ProjectRow; documents: ProjectDocRow[]; }

export const DELIVERY_LABEL: Record<string, string> = {
  InProgress: '进行中', Delivered: '已交付', Closed: '已结项',
};

// ── 故障案例（B 组）───────────────────────────────────────────
export type CaseSyncStatus = 'Local' | 'Pending' | 'Shared' | 'Rejected';

export interface CaseRow {
  id: string; caseNo: string; deviceModel: string; alarmCode: string | null;
  phenomenon: string; result: string; syncStatus: CaseSyncStatus;
  sourceCompany: string | null; createdAt: string; updatedAt: string;
}

export interface CaseModelGroup {
  deviceModel: string; count: number; ownCount: number; sharedCount: number; top: CaseRow[];
}

export interface CaseDetailData {
  id: string; caseNo: string; deviceModel: string; alarmCode: string | null;
  phenomenon: string; causeAnalysis: string; steps: string; spareParts: string | null;
  result: string; extra: Record<string, string>; syncStatus: CaseSyncStatus;
  rejectReason: string | null; sourceCompany: string | null; createdById: string;
  createdAt: string; updatedAt: string; chunkId: number | null;
}

export interface SensitiveHit { field: string; kind: string; match: string; }

// ── 语料管理（E 组）───────────────────────────────────────────
export type KbTier = 'Shared' | 'Private' | 'Public';
export type ParseStatus = 'NotParsed' | 'Queued' | 'Parsing' | 'Parsed' | 'Failed' | 'Waiting' | 'Reparsing' | 'StoredOnly';
export type ChunkStrategy = 'ByHeading' | 'ByClause' | 'ByRow' | 'BySemantic' | 'General';

export interface KbRow {
  id: string; name: string; tier: KbTier; defaultChunkStrategy: ChunkStrategy;
  description: string | null; isActive: boolean; docCount: number; chunkCount: number;
  lastUpdatedAt: string | null;
}

export interface DocRow {
  id: string; title: string; fileName: string; kbId: string; kbName: string;
  classification: Classification; parseStatus: ParseStatus; parseError: string | null;
  fileSize: number; uploadedAt: string; docCategory: string | null;
  customerName: string | null; projectNo: string | null;
  uploadedById: string; review: ReviewStatus; reviewNote: string | null;
  uploaderName: string | null; uploaderRole: string | null; reviewHint: string | null; kbNames?: string[];
  /** 上传人定的分享范围（审核时只显示） */
  visibility?: DocVisibility; shareDeptNames?: string[] | null;
}

/** 上传统计里一个人（或合计）的数：六种状态加起来等于 count。 */
export interface UploadTally {
  count: number; size: number; done: number; stored: number; working: number; failed: number; pending: number; rejected: number;
  recent: number; last: string | null;
}
export interface UploadStats { total: UploadTally; users: { userId: string; name: string; dept: string | null; tally: UploadTally }[] }

/** 上传审核：员工上传先待审核，管理员通过后才解析。 */
export type ReviewStatus = 'Approved' | 'Pending' | 'Rejected';

/** 「文件管理」里自己上传的文件。 */
export interface MyFileRow {
  id: string; title: string; fileName: string; fileSize: number; uploadedAt: string;
  docCategory: string | null; customerName: string | null; projectNo: string | null; kbName: string; kbNames?: string[];
  review: ReviewStatus; reviewNote: string | null; reviewedAt: string | null;
  parseStatus: ParseStatus; parseError: string | null; chunkCount: number;
}

export interface ParseJobRow {
  id: string; docId: string; docTitle: string; kind: string; status: string;
  attempts: number; lastError: string | null;
  queuedAt: string; startedAt: string | null; finishedAt: string | null;
}

export const KB_TIER_LABEL: Record<KbTier, string> = {
  Shared: '集团共享库', Private: '本公司私有库', Public: '对外公开库',
};
export const PARSE_LABEL: Record<ParseStatus, string> = {
  NotParsed: '待解析', Queued: '排队中', Parsing: '解析中', Parsed: '已完成', Failed: '失败',
  // 「等待」不是「失败」（10.3）：引擎不可用时任务挂起自动重试，须与失败分开呈现
  Waiting: '等待中', Reparsing: '重解析中',
  // 三维图、CAD、压缩包、视频：读不出文字，不送解析，也不算失败
  StoredOnly: '只存档',
};
/** 没成功是因为文件被加密软件加过密（开头和后端 FileFormats 里那句一致）：要上传的人解密重传，和别的失败分开说。 */
export const isEncrypted = (r: { parseStatus: string; parseError?: string | null }) =>
  r.parseStatus === 'Failed' && (r.parseError ?? '').startsWith('文件被加密软件加过密');
export const STRATEGY_LABEL: Record<string, string> = {
  ByHeading: '按章节层级', ByClause: '按条款', ByRow: '按行（表头作前缀）', BySemantic: '按语义段落', General: '通用',
};
/** 表 4-5：这些类别的文档必须关联项目编号（条件必填）。 */
export const PROJECT_LINKED_CATEGORIES = ['方案', '合同', '报价', '图纸', '交付报告', '故障记录'];

// ── 报修工单（B5/B6，FR-8.8 最简流转）─────────────────────────
export type TicketStatus = 'Submitted' | 'Assigned' | 'InProgress' | 'Resolved' | 'Closed';
export interface TicketTrailEntry { at: string; by: string; status: string; note: string | null; forCustomer: boolean; }
export interface TicketRow {
  id: string; ticketNo: string; customerNo: string; deviceNo: string; description: string;
  contact: string; status: TicketStatus; assigneeId: string | null; assigneeName: string | null;
  trail: TicketTrailEntry[]; createdAt: string; updatedAt: string;
}
export const TICKET_LABEL: Record<TicketStatus, string> = {
  Submitted: '已提交', Assigned: '已受理', InProgress: '处理中', Resolved: '已解决', Closed: '已关闭',
};

// ── 方案生成（A4-A12）与条款库（FR-5.18）───────────────────────
export type SlotFillSource = 'Template' | 'Inherited' | 'AiSuggested' | 'Confirmed';

export interface TemplateRowT {
  id: string; name: string; docType: string; isEnabled: boolean;
  slotCount: number; incompleteSlots: number; updatedAt: string; lastUsedAt: string | null;
}

export interface SlotDef {
  id: string; tag: string; name: string; section: string; dataType: string;
  unit: string | null; choices: string | null; required: boolean; stage: 'Current' | 'Later';
  forbidInherit: boolean; prompt: string | null; suggestSource: string | null;
  subFields: string | null; sortOrder: number;
}
export interface SlotState {
  tag: string; value: string | null; source: SlotFillSource | null; confirmed: boolean;
  userTouched: boolean; origin: string | null; updatedAt: string | null;
}
export interface SlotView { def: SlotDef; state: SlotState; }

export interface SessionView {
  id: string; templateId: string; templateName: string; projectHint: string | null;
  baseProjectNo: string | null; status: 'Draft' | 'Completed'; slots: SlotView[];
  updatedAt: string; outputFileName: string | null;
}
export interface SessionRowT {
  id: string; templateName: string; baseProjectNo: string | null; status: 'Draft' | 'Completed';
  total: number; done: number; updatedAt: string;
}
export interface BaseCandidate {
  projectNo: string; customerName: string; year: number; deviceType: string;
  deviceModel: string | null; specParams: string | null; deliveryStatus: string | null;
  inheritableSlots: number; linkedDocs: number;
}
export interface SuggestEvidence { sourceTitle: string; section: string | null; pageNo: number | null; excerpt: string; chunkId: number | null; }
export interface SlotSuggestion { tag: string; value: string | null; evidence: SuggestEvidence[]; hasEvidence: boolean; note: string | null; }
export interface CompletenessView {
  canRender: boolean; total: number; done: number;
  incomplete: { tag: string; name: string; section: string; reason: string }[];
}
export interface PreviewView {
  sections: { section: string; items: { tag: string; name: string; value: string | null; sourceLabel: string; origin: string | null }[] }[];
  pdfFileKey: string | null;
}
export interface RenderResult { sessionId: string; outputFileName: string; slotsFilled: number; leftBlank: number; }

// ── 对话式生成（A4 聊天形态）──────────────────────────────────
export interface GenChatMsg { id: number; role: 'user' | 'assistant'; content: string; payload: string | null; at: string; }
export interface GenChatProgress { total: number; done: number; canRender: boolean; outputFileName: string | null; }
export interface GenChatStateView { messages: GenChatMsg[]; progress: GenChatProgress; }
export interface GenChatTurnResult { newMessages: GenChatMsg[]; progress: GenChatProgress; }
export interface GenAsk {
  tag: string; name: string; section: string; dataType: string;
  choices: string[] | null; prompt: string | null; unit: string | null; required: boolean;
  /** 有 AI 建议待确认时的建议值 */
  suggested: string | null;
}
export interface GenSuggestion {
  tag: string; name: string; value: string | null; hasEvidence: boolean; note: string | null;
  evidence: { sourceTitle: string; section: string | null; pageNo: number | null }[];
}
/** 工况顾问的建议：模型按工艺常识给的判断，没有文档依据，界面上与资料建议分开。 */
export interface GenAdvice {
  tag: string; name: string; value: string;
  current: string | null; reason: string | null; risk: string | null;
  /** 要紧程度：high=安全相关/不改会出事，界面标红并排在前面 */
  level: 'high' | 'normal';
  /** 相对当前填写：change 要改、fill 待补、keep 与现值一致 */
  kind: 'change' | 'fill' | 'keep';
}
/** 助手消息 payload（jsonb 字符串反序列化后）：都是可选段，前端有则渲染对应交互件。 */
export interface GenChatPayload {
  asks?: GenAsk[];
  baseCandidates?: { projectNo: string; customerName: string; year: number; deviceType: string; deviceModel: string | null; inheritableSlots: number }[] | null;
  suggestions?: GenSuggestion[] | null;
  advices?: GenAdvice[] | null;
  summary?: { section: string; items: { name: string; value: string | null }[] }[] | null;
  canRender?: boolean | null;
  /** 必填没填完被拦下：可以「仍然生成」（空项留白） */
  canForce?: boolean | null;
  rendered?: { fileName: string; filled: number; blank: number } | null;
  translated?: GenTranslated | null;
  /** 设备卡：按设备展开的模板（技术协议），清单没定或刚改过时随消息下发。 */
  equipment?: GenEquipmentCard | null;
}

/** 设备目录的一项：table=第三章设备参数表，part=第四章部件清单行。 */
export interface GenEquipmentCatalogEntry {
  block: string; kind: 'table' | 'part'; title: string; name: string;
  tagPrefix: string | null; refTable: string | null; slotCount: number;
}
/** 清单上的一台（一类）设备。linkedTo 非空的是参数表自动配的第四章行，跟着表走。 */
export interface GenEquipmentItem {
  id: string | null; block: string; tagNo: string | null; name: string | null; qty: number; linkedTo: string | null;
}
export interface GenEquipmentCard { catalog: GenEquipmentCatalogEntry[]; items: GenEquipmentItem[]; decided: boolean }

/** 这一轮译出的整篇译文（FR-6.3）：文件、回填报告、命中的已审定术语。 */
export interface GenTranslated {
  taskId: string;
  fileName: string;
  direction: string;
  paragraphs: number;
  translated: number;
  /** 没能回填的元素，如实列出，不静默 */
  unfillable: string[];
  terms: TermHit[];
  notice: string | null;
  /** 中文稿里留空的项数——译文里同样是空的 */
  draftBlank: number;
}
/** 问答分流事件里携带的模板推荐（点选即开聊）。 */
/** 台账查询的结构化结果（FR-4.1）：不经模型生成，筛选条件由提问解析而来。 */
export interface LedgerTable {
  filters: {
    customer: string | null; deviceType: string | null; yearFrom: number | null; yearTo: number | null;
    keyword?: string | null; locationHint?: string | null; deliveryStatus?: string | null;
    amountMin?: number | null; amountMax?: number | null;
  };
  rows: ProjectRow[]; amountVisible: boolean; note: string;
  /** 条件涉及未建模地域或结果被截断时，展示为待核实/部分结果。 */
  isCandidate?: boolean;
  truncated?: boolean;
  /** 只命中一条时服务端直接带上项目档案，不用再点一次 */
  detail?: ProjectDetail | null;
}

/** 台账事件在旧版直接发送表格，新版可能包在 {table} 中；统一解包供两种页面使用。 */
export function unwrapLedgerTable(payload: unknown): LedgerTable | null {
  const value = payload && typeof payload === 'object' && 'table' in payload
    ? (payload as { table?: unknown }).table
    : payload;
  if (!value || typeof value !== 'object' || !Array.isArray((value as { rows?: unknown }).rows)) return null;
  return value as LedgerTable;
}

/** 只展示服务端实际解析到的条件，避免把未解析的地域词误说成“最近”。 */
export function ledgerFilterSummary(filters: LedgerTable['filters']): string {
  const f = filters;
  return [
    f.customer && `客户=${f.customer}`,
    f.deviceType && `设备=${f.deviceType}`,
    f.keyword && `关键词=${f.keyword}`,
    f.locationHint && `地点条件=${f.locationHint}`,
    f.deliveryStatus && `交付=${DELIVERY_LABEL[f.deliveryStatus] ?? f.deliveryStatus}`,
    f.yearFrom && `${f.yearFrom}${f.yearTo && f.yearTo !== f.yearFrom ? `–${f.yearTo}` : ''} 年`,
    f.amountMin != null && `金额≥${f.amountMin.toLocaleString()}`,
    f.amountMax != null && `金额≤${f.amountMax.toLocaleString()}`,
  ].filter(Boolean).join('，') || '未解析到筛选条件';
}


export interface QaTemplateRec { id: string; name: string; docType: string; slotCount: number; }

export interface ClauseRow {
  id: string; category: string; code: string; title: string; text: string; status: string;
  approvedByName: string | null; effectiveDate: string | null; supersedesId: string | null; createdAt: string;
}
export interface ClauseAssembly { clauses: ClauseRow[]; assembledText: string; }

/** 四种填充来源的标记（5.2.5）：紫色一档为「待人工确认的未决状态」，不借密级三色。 */
export const SOURCE_LABEL: Record<SlotFillSource, string> = {
  Template: '模板固定', Inherited: '继承', AiSuggested: 'AI 建议待确认', Confirmed: '已确认',
};
export const SOURCE_PILL_STYLE: Record<SlotFillSource, React.CSSProperties> = {
  Template: { background: '#eef1f5', color: '#5a6673', border: '1px solid #dde3ea' },
  Inherited: { background: 'var(--accent-bg)', color: 'var(--accent)', border: '1px solid var(--accent-line)' },
  AiSuggested: { background: '#fbeff7', color: '#8f3d74', border: '1px solid #edd2e3' },
  Confirmed: { background: '#e6f2ec', color: '#1c6b45', border: '1px solid #c2ded1' },
};

// ── 治理域（E5-E16）──────────────────────────────────────────
export interface UserRow {
  id: string; username: string; displayName: string; employeeNo: string | null;
  department: string | null; roleCode: string | null; roleName: string | null;
  companyName: string; kind: 'Employee' | 'Customer'; customerNo: string | null;
  isActive: boolean; lastLoginAt: string | null; createdAt: string; departmentId?: string | null;
  /** 头像的地址；没有头像是 null，显示姓名的第一个字 */
  avatar?: string | null;
}
export interface RoleRow {
  id: string; code: string; name: string; classifications: Classification[];
  permissions: string[]; isSystem: boolean;
}
export interface PublishRow {
  recordId: string; sourceDocId: string; sourceTitle: string; publicDocId: string;
  publicDocStatus: string | null; status: string; operatorName: string;
  createdAt: string; confirmedAt: string | null; withdrawnAt: string | null; withdrawReason: string | null;
}
export interface SyncResult {
  batchNo: string; docsUpserted: number; chunksWritten: number; vectorsReused: number;
  docsQueuedForEmbedding: number; withdrawn: number; warnings: string[];
}

// ── 翻译（D 组）──────────────────────────────────────────────
export interface TermHit { zh: string; en: string; domain: string; }
export interface BilingualPair { source: string; target: string; }
export interface TextTranslationResult {
  translation: string;
  pairs: BilingualPair[];
  termsApplied: TermHit[];
  contractNotice: string | null;
}
export interface DocxReport { paragraphs: number; translated: number; unfillable: string[]; }
export interface FileTranslationResult {
  taskId: string;
  outputFileName: string;
  report: DocxReport;
  termsApplied: TermHit[];
  contractNotice: string | null;
}
export interface TermRow {
  id: string; domain: string; zh: string; en: string; note: string | null;
  status: string; submittedBy: string | null; createdAt: string;
}

export const SYNC_LABEL: Record<CaseSyncStatus, string> = {
  Local: '本地生效', Pending: '待总部审核', Shared: '已并入共享库', Rejected: '已驳回',
};
/** 四态徽章配色与 B3 原型一致：local 灰 / pending 琥珀 / shared 绿 / rejected 红。 */
export const SYNC_PILL_STYLE: Record<CaseSyncStatus, React.CSSProperties> = {
  Local: { background: '#eef1f5', color: '#5a6673', border: '1px solid #dde3ea' },
  Pending: { background: '#fdf4e3', color: '#8a5a00', border: '1px solid #f0dcb4' },
  Shared: { background: '#e6f2ec', color: '#1c6b45', border: '1px solid #c2ded1' },
  Rejected: { background: '#fdeceb', color: '#b3261e', border: '1px solid #f5cdc9' },
};

export interface VocabRow { id: string; vocabKey: string; value: string; aliases: string | null; isActive: boolean; }

export const CLS_LABEL: Record<Classification, string> = {
  Confidential: '机密', Internal: '内部', Public: '公开',
};
export const CLS_PILL: Record<Classification, string> = {
  Confidential: 'pill pill-conf', Internal: 'pill pill-int', Public: 'pill pill-pub',
};

export const Perm = {
  QaInternal: 'qa.internal', QaPublic: 'qa.public', ProjectSearch: 'project.search',
  Generate: 'generate.doc', GenerateContract: 'generate.contract', Translate: 'translate',
  CaseRead: 'case.read', CaseWrite: 'case.write', CaseReview: 'case.review',
  TicketHandle: 'ticket.handle', CustomerSelf: 'customer.self',
  CorpusManage: 'corpus.manage', CorpusUpload: 'corpus.upload', KbManage: 'kb.manage', MetaManage: 'meta.manage',
  TemplateManage: 'template.manage', UserManage: 'user.manage',
  SystemConfig: 'system.config', AuditRead: 'audit.read',
  PriceView: 'price.view', PriceManage: 'price.manage',
} as const;

/** 对话附件：输入框里传的文件，只在这条对话里当资料用（不进知识库，密级按内部）。 */
export interface ChatAttachment {
  id: string; fileName: string; size: number;
  status: 'Queued' | 'Parsing' | 'Parsed' | 'Failed' | 'Waiting' | 'NotParsed' | 'Reparsing';
  error: string | null; charCount: number; qaSessionId: string | null; createdAt: string;
}

/** 通用助手：这一轮里模型做了哪一步（搜资料、打开原文、查项目、计算……）。 */
export interface AssistantStep {
  id: string; tool: string; label: string; detail: string; result?: string | null;
  status: 'running' | 'done' | 'error'; seconds?: number;
  /** 思考那一行（tool=think）：模型的思路原文，默认收起 */
  more?: string | null;
}

/** 回答里的任务清单（多步任务时模型列的计划）。status：todo 没开始、now 正在做、done 做完、skip 没做。steps 是这一步里调过的工具（AssistantStep 的 id）。 */
export interface PlanState {
  items: { title: string; status: 'todo' | 'now' | 'done' | 'skip'; note?: string | null; started?: string | null; ended?: string | null; steps: string[] }[];
  revisions: number; reasons: string[]; started?: string | null; finished: boolean;
}

/** 多步任务的收尾卡：自查结论、还有什么没做、最后问一句和两三个按钮。 */
export interface WrapData {
  check?: string | null; left?: string[]; ask?: string | null; options?: string[];
}

/** 通用助手的一份依据：资料切块、台账记录或附件片段。n 与回答里的 [n] 对应。 */
export interface EvidenceCard {
  n: number; kind: 'doc' | 'ledger' | 'attachment' | 'web' | 'price' | 'reg' | 'mcp'; title: string; url?: string | null; priceId?: number | null;
  docId: string | null; chunkId: number | null; section: string | null; pageNo: number | null;
  docCategory: string | null; fileName: string | null; projectNo: string | null; classification: string | null;
  text: string; highlights: { start: number; length: number }[];
}

/** 回答后的核对：引用了几处、带单位的数字核实了几个、哪些没对上。 */
export interface VerifyReport {
  cited: number; checked: number; verified: number;
  issues: { value: string; refs: number[]; sentence: string }[];
  missingRefs: number[];
}

/** 组织架构树的一个部门。 */
export interface DeptRow {
  id: string; name: string; parentId: string | null; headUserId: string | null; headName: string | null;
  sortOrder: number; memberCount: number;
}

/** 新增客户申请。 */
export interface CustomerRequestRow {
  id: string; name: string; reason: string | null; requestedById: string; requesterName: string; requesterDept: string | null;
  requestedAt: string; status: 'Pending' | 'Approved' | 'Rejected'; finalName: string | null; reviewNote: string | null;
  reviewedAt: string | null; similar: string[];
}

/** 员工上传弹窗要的：能选的库、交给谁审、我提过的客户申请。 */
export interface MyFilesContext {
  kbs: { id: string; name: string; description: string | null; docCount: number }[];
  autoApprove: boolean; approverName: string | null;
  customerRequests: CustomerRequestRow[];
}

export interface ApprovalSummary { isApprover: boolean; isAdmin?: boolean; isHead?: boolean; files: number; customers: number }

/** 助手请用户确认：问题和选项。answered 是用户后来的回答（打开历史时有）。 */
export interface AskQuestion { question: string; options: { label: string; detail: string | null }[]; multiple: boolean }
/** more：同一张卡上一起问的其余问题（要问的几件事一次问完） */
export interface AskSpec extends AskQuestion { more?: AskQuestion[] | null; answered?: string | null }

/** 助手工具生成的结果卡：计算结果、化学品数据。 */
/** 分头查：每个子代理一行（像素小人、做什么、状态、一句话结论、它自己查了哪几步）。 */
export interface AgentsCardData {
  id: string; kind: 'agents';
  items: { n: number; title: string; deliver: string; status: 'queued' | 'running' | 'done' | 'partial' | 'error';
    result: string | null; note: string | null; seconds: number;
    steps: { id: string; tool: string; label: string; detail: string; result: string | null; status: string }[] }[];
}

/** 查国家目录：重点监管危险化工工艺（原文）。 */
export interface HazardProcessCard {
  n: number; no: number; name: string; reactionType: string; monitorUnits: string; params: string; requirements: string; controls: string;
  hazards: string; typical: string; source: string; edited: boolean;
}
/** 查国家目录：一种介质（危险化学品目录 + 分类信息表、易制爆、易制毒）。没查到时 found = false。 */
export interface HazardChemCard {
  query: string; found: boolean; suggest?: string[]; n?: number; name?: string; seq?: number | null; cas?: string | null; aliases?: string | null;
  toxic?: boolean; listed?: boolean; classes?: string[]; variants?: { name: string; classes: string }[]; controlled?: string[]; note?: string | null;
}

/** step：这张卡是哪一次工具调用带出来的（AssistantStep 的 id）。列了计划的回答里，查到的资料按它收在那一步下面；老数据没有。 */
export type ToolArtifact = ToolCard & { step?: string };
type ToolCard =
  | { kind: 'calc'; code: string; stdout: string; error: string | null; images: string[]; seconds: number;
      /** 系统自动改代码之前出错的那几次（静默重跑），点开才看 */
      attempts?: { code: string; error: string; seconds: number }[] | null }
  | { kind: 'chem'; n: number; title: string; cid: number; cas: string | null; formula: string | null; weight: string | null;
      props: Record<string, string[]>; hazards: string[]; pictograms: string[]; hazchem: boolean | null; url: string }
  | { kind: 'memory'; saved: string[]; removed: string[] }
  /** 从用户这句话里摘的条件（后台对过原话，界面在右侧「这次用到的」里列，回答里不单独显示） */
  | { kind: 'conds'; items: { label: string; value: string }[] }
  /** 「要不要开文献任务」的卡：范围用户确认（能改）了才开；开过的带 taskId */
  | { kind: 'lit_offer'; spec: LitSpec; why: string; patentsReady: boolean; taskId: string | null }
  /** 文献任务做完：对比表（每篇一行，标读了全文还是只读了摘要）和统计 */
  | { kind: 'lit_result'; taskId: string; title: string; fields: string[]; stopped: boolean; notes: string[];
      rows: { n: number; kind: string; year: string; title: string; url: string; full: boolean; values: Record<string, string>; page: string | null }[];
      stats: { found: number; relevant: number; full: number; abstractOnly: number; minutes: number } }
  | { kind: 'hazard'; processes: HazardProcessCard[]; chemicals: HazardChemCard[] }
  | { kind: 'sim'; title: string; package: string; compounds: string[]; seconds: number; notes: string; fileUrl: string | null; imageUrl: string | null;
      streams: { id: string; label: string; from: string | null; to: string | null; T: number; P: number; mass: number; mole: number; vf: number; comp: Record<string, number> }[];
      units: { id: string; type: string; typeName: string; label: string; duty: number | null; dutyKind: string; props: { name: string; value: string; units: string }[] }[] }
  | { kind: 'form'; title: string; known: number; missing: number;
      groups: { name: string; items: { field: string; value: string; status: 'known' | 'must' | 'should'; why: string }[] }[] }
  | { kind: 'lit'; query: string; patents: number; papers: number; notes: string[];
      items: { n: number; kind: string; title: string; meta: string; abstract: string; url: string; fullText?: string | null }[] }
  | { kind: 'image'; file: string; question: string; answer: string; thumb: string | null }
  /** 图像模型出的图（make_image）：一次两张候选；basedOn 是在哪张图上改的（从头画是 null）；prompt 是交给图像模型的英文要求 */
  | { kind: 'made_image'; title: string; basedOn: string | null; prompt: string; images: { name: string; url: string }[]; seconds: number }
  | { kind: 'ocr'; file: string; text: string; note: string }
  | { kind: 'file'; title: string; url: string; detail: string; ok?: boolean;
      /** 助手按模板做的 PPT：每页的预览图、用的模板、检查结果 */
      pages?: string[]; template?: { id: string; name: string; license?: string; source?: string }; checks?: string[];
      /** draft：这张文件卡的编号；replaces：这是同名文件改过的一版，换掉编号是它的那一张（回答里只留一张） */
      draft?: string; replaces?: string | null }
  | { kind: 'estimate'; title: string; subtitle: string; priced: number; count: number; oldest: string | null; stale: boolean;
      total: { taxLow: number; taxHigh: number; netLow: number; netHigh: number };
      groups: { name: string; subLow: number; subHigh: number; lines: EstimateLine[] }[] }
  /** draft：边写边显示时的调用编号（草稿和正式卡片靠它对上）；partial：还在写的草稿；pending：图这类画一半没法看的，草稿只出「正在画」 */
  | { kind: 'block'; block: string; title: string; note: string; data: unknown; draft?: string; partial?: boolean; pending?: boolean; rev?: number;
      /** 这张是改过重画的：换掉编号是它的那一张 */ replaces?: string | null }
  | { kind: 'webpage'; url: string; title: string; host: string; pieces: number }
  | { kind: 'table'; style: 'matrix' | 'trend' | 'projects' | 'compare' | 'spec' | 'plain'; title: string; note: string;
      columns: { label: string; type: string }[]; rows: string[][]; highlight: number | null; draft?: string; partial?: boolean };

export interface EstimateLine {
  i: number; name: string; spec: string; qty: number | null; qtyUnit: string; status: 'ok' | 'missing' | 'unit' | 'noqty'; why: string | null;
  ref: number | null; priceLow: number | null; priceHigh: number | null; priceUnit: string | null; supplier: string | null;
  subLow: number | null; subHigh: number | null; note: string;
}

/** 价格库。 */
export interface PriceIssue { kind: string; label: string; count: number; rows: number[]; message: string }
export interface PriceTableRow {
  id: string; name: string; description: string | null; itemCount: number; versionDate: string | null; ageMonths: number; stale: boolean;
  uploadedBy: string | null; uploadedAt: string | null; versions: number; issues: PriceIssue[];
}
export interface PriceOverview { tables: PriceTableRow[]; totalItems: number; queries30d: number; staleMonths: number; materials: string[]; suppliers: string[] }
export interface PriceHit {
  id: number; tableId: string; tableName: string; versionDate: string; stale: boolean; rowNo: number; group: string | null; name: string;
  spec: string | null; material: string | null; supplier: string | null; model: string | null; code: string | null; unit: string | null;
  priceUnit: string | null; taxLow: number | null; taxHigh: number | null; netLow: number | null; netHigh: number | null; taxDerived: boolean;
  leadTime: string | null; note: string | null; changePct: number | null; versions: number;
  /** 采购记录：最近一次的采购日期、同一物料同一供应商的采购次数、含税最低最高、最早一次 */
  priceDate: string | null; purchases: number; minTax: number | null; maxTax: number | null; firstDate: string | null;
}
export interface ColumnMap { col: number; header: string; field: string; supplier: string | null }
export interface ParsedPrice {
  rowNo: number; group: string | null; name: string; spec: string | null; supplier: string | null; model: string | null;
  unit: string | null; priceUnit: string | null; taxLow: number | null; taxHigh: number | null; taxDerived: boolean;
  netLow: number | null; netHigh: number | null; date: string | null;
}
export interface PriceDiff { up: number; down: number; added: number; removed: number; same: number;
  top: { name: string; spec: string | null; supplier: string | null; old: number | null; new: number | null; pct: number }[] }
export interface PricePreview {
  sheets: string[]; sheet: string; includedSheets: string[]; headerRowNo: number; map: ColumnMap[]; sample: ParsedPrice[]; itemCount: number;
  issues: PriceIssue[]; diff: PriceDiff | null; suggestedDate: string; tableId: string | null; tableName: string;
}

/** 个人中心 › 我的记忆。 */
export interface MemoryRow { id: string; kind: string; text: string; source: 'chat' | 'manual'; createdAt: string; updatedAt: string }
export interface MemoryState { globalOn: boolean; enabled: boolean; max: number; items: MemoryRow[] }

/** PPT 模板库里能选的一套（输入框「＋ → PPT 模板」）。 */
export interface PptTemplateRow { id: string; name: string; tags: string[]; slides: number; types: string[]; previews: number; license: string }

// ── 资料夹 ──────────────────────────────────────────
/** 谁能在助手里查到：Company 按原来的规则；Department 上传人部门 + 主管；Owner 只有本人和主管。 */
export type DocVisibility = 'Company' | 'Department' | 'Departments' | 'Owner';
export interface ShareDept { id: string; name: string }
export interface DriveDept { id: string; name: string; parentId: string | null; members: number }
/** 分享给我的一份文件：谁分享的、分享给谁、什么时候。自己分享出去的也在里面（sharerId 是自己）。 */
export interface SharedFileRow {
  id: string; fileName: string; fileSize: number; docCategory: string | null; sharerId: string; sharerName: string; sharerDept: string | null;
  visibility: DocVisibility; shareDepts: ShareDept[]; sharedAt: string; reviewerName: string | null; reviewedAt: string | null; parseStatus: ParseStatus;
}
export interface DrivePerson { id: string; name: string; pending: number }
export interface DriveGroup { deptId: string | null; deptName: string; people: DrivePerson[] }
export interface DrivePeople {
  me: DrivePerson; myDept: string | null; autoApprove: boolean; approverName: string | null; canReview: boolean; groups: DriveGroup[]; myDeptId?: string | null;
}
export interface DriveFolderRow { id: string; parentId: string | null; name: string; files: number; pending: number }
export interface DriveFileRow {
  id: string; folderId: string | null; title: string; fileName: string; fileSize: number; uploadedAt: string;
  docCategory: string | null; customerName: string | null; review: ReviewStatus; reviewNote: string | null;
  reviewedAt: string | null; reviewerName: string | null; parseStatus: ParseStatus; parseError: string | null;
  visibility: DocVisibility; classification: Classification; version: number; olderLive: boolean;
  deletedAt: string | null; folderPath: string | null; shareDepts?: ShareDept[] | null;
}
export interface DriveListing { ownerId: string; ownerName: string; mine: boolean; folders: DriveFolderRow[]; files: DriveFileRow[] }

// ── 注册、职位 ───────────────────────────────────────
export interface SignupOptions { signup: boolean; driveOnly: boolean }
export interface PositionPick { id: string; name: string; departmentId: string; departmentName: string; isManager: boolean; approverName: string }
export interface SignupState {
  status: 'Pending' | 'Rejected' | 'Approved'; displayName: string; username: string;
  positionName: string; departmentName: string; approverName: string; note: string | null;
}
export interface SignupRow {
  id: string; displayName: string; username: string; employeeNo: string | null; positionId: string; positionName: string;
  isManager: boolean; departmentId: string; departmentName: string; roleName: string; currentHeadName: string | null; forAdmin: boolean; submittedAt: string;
}
export interface PositionRow {
  id: string; name: string; departmentId: string; departmentName: string; isManager: boolean; roleId: string; roleName: string;
  isActive: boolean; sortOrder: number; members: number; pending: number;
}

// ── 文献任务（后台跑的） ─────────────────────────────────────
export interface LitSpec {
  topic: string; keywords: string[]; papers: boolean; patents: boolean;
  maxPapers: number; maxFull: number; minutes: number; fields: string[]; purpose: string;
}
export type LitStatus = 'Queued' | 'Running' | 'Stopping' | 'Done' | 'Failed';
export interface LitItemRow {
  n: number; kind: string; title: string; year: string; url: string; full: boolean; read: boolean; why: string | null; note: string | null;
  rows: Record<string, string>[];
}
export interface LitTaskRow {
  id: string; sessionId: string; title: string; status: LitStatus; error: string | null;
  createdAt: string; startedAt: string | null; finishedAt: string | null; resultMessageId: string | null;
  spec: LitSpec;
  progress: {
    stage: 'search' | 'screen' | 'download' | 'read' | 'organize' | 'done';
    found: number; relevant: number; fullWanted: number; downloaded: number; read: number; bytes: number; sandbox: boolean;
    notes: string[]; logs: { at: string; text: string; detail: string | null }[]; items: LitItemRow[];
  };
}

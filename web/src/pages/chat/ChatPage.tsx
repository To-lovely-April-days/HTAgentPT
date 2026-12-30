// 唯一入口：一个对话窗口，一份上下文。
// 用户说什么，系统就做什么——问知识、查台账、要翻译、看案例、出文档，
// 全部在这条对话流里就地完成，不切页面、不换标签。
//
// 对话骨架用 @assistant-ui/react 的 external store：消息状态由我们自己持有
// （问答走 SSE，方案生成走生成会话的回合端点），assistant-ui 负责消息流、
// 自动滚动、输入框与运行态。领域结果卡按消息 id 从我们自己的表里取，
// 不经它的 part 体系——那样两边都不别扭。
import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState } from 'react';
import type { ClipboardEvent as ReactClipboardEvent, ReactNode } from 'react';
import { createPortal } from 'react-dom';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useLocation, useNavigate } from 'react-router-dom';
import {
  AssistantRuntimeProvider, ComposerPrimitive, MessagePrimitive,
  ThreadPrimitive, useAuiState, useExternalStoreRuntime,
} from '@assistant-ui/react';
import { ApiError, download, get, post, put, sse } from '../../lib/api';
import { useAuth } from '../../lib/auth';
import { Perm, unwrapLedgerTable } from '../../lib/types';
import type {
  CaseDetailData, CaseRow, ChatAttachment, GenChatPayload, GenChatTurnResult, KbRow, LedgerTable, LitTaskRow, QaSessionRow, VocabRow,
  QaTemplateRec, QaTimeline, SessionRowT, SessionView, Source, TextTranslationResult, TicketRow,
  AssistantStep, EvidenceCard as EvidenceRef, VerifyReport, AskSpec, ToolArtifact, AgentsCardData, PlanState, PptTemplateRow, WrapData,
} from '../../lib/types';
import { AgentsCard } from './AgentsCard';
import { PlanCard } from './PlanCard';
import { WrapCard } from './WrapCard';
import { RefPanel, StepsCard, VerifyBar } from './AssistantParts';
import { UsedPanel } from './UsedPanel';
import { CompareView } from './CompareView';
import { LitSessionCtx } from './LitCards';
import type { UsedCond } from './UsedPanel';
import { ArtifactCards, AskCard, isProcessCard } from './ToolCards';
import { PcAllowBar, PcTakeover, usePcHandoff } from './PcHandoff';
import { SideSlotCtx } from '../../Shell';
import { TaskList } from '../../components/TaskList';
import { Icon } from '../../components/Icons';
import { Btn } from '../../components/Kit';
import { AvatarPet } from '../../components/pet/AvatarPet';
import { FileGlyph } from '../../components/FileTypeIcon';
import { Notice } from './Notice';
import { ATTACH_ACCEPT, formatSize, useAttachments } from './useAttachments';
import type { PendingFile } from './useAttachments';
import { Prose } from '../../components/Prose';
import { ErrorBox } from '../../components/Common';
import { AdviceCard, EquipmentCard, EvidenceCard, SummaryCard } from '../generate/ChatCards';
import { AgentProgressCard, BaseCards, CasesCard, LedgerCard, mergeAgentSteps, NoResultCard, SourcesCard, TemplatePicker, TicketsCard, TranslatedCard, TranslationCard } from './ResultCards';
import type { AgentStep } from './ResultCards';
import { LivePreview } from './LivePreview';
import { Home } from './home/Home';
import { ThinkingStage } from '../../components/pet/ThinkingStage';
import { MsgActions } from './MsgActions';
import { ThinkPicker, fallbackOptions } from './ThinkPicker';
import type { Level, LevelsInfo } from './ThinkPicker';
import { PreviewPanel } from './preview/PreviewPanel';
import { PidEditor } from './blocks/pid/PidEditor';
import { PidEditCtx } from './blocks/pid/pidEdit';
import type { Panel } from './preview/PreviewPanel';
import { pptLiveApply, pptLiveDone, pptLiveRunning, pptLiveStop } from './preview/PptLive';
import type { PptLive } from './preview/PptLive';
import type { WebTab } from './preview/WebBrowser';
import { PreviewCtx, htmlBlocks, isModelFile } from '../../components/code/preview';
import { PlusMenu } from './PlusMenu';
import { PptPicker } from './PptTemplates';
import { PPT_TEMPLATE_PICK, usePptTemplates } from './pptUtil';
import type { PlusProps } from './PlusMenu';
import { scopeLabel } from './composerUtil';
import type { PluginRow, ProjectRow, Scope, ScopeOptions, SkillRow } from './composerUtil';
import { ProjectDialog, ProjectHome } from './ProjectHome';
import { AgentWelcome } from './AgentWelcome';
import { AGENTS, type AgentDef } from '../front/agentList';
import type { ProjectEdit } from './ProjectHome';
import type { PreviewItem } from '../../components/code/preview';

/** 对话里的一条消息。text 是正文，其余字段是这一轮长出来的结果件。 */
interface Msg {
  id: string;
  role: 'user' | 'assistant';
  text: string;
  streaming?: boolean;
  error?: string;
  intent?: string;
  agentSteps?: AgentStep[];
  sources?: Source[];
  noResult?: { message: string; docs: string[] };
  table?: LedgerTable;
  translation?: (TextTranslationResult & { direction: string; source: string | null; sourceText: string }) | null;
  cases?: { rows: CaseRow[]; detail: CaseDetailData | null; keyword: string; note: string };
  tickets?: { rows: TicketRow[]; status: string | null; note: string };
  templates?: QaTemplateRec[] | null;
  gen?: GenChatPayload;          // 方案生成的一轮
  files?: string[];              // 用户这句话带的文件（只显示文件名）
  skill?: string;                // 用户这一问点名用的技能
  genSessionId?: string;
  // 通用助手这一轮：过程、依据（用到的 / 没用上的）、核对结果、用时、提示
  steps?: AssistantStep[];
  evidence?: { used: EvidenceRef[]; other: EvidenceRef[] };
  verify?: VerifyReport;
  seconds?: number | null;
  /** 这一问模型一共写了多少个 token（想的加答的）。回答时服务器边写边报，答完随回答存着；模型服务不报用量时没有。 */
  tokens?: number | null;
  notice?: string;
  ask?: AskSpec;                 // 助手停下来请你确认
  artifacts?: ToolArtifact[];    // 计算结果、化学品数据等卡片
  messageId?: string;            // 存下来的那条回答（反馈用）
  at?: string;                   // 什么时候答的（历史对话里带回来的）
  helpful?: boolean | null;
  feedbackReason?: string | null;
  level?: string;                // 这一轮用的思考档位（fast / standard / deep）
  truncated?: boolean;           // 写到「回答最长」停了
  unfinished?: string[];         // 计划里没做完的步骤（轮数用完等）：给「接着做」
  interrupted?: boolean;         // 做到一半断了（服务器重启、出错、点了停）：做完的步骤存着，给「接着做」
  wrap?: WrapData;               // 多步任务的收尾卡
  agents?: AgentsCardData[];     // 分头查：每次一张，子代理的进度和结论
  plan?: PlanState | null;       // 多步任务的任务清单
}

const MsgCtx = createContext<{
  byId: Map<string, Msg>;
  busy: boolean;
  focusSource: number | null;
  setFocusSource: (n: number | null) => void;
  pickTemplate: (t: QaTemplateRec) => void;
  genTurn: (body: Record<string, unknown>) => Promise<void>;
  correctIntent: (q: string) => void;
  genSessionId: string | null;
  refs: { msgId: string; focus: number | null } | null;
  showRefs: (msgId: string, focus?: number | null) => void;
  sendText: (text: string) => void;
  openPreview: (item: PreviewItem) => void;
  /** 深度档开着、员工能自己选时，回答下面有「深度再答」 */
  deepOk: boolean;
  deepAgain: (question: string) => void;
}>({
  byId: new Map(), busy: false, focusSource: null, setFocusSource: () => {},
  pickTemplate: () => {}, genTurn: async () => {}, correctIntent: () => {}, genSessionId: null,
  refs: null, showRefs: () => {}, sendText: () => {}, openPreview: () => {}, deepOk: false, deepAgain: () => {},
});

/** 网页来源：同一个网址的几段依据合在一起，给浏览面板标黄用。 */
function webItem(cards: EvidenceRef[], n: number): PreviewItem | null {
  const c = cards.find((x) => x.n === n);
  if (!c || c.kind !== 'web' || !c.url) return null;
  const same = cards.filter((x) => x.kind === 'web' && x.url === c.url);
  const quotes = same.map((x) => (x.highlights.length > 0 ? x.highlights.map((h) => x.text.slice(h.start, h.start + h.length)).join('\n') : x.text));
  return { kind: 'web', url: c.url, title: c.title, label: `[${n}]`, quotes };
}

/** 长回答（够长、有好几个标题）可以在面板里按文档看。 */
const isLongDoc = (text: string) => text.length > 1500 && (text.match(/^#{1,3}\s/gm) ?? []).length >= 3;

export default function ChatPage() {
  const { profile } = useAuth();
  const has = (p: string) => profile?.permissions.includes(p) ?? false;
  const [msgs, setMsgs] = useState<Msg[]>([]);
  // 正在打开的那条历史对话：点下去马上在左栏亮起来、顶上走一条细线，不然等数据那一会儿看着像没反应
  const [opening, setOpening] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [qaSessionId, setQaSessionId] = useState<string | null>(null);
  const [genSessionId, setGenSessionId] = useState<string | null>(null);
  const [genTitle, setGenTitle] = useState<string | null>(null);
  const [focusSource, setFocusSource] = useState<number | null>(null);
  // 右侧参考资料：看的是哪条回答、聚焦第几条依据。null 为收起
  const [refs, setRefs] = useState<{ msgId: string; focus: number | null } | null>(null);
  const showRefs = useCallback((msgId: string, focus: number | null = null) => setRefs({ msgId, focus }), []);
  // 右侧「这次用到的」：对话里才有；收没收记在这台电脑上
  const [usedOpen, setUsedOpen] = useState(() => {
    try { return localStorage.getItem('htlab.used.open') !== '0'; } catch { return true; }
  });
  const toggleUsed = (v: boolean) => {
    setUsedOpen(v);
    try { localStorage.setItem('htlab.used.open', v ? '1' : '0'); } catch { /* 存不了就只在本页生效 */ }
  };
  const [showPreview, setShowPreview] = useState(true);
  // 右侧预览面板：网页代码、网页浏览、长文档、文件。打开时盖住参考资料
  const [panel, setPanel] = useState<Panel | null>(null);
  // 右侧画图栏：开着哪张 PID（卡片编号）。开着时助手改图在这张上接着改
  const [pidEdit, setPidEdit] = useState<{ draft: string; title: string; play?: boolean } | null>(null);   // play：助手刚画的，从空白一步步画出来
  const pidEditRef = useRef(pidEdit);
  const pidClosed = useRef(new Set<string>());   // 用户自己关掉的那张，助手接着画也不再自动弹开
  // 助手开始画 PID（或画好了）：右边打开画图栏跟着画；已经开着的换到这张。屏幕太窄时不自动开，点卡片上的「在右边改」
  const autoPid = (p: Record<string, unknown>) => {
    if (p.kind !== 'block' || p.block !== 'pid' || typeof p.draft !== 'string') return;
    const cur = pidEditRef.current;
    if (cur?.draft === p.draft || pidClosed.current.has(p.draft) || (!cur && window.innerWidth < 1100)) return;
    setPanel(null); setRefs(null);
    const next = { draft: p.draft, title: (p.title as string) || cur?.title || '管道及仪表流程图', play: true };
    pidEditRef.current = next;
    setPidEdit(next);
  };
  useEffect(() => { pidEditRef.current = pidEdit; }, [pidEdit]);
  // 正在做的 PPT：画好一页多一页，右侧实时看
  const [pptLive, setPptLive] = useState<PptLive | null>(null);
  const [webTabs, setWebTabs] = useState<WebTab[]>([]);
  const [webActive, setWebActive] = useState(0);
  // 助手联网时自动开右侧网页；人正在看文件、文档、网页预览之类别的东西时不抢
  const panelRef = useRef(panel);
  useEffect(() => { panelRef.current = panel; }, [panel]);
  const autoWeb = (url: string, title?: string) => {
    if ((panelRef.current && panelRef.current.kind !== 'web') || pidEditRef.current) return;
    openPreview({ kind: 'web', url, title });
  };
  const openPreview = useCallback((item: PreviewItem) => {
    setPidEdit(null);
    if (item.kind === 'web') {
      setWebTabs((tabs) => {
        // 内置浏览器的标签按标签号认，别的按网址认
        const at = item.live ? tabs.findIndex((t) => t.live === item.live) : tabs.findIndex((t) => !t.live && t.url === item.url);
        if (at >= 0) {
          setWebActive(at);
          return tabs.map((t, i) => (i === at ? { ...t, quotes: item.quotes ?? t.quotes, label: item.label ?? t.label, title: t.title ?? item.title } : t));
        }
        setWebActive(tabs.length);
        return [...tabs, { url: item.url, title: item.title, label: item.label, quotes: item.quotes, live: item.live }];
      });
      setPanel({ kind: 'web' });
    } else setPanel(item);
  }, []);
  const closeWebTab = useCallback((i: number) => {
    setWebTabs((tabs) => {
      const next = tabs.filter((_, k) => k !== i);
      if (next.length === 0) setPanel(null);
      setWebActive((a) => Math.max(0, Math.min(a > i ? a - 1 : a, next.length - 1)));
      return next;
    });
  }, []);
  // 网页标签切到「可操作」、或内置浏览器里冒出新标签（网页自己开的新窗口、助手开的）
  const setLive = useCallback((i: number, live: string, url?: string, title?: string) => {
    setWebTabs((tabs) => tabs.map((t, k) => (k === i ? { ...t, live, url: url ?? t.url, title: title || t.title } : t)));
  }, []);
  const adoptTabs = useCallback((extra: WebTab[]) => {
    setWebTabs((tabs) => {
      const known = new Set(tabs.map((t) => t.live));
      const add = extra.filter((t) => !known.has(t.live)).slice(0, Math.max(0, 8 - tabs.length));
      return add.length ? [...tabs, ...add] : tabs;
    });
  }, []);
  const [revision, setRevision] = useState(0);
  // 首页输入框上的处理方式：自动判断，或指定查资料/查项目/出文档（走服务端的 forcedIntent）
  const [mode, setMode] = useState<Mode>('auto');
  // 资料范围：全部 / 某个知识库 / 某一类文档。对一条对话一直生效，随检索条件下发（服务端检索本来就支持）
  const [scope, setScope] = useState<Scope>(ALL_SCOPE);
  const canScope = has(Perm.QaInternal);
  // 「＋」里点名的技能：只管下一问，发出去就清掉
  const [skill, setSkill] = useState<SkillRow | null>(null);
  // 从智能体库进来的：第一屏换成这个智能体的欢迎页；技能换了、去掉了就不算了
  const [agent, setAgent] = useState<AgentDef | null>(null);
  useEffect(() => { if (agent && skill?.code !== agent.skill) setAgent(null); }, [skill, agent]);
  const skills = useQuery({ queryKey: ['chat-skills'], staleTime: 300_000, queryFn: () => get<SkillRow[]>('/api/chat/skills') });
  // 「＋ → 插件」的工具开关：关掉的记在这台电脑上，以后每一问都带上
  const plugins = useQuery({ queryKey: ['chat-plugins'], staleTime: 300_000, queryFn: () => get<PluginRow[]>('/api/chat/plugins') });
  const [off, setOff] = useState<string[]>(() => {
    try { const v = JSON.parse(localStorage.getItem(OFF_KEY) ?? '[]'); return Array.isArray(v) ? v.filter((x) => typeof x === 'string') : []; } catch { return []; }
  });
  const toggleOff = useCallback((code: string) => setOff((cur) => {
    const next = cur.includes(code) ? cur.filter((c) => c !== code) : [...cur, code];
    try { localStorage.setItem(OFF_KEY, JSON.stringify(next)); } catch { /* 存不了就只管这一页 */ }
    return next;
  }), []);
  // 「＋ → PPT 模板」选的模板：这次对话做 PPT 都用它，开新对话清掉
  const [ppt, setPpt] = useState<PptTemplateRow | null>(null);
  const [pptPick, setPptPick] = useState(false);
  const pptList = usePptTemplates(PPT_TEMPLATE_PICK);
  // 项目：这条对话在哪个项目里（新对话就是要建在哪个项目里）。对话还没开始、又在项目里时，显示项目首页
  const [projectId, setProjectId] = useState<string | null>(null);
  // 'new' = 侧栏点的新建（建好进项目首页）；'here' = 「＋」菜单里点的新建（建好把这条对话放进去）
  const [projectDlg, setProjectDlg] = useState<ProjectEdit | 'new' | 'here' | null>(null);
  const projects = useQuery({ queryKey: ['chat-projects'], queryFn: () => get<ProjectRow[]>('/api/chat-projects') });
  // 思考档位：自动，加上现在这个模型有的几档（服务器报上来的：Muse Glimmer 四档，Qwen 三档）。
  // 没动过就是后台定的默认档位（现在默认是极深，没有这一档的模型上是深度）；选了只管这一个对话，开新对话回到默认档位
  const [levelPick, setLevel] = useState<Level | null>(null);
  const levels = useQuery({ queryKey: ['chat-levels'], staleTime: 60_000, queryFn: () => get<LevelsInfo>('/api/chat/levels') });
  const canPickLevel = levels.data?.userChoice ?? false;
  const deepOk = canPickLevel && (levels.data?.deepAvailable ?? false);
  const levelOptions = levels.data?.options ?? fallbackOptions(deepOk);
  // 后台的默认档位。默认是深度或极深、但模型服务的上下文还不够开时，退到自动；默认是极深而现在的模型没有这一档，按深度
  const defaultLevel: Level = (() => {
    const d = levels.data?.default;
    if (d === 'fast' || d === 'standard') return d;
    if ((d === 'deep' || d === 'max') && deepOk) return d === 'max' && !levelOptions.some((o) => o.code === 'max') ? 'deep' : d;
    return 'auto';
  })();
  const level: Level = levelPick ?? defaultLevel;
  // 输入框里传文件：附件按内部资料处理，要内部问答权限；填文档时不收（那条路不读附件）
  const canAttach = has(Perm.QaInternal);
  const att = useAttachments();
  // 库清单与词表只对内部员工开放，越权请求会进审计——没这个权限就别去要
  const kbs = useQuery({ queryKey: ['kbs'], enabled: canScope, staleTime: 300_000, queryFn: () => get<KbRow[]>('/api/kbs') });
  const cats = useQuery({ queryKey: ['vocab', 'doc_category'], enabled: canScope, staleTime: 300_000,
    queryFn: () => get<VocabRow[]>('/api/vocab/doc_category') });
  const scopeOptions = useMemo<ScopeOptions>(() => ({
    kbs: (kbs.data ?? []).filter((k) => k.isActive).map((k) => ({ id: k.id, name: k.name })),
    cats: (cats.data ?? []).filter((c) => c.isActive).map((c) => c.value),
  }), [kbs.data, cats.data]);
  const sideSlot = useContext(SideSlotCtx);
  const location = useLocation();
  const seq = useRef(0);
  const nav = useNavigate();
  const qc = useQueryClient();
  // 记忆：默认开着；「＋」里一点就关、再点就开，和个人中心的开关是同一个
  const mem = useQuery({ queryKey: ['my-memories'], staleTime: 60_000, retry: false,
    queryFn: () => get<{ globalOn: boolean; enabled: boolean }>('/api/profile/memories') });
  const toggleMemory = useCallback(async () => {
    if (!mem.data) return;
    try { await put('/api/profile/memories/enabled', { enabled: !mem.data.enabled }); } catch { /* 下面重取，显示实际状态 */ }
    void qc.invalidateQueries({ queryKey: ['my-memories'] });
    void qc.invalidateQueries({ queryKey: ['home-today'] });
  }, [mem.data, qc]);
  const sessions = useQuery({ queryKey: ['qa-sessions'], queryFn: () => get<QaSessionRow[]>('/api/qa-sessions') });
  const [sideOpen, setSideOpen] = useState<'search' | null>(null);
  const [sideQuery, setSideQuery] = useState('');

  // 「停止生成」：正在答的这一轮的连接，按停止就断开（服务端收到断开会把做到哪存下来，可以「接着做」）
  const abortRef = useRef<AbortController | null>(null);
  // 开在桌面端里时，助手能替用户操作这台电脑（发微信、开软件……）：动之前在输入框上面问一声，操作时主窗口收成小窗口
  const pc = usePcHandoff(useCallback(() => abortRef.current?.abort(), []));
  const { ready: pcReadyRef, handle: pcHandle, restore: pcRestore } = pc;
  const newId = () => `m${++seq.current}-${Date.now()}`;
  const push = (m: Msg) => setMsgs((x) => [...x, m]);
  const patch = (id: string, p: Partial<Msg>) =>
    setMsgs((x) => x.map((m) => (m.id === id ? { ...m, ...p } : m)));
  const patchAgentSteps = (id: string, payload: unknown) =>
    setMsgs((x) => x.map((m) => (m.id === id
      ? { ...m, agentSteps: mergeAgentSteps(m.agentSteps, payload) }
      : m)));

  // ── 问答一轮（SSE）：意图由服务端判，结果就地长出来 ──────────
  // 服务端出错、连接断了：不弹错、不让人点，等一下自己接着做（做完的步骤服务端存着，不重查）；
  // 连着断 AUTO_RETRIES 次还不行，才给「接着做」和出错提示。自己按的停止、没权限这类不会自动续。
  const askQa = useCallback(async (question: string, forcedIntent?: string, attachmentIds?: string[], levelOverride?: Level) => {
    let q = question;
    let files = attachmentIds;
    let sid = qaSessionId;
    const id = newId();
    const started = Date.now();
    push({ id, role: 'assistant', text: '', streaming: true });
    for (let attempt = 0; ; attempt++) {
      const ac = new AbortController();
      abortRef.current = ac;
      let failed: 'soft' | 'hard' | null = null;
      let failMsg = '';
      let progressed = false;
      try {
        let answer = '';
        for await (const ev of sse('/api/chat/completions', {
          sessionId: sid, question: q, forcedIntent: forcedIntent ?? null,
          attachmentIds: files && files.length > 0 ? files : null,
          filters: { query: q, kbIds: scope.kbId ? [scope.kbId] : null, docCategory: scope.docCategory },
          // 能自己选档位的人把选的那一档明说出来（「自动」也说）：不说的话服务器按后台的默认档位（深度）来
          level: levelOverride ?? (canPickLevel ? level : null),
          // 右边开着可操作的网页：助手自动读这一页
          browserTab: panel?.kind === 'web' ? webTabs[Math.min(webActive, webTabs.length - 1)]?.live ?? null : null,
          projectId, skill: skill?.code ?? null, pptTemplate: ppt?.id ?? null,
          off: off.length > 0 ? off : null,
          // 画图栏开着：助手读这张图的当前版本（含人手动改的），改图在它上面改
          drawing: pidEditRef.current?.draft ?? null,
          // 开在桌面端里、这台电脑能操作：助手多一个「在这台电脑上操作」的本事
          pc: pcReadyRef.current || undefined,
        }, ac.signal)) {
          const p = ev.payload as Record<string, unknown>;
          // 交给电脑助手的那一段（问允不允许、收小窗口、一步一步做、做完还原）
          if (ev.kind.startsWith('pc_')) { progressed = true; await pcHandle(ev.kind, p, ac.signal); continue; }
          if (ev.kind === 'step' || ev.kind === 'delta' || ev.kind === 'artifact' || ev.kind === 'artifact_draft') progressed = true;
          switch (ev.kind) {
            case 'meta':
              if (p.sessionId && !sid) { sid = p.sessionId as string; setQaSessionId(sid); }
              patch(id, { intent: p.intent as string });
              break;
            case 'agent':
            case 'progress':
              patchAgentSteps(id, ev.payload);
              break;
            case 'delta':
              answer += p.text as string;
              patch(id, { text: answer });
              break;
            case 'replace':
              // 模型说了一句「我先查一下」又去查了：那句不算答案，清掉
              answer = (p.text as string) ?? '';
              patch(id, { text: answer });
              break;
            case 'step':
              setMsgs((x) => x.map((m) => {
                if (m.id !== id) return m;
                const step = ev.payload as AssistantStep;
                const list = m.steps ?? [];
                const at = list.findIndex((s2) => s2.id === step.id);
                return { ...m, steps: at < 0 ? [...list, step] : list.map((s2, i) => (i === at ? { ...s2, ...step } : s2)) };
              }));
              break;
            case 'evidence':
              patch(id, { evidence: ev.payload as Msg['evidence'] });
              if (((ev.payload as Msg['evidence'])?.used.length ?? 0) > 0) setRefs({ msgId: id, focus: null });
              break;
            case 'verify':
              patch(id, { verify: ev.payload as VerifyReport });
              break;
            case 'notice':
              patch(id, { notice: p.message as string });
              break;
            case 'level':
              patch(id, { level: p.level as string });
              break;
            case 'usage':
              if (typeof p.output === 'number') patch(id, { tokens: p.output });
              break;
            case 'truncated':
              patch(id, { truncated: true, level: p.level as string });
              break;
            case 'unfinished':
              patch(id, { unfinished: (p.left as string[] | undefined) ?? [] });
              break;
            case 'wrap':
              patch(id, { wrap: ev.payload as WrapData });
              break;
            case 'browser':
              // 助手在内置浏览器里开了网页：右边面板跟着打开这个标签
              openPreview({ kind: 'web', url: p.url as string, title: p.title as string, live: p.tab as string });
              break;
            case 'ppt_live':
              setPptLive((cur) => pptLiveApply(cur, p));
              // 开始做 PPT：右边打开实时预览。人正在看文件、文档这些别的东西时不抢，窗口太窄放不下也不开（上面有「看 PPT 预览」）
              if (p.state === 'start' && window.innerWidth >= 1100 && !pidEditRef.current
                && (!panelRef.current || panelRef.current.kind === 'web' || panelRef.current.kind === 'ppt')) {
                setRefs(null); setPanel({ kind: 'ppt' });
              }
              break;
            case 'agents': {
              const card = ev.payload as AgentsCardData;
              setMsgs((x) => x.map((m) => {
                if (m.id !== id) return m;
                const list = m.agents ?? [];
                return { ...m, agents: list.some((c) => c.id === card.id) ? list.map((c) => (c.id === card.id ? card : c)) : [...list, card] };
              }));
              break;
            }
            case 'plan':
              patch(id, { plan: ev.payload as PlanState });
              break;
            case 'ask':
              patch(id, { ask: ev.payload as AskSpec });
              break;
            case 'artifact_draft':
              // 卡片还在写：按调用编号放进去，后来的草稿换掉前面的（表格一行一行长出来）
              setMsgs((x) => x.map((m) => (m.id === id ? { ...m, artifacts: upsertDraft(m.artifacts ?? [], ev.payload as ToolArtifact) } : m)));
              autoPid(p);
              break;
            case 'artifact_settle':
              // 这张卡写完了：正式卡片已经换上的留着，没换上的（类型不对、太长被拒、这一轮重来）草稿收掉
              setMsgs((x) => x.map((m) => (m.id === id ? { ...m, artifacts: (m.artifacts ?? []).filter((a) => !(isDraft(a) && draftOf(a) === p.draft)) } : m)));
              break;
            case 'artifact':
              // 正式卡片：有同一个调用的草稿就原地换掉，不跳位置；改过重画的那种，把它换掉的上一张收掉，回答里只留一张
              setMsgs((x) => x.map((m) => (m.id === id ? { ...m, artifacts: upsertDraft(typeof p.replaces === 'string' ? (m.artifacts ?? []).filter((a) => draftOf(a) !== p.replaces) : m.artifacts ?? [], ev.payload as ToolArtifact) } : m)));
              // 实时预览里的那份 PPT 做好了：换成导出文件的每页图
              if (p.kind === 'file' && typeof p.title === 'string')
                setPptLive((cur) => pptLiveDone(cur, p.title as string, Array.isArray(p.pages) ? (p.pages as string[]) : []));
              // 助手读了网页：右侧跟着打开（阅读模式）
              if (p.kind === 'webpage' && typeof p.url === 'string') autoWeb(p.url, p.title as string | undefined);
              // 助手做好了三维模型：右侧直接打开三维预览（窗口太窄放不下就不自动开，卡片上有按钮）
              if (p.kind === 'file' && typeof p.url === 'string' && typeof p.title === 'string' && isModelFile(p.title)
                && p.url.startsWith('/api/chat/made-files/') && window.innerWidth >= 1100)
                openPreview({ kind: 'model', src: p.url, fileName: p.title });
              autoPid(p);
              break;
            case 'websearch':
              // 助手联网搜索了：右侧打开排第一的结果
              if (typeof p.url === 'string') autoWeb(p.url, p.title as string | undefined);
              break;
            case 'done': {
              patch(id, { seconds: (Date.now() - started) / 1000, ...(typeof p.messageId === 'string' ? { messageId: p.messageId } : {}) });
              // 回答里写了网页：写完直接在右侧打开预览
              const pages = htmlBlocks(answer);
              if (pages.length > 0) setPanel({ kind: 'html', code: pages[pages.length - 1] });
              break;
            }
            case 'text':
              patch(id, { text: (p.message as string) ?? '' });
              break;
            case 'sources':
              patch(id, { sources: ev.payload as unknown as Source[] });
              break;
            case 'no_result':
              patch(id, { noResult: { message: p.message as string, docs: (p.possiblyRelatedDocs as string[]) ?? [] } });
              break;
            case 'table':
              // 台账结果可以和多Agent摘要共存；表格到达时保留已流式输出的正文。
              patch(id, { table: ledgerFromEvent(ev.payload) });
              break;
            case 'translation':
              patch(id, { text: '', translation: ev.payload as unknown as Msg['translation'] });
              break;
            case 'cases':
              patch(id, {
                text: '',
                cases: {
                  rows: p.rows as CaseRow[], detail: (p.detail as CaseDetailData | null) ?? null,
                  keyword: (p.keyword as string) ?? '', note: (p.note as string) ?? '',
                },
              });
              break;
            case 'tickets':
              patch(id, {
                text: '',
                tickets: {
                  rows: p.rows as TicketRow[], status: (p.status as string | null) ?? null,
                  note: (p.note as string) ?? '',
                },
              });
              break;
            case 'generate':
              patch(id, { text: (p.message as string) ?? '', templates: (p.templates as QaTemplateRec[] | null) ?? null });
              break;
            case 'error':
              // 服务端临时出错可以自己续；业务规则、权限这类错误照实说
              if (p.code === 'INTERNAL_ERROR') { failed = 'soft'; failMsg = p.message as string; }
              else { failed = 'hard'; patch(id, { error: p.message as string, interrupted: true }); }
              break;
          }
        }
      } catch (err) {
        if (ac.signal.aborted) {
          // 自己按了停止：不算出错，留着做完的部分，给「接着做」
          patch(id, { streaming: false, interrupted: true });
          return;
        }
        if (err instanceof ApiError && err.status > 0 && err.status < 500) { failed = 'hard'; patch(id, { interrupted: true, error: err.message }); }
        else { failed = 'soft'; failMsg = err instanceof ApiError ? err.message : '连接中断，本轮未完成'; }
      } finally {
        if (abortRef.current === ac) abortRef.current = null;
        pcRestore();        // 还在操作电脑、或者「允许吗」还挂着：窗口还原、提示收掉
        // 这一段结束（答完、断了、停了）：还挂着的卡片草稿收掉，没做完的 PPT 不再显示「正在画」
        setPptLive(pptLiveStop);
        setMsgs((x) => x.map((m) => (m.id === id && m.artifacts?.some(isDraft) ? { ...m, artifacts: m.artifacts.filter((a) => !isDraft(a)) } : m)));
      }
      if (failed !== 'soft') { patch(id, { streaming: false }); return; }
      if (attempt >= AUTO_RETRIES) { patch(id, { streaming: false, interrupted: true, error: failMsg }); return; }
      // 断了：等一会儿自己接着做（等的时候按停止也能停）
      const wait = new AbortController();
      abortRef.current = wait;
      const go = await new Promise<boolean>((res) => {
        const t = setTimeout(() => res(true), 1500 * (attempt + 1));
        wait.signal.addEventListener('abort', () => { clearTimeout(t); res(false); });
      });
      if (abortRef.current === wait) abortRef.current = null;
      if (!go) { patch(id, { streaming: false, interrupted: !!progressed }); return; }
      if (progressed) {
        // 做出过东西（服务端存了进度）：就在这一段里接着做——查过的步骤留着，断在半路的那步收掉（接着做时会重做），
        // 写了一半的字先留着，新的一段字出来时整段换掉（接着做会写出完整回答）
        setMsgs((x) => x.map((m) => (m.id === id ? { ...m, steps: m.steps?.filter((s2) => s2.status !== 'running') } : m)));
        q = AUTO_RESUME;
        files = undefined;
      } else {
        // 什么都还没做出来：原样再问一遍
        patch(id, { text: '', error: undefined, interrupted: false });
      }
    }
  }, [qaSessionId, scope, level, canPickLevel, panel, webTabs, webActive, openPreview, projectId, skill, ppt, off]);

  // ── 方案生成的一轮：会话已开时，这条对话就由它接着走 ──────────
  const runGenTurn = useCallback(async (sessionId: string, body: Record<string, unknown>) => {
    try {
      const r = await post<GenChatTurnResult>(`/api/generate/sessions/${sessionId}/conversation`, body);
      for (const m of r.newMessages) {
        if (m.role === 'user') continue;            // 用户那条我们已经先上屏了
        let payload: GenChatPayload = {};
        try { payload = m.payload ? (JSON.parse(m.payload) as GenChatPayload) : {}; } catch { /* 老数据容错 */ }
        push({ id: `g${m.id}`, role: 'assistant', text: m.content, gen: payload, genSessionId: sessionId });
      }
      setRevision((n) => n + 1);   // 文档变了，右边预览跟着重取
    } catch (err) {
      push({ id: newId(), role: 'assistant', text: '', error: err instanceof ApiError ? err.message : '这一轮没能完成' });
    }
  }, []);

  const send = useCallback(async (text: string, levelOverride?: Level) => {
    if (!text.trim() || busy) return;
    setBusy(true);
    const withFiles = canAttach && !genSessionId && att.files.some((f) => f.state !== 'error');
    const picked = !genSessionId && skill ? skill.name : undefined;
    if (picked) setSkill(null);      // 技能只管这一问（askQa 这一轮还拿着它）
    push({ id: newId(), role: 'user', text, skill: picked,
      files: withFiles ? att.files.filter((f) => f.state !== 'error').map((f) => f.name) : undefined });
    try {
      if (genSessionId) await runGenTurn(genSessionId, { message: text });
      else {
        // 文件还在解析就等它出结果再问——不然这一问拿不到文件内容
        const { ids } = withFiles ? await att.take() : { ids: [] as string[] };
        await askQa(text, mode === 'auto' ? undefined : mode, ids, levelOverride);
      }
      setMode('auto');
      void qc.invalidateQueries({ queryKey: ['qa-sessions'] });
      void qc.invalidateQueries({ queryKey: ['chat-files'] });
      if (projectId) { void qc.invalidateQueries({ queryKey: ['chat-projects'] }); void qc.invalidateQueries({ queryKey: ['chat-project', projectId] }); }
    } finally { setBusy(false); }
  }, [busy, genSessionId, askQa, runGenTurn, qc, mode, canAttach, att, skill, projectId]);

  // 选中模板：就地建会话并开场，此后这条对话交给它
  const pickTemplate = useCallback(async (t: QaTemplateRec) => {
    if (busy) return;
    setBusy(true);
    try {
      const lastAsk = [...msgs].reverse().find((m) => m.role === 'user')?.text ?? '';
      const s = await post<SessionView>('/api/generate/sessions',
        { templateId: t.id, projectHint: lastAsk, qaSessionId });
      setGenSessionId(s.id);
      setGenTitle(t.name);
      await runGenTurn(s.id, { start: true, message: lastAsk });
    } catch (err) {
      push({ id: newId(), role: 'assistant', text: '', error: err instanceof ApiError ? err.message : '没能开始这份文档' });
    } finally { setBusy(false); }
  }, [busy, msgs, runGenTurn, qaSessionId]);

  const genTurn = useCallback(async (body: Record<string, unknown>) => {
    if (!genSessionId || busy) return;
    setBusy(true);
    try { await runGenTurn(genSessionId, body); } finally { setBusy(false); }
  }, [genSessionId, busy, runGenTurn]);

  const correctIntent = useCallback((q: string) => { void askQa(q, 'knowledge'); }, [askQa]);

  // 打开一条历史对话：问答的轮次与这条对话里起过的生成会话的轮次一起取回来，
  // 按时间并成一串——不并的话，选完模板之后填了什么全看不见。
  const openSession = useCallback(async (id: string, inProject?: string | null) => {
    if (busy) return;
    setBusy(true);
    setOpening(id);
    const t0 = performance.now();
    try {
      const tl = await get<QaTimeline>(`/api/qa-sessions/${id}/timeline`);
      const t1 = performance.now();
      const rows: (Msg | 'resume')[] = tl.turns.map((t): Msg | 'resume' => {
        if (t.role === 'user') return t.text === AUTO_RESUME ? 'resume' : { id: t.id, role: 'user', text: t.text };
        if (t.kind === 'gen') {
          let gen: GenChatPayload = {};
          try { gen = t.payload ? (JSON.parse(t.payload) as GenChatPayload) : {}; } catch { /* 老数据容错 */ }
          return { id: t.id, role: 'assistant', text: t.text, gen, genSessionId: t.genSessionId ?? undefined };
        }
        let sources: Source[] | undefined;
        try { sources = t.sources ? (JSON.parse(t.sources) as Source[]) : undefined; } catch { /* 老数据容错 */ }
        return { id: t.id, role: 'assistant', text: t.text, intent: t.intent ?? undefined, sources, ...restore(t.payload),
          messageId: t.messageId ?? undefined, helpful: t.helpful ?? null, feedbackReason: t.feedbackReason ?? null, at: t.at };
      });
      // 断了自动接着做的那一轮（前面那句「接着做」不显示）并回前一段回答，和当时看到的一样是一段
      const rebuilt: Msg[] = [];
      for (let i = 0; i < rows.length; i++) {
        const r = rows[i];
        if (r !== 'resume') { rebuilt.push(r); continue; }
        const prev = rebuilt[rebuilt.length - 1];
        const next = rows[i + 1];
        if (prev?.role === 'assistant' && next && next !== 'resume' && next.role === 'assistant') { rebuilt[rebuilt.length - 1] = joinResumed(prev, next); i++; }
      }
      // 先画最后几条（一打开看到的就是这几条），前面的等这几条显示出来再补上：一口气全画要干等
      const first = rebuilt.length > 6 ? rebuilt.slice(-4) : rebuilt;
      setMsgs(first);
      afterPaint(() => {
        console.info(`[打开对话] ${rebuilt.length} 条：取数据 ${Math.round(t1 - t0)} ms，显示出来 ${Math.round(performance.now() - t0)} ms`);
        watchView();
        if (first !== rebuilt) {
          const t2 = performance.now();
          setMsgs((cur) => (cur === first ? rebuilt : cur));
          afterPaint(() => console.info(`[打开对话] 前面 ${rebuilt.length - first.length} 条补上：${Math.round(performance.now() - t2)} ms`));
        }
      });
      setQaSessionId(id);
      setLevel(null); setSkill(null); setPpt(null);
      setProjectId(inProject !== undefined ? inProject : sessions.data?.find((x) => x.id === id)?.projectId ?? null);
      // 还没生成完的那一份接着填；已经生成完的就只是历史，不把人拉回填写态
      setGenSessionId(tl.resume?.sessionId ?? null);
      setGenTitle(tl.resume?.templateName ?? null);
      setRevision((n) => n + 1);
      setFocusSource(null);
      setRefs(null);
      setPanel(null); setWebTabs([]); setPidEdit(null); setPptLive(null);
    } catch (err) {
      push({ id: newId(), role: 'assistant', text: '', error: err instanceof ApiError ? err.message : '这条对话打不开' });
    } finally { setBusy(false); setOpening(null); }
  }, [busy, sessions.data]);

  /** 开新对话；带项目 id 就是在这个项目里开（先显示项目首页）。 */
  const newChat = useCallback((inProject: string | null = null) => {
    if (busy) return;
    setMsgs([]); setQaSessionId(null); setGenSessionId(null); setGenTitle(null); setFocusSource(null); setMode('auto'); setRefs(null); setLevel(null);
    setSkill(null); setPpt(null); setProjectId(inProject);
    setPanel(null); setWebTabs([]); setPidEdit(null); setPptLive(null);
    att.clear();
  }, [busy, att]);

  // 这条对话里传过的文件（随对话保存），显示在底部输入框上方
  const sessionFiles = useQuery({
    queryKey: ['chat-files', qaSessionId], enabled: canAttach && !!qaSessionId,
    queryFn: () => get<ChatAttachment[]>(`/api/chat/attachments?sessionId=${qaSessionId}`),
  });

  // 侧栏的「新建对话」：外框经路由 state 递一个时间戳过来，这里收到就清空回首页
  const fresh = (location.state as { fresh?: number } | null)?.fresh;
  useEffect(() => { if (fresh) newChat(); }, [fresh]); // eslint-disable-line react-hooks/exhaustive-deps
  // 后台「回答质量」里点「重问」：带着原来的问题过来，开一条新对话直接问
  // 顶栏「文献任务做完了」点过来：打开那条对话
  const openReq = (location.state as { open?: string } | null)?.open;
  useEffect(() => {
    if (!openReq) return;
    const t = setTimeout(() => { window.history.replaceState({}, ''); void openSession(openReq); }, 0);
    return () => clearTimeout(t);
  }, [openReq]); // eslint-disable-line react-hooks/exhaustive-deps
  // 侧栏顶上的放大镜：展开找对话的输入框；「创建新项目」：打开新建项目的框
  const searchReq = (location.state as { search?: number } | null)?.search;
  useEffect(() => { if (searchReq) setSideOpen('search'); }, [searchReq]);
  // 别的页面左栏里点了某个项目：到这里打开项目首页
  const projectReq = (location.state as { project?: string } | null)?.project;
  useEffect(() => {
    if (!projectReq) return;
    const t = setTimeout(() => { window.history.replaceState({}, ''); newChat(projectReq); }, 0);
    return () => clearTimeout(t);
  }, [projectReq]); // eslint-disable-line react-hooks/exhaustive-deps
  const newProjectReq = (location.state as { newProject?: number } | null)?.newProject;
  useEffect(() => { if (newProjectReq) setProjectDlg('new'); }, [newProjectReq]);
  // 技能库里点「使用」：开一条新对话，输入框上先挂好这个技能
  // （技能清单过一会儿会重新拉，用 n 记住这一下点过了，免得再清一次对话）
  const useSkillReq = (location.state as { useSkill?: string; skillName?: string; useAgent?: string; n?: number } | null);
  const skillDone = useRef(0);
  useEffect(() => {
    if (!useSkillReq?.useSkill || !useSkillReq.n || skillDone.current === useSkillReq.n || !skills.data) return;
    skillDone.current = useSkillReq.n;
    const code = useSkillReq.useSkill;
    const name = useSkillReq.skillName;
    const ag = AGENTS.find((x) => x.code === useSkillReq.useAgent && x.skill === code) ?? null;
    const list = skills.data;
    setTimeout(() => {
      window.history.replaceState({}, '');
      newChat();
      // 智能体库来的：背后的技能可能不在「＋ → 技能」菜单里（比如物性查询），照样挂上
      const row = list.find((s) => s.code === code) ?? (name ? { code, name, category: '', description: '' } : undefined);
      if (row) { setSkill(row); setAgent(ag); }
    }, 0);
  }, [useSkillReq?.n, skills.data]); // eslint-disable-line react-hooks/exhaustive-deps
  const reask = (location.state as { ask?: string } | null)?.ask;
  useEffect(() => {
    if (!reask) return;
    // 等这一轮渲染完再开新对话：清空和发送都在同一个回调里
    const t = setTimeout(() => { window.history.replaceState({}, ''); newChat(); void send(reask); }, 0);
    return () => clearTimeout(t);
  }, [reask]); // eslint-disable-line react-hooks/exhaustive-deps

  const byId = useMemo(() => new Map(msgs.map((m) => [m.id, m])), [msgs]);

  const runtime = useExternalStoreRuntime<Msg>({
    isRunning: busy,
    messages: msgs,
    convertMessage: (m) => ({
      role: m.role,
      // 正文交给我们自己的排版件渲染，这里只是让 assistant-ui 知道这条消息存在
      content: [{ type: 'text' as const, text: m.text || ' ' }],
      id: m.id,
    }),
    onNew: async (m) => {
      const t = m.content.find((c): c is { type: 'text'; text: string } => c.type === 'text')?.text ?? '';
      await send(t);
    },
    onCancel: async () => { abortRef.current?.abort(); },
  });

  const ctx = useMemo(() => ({
    byId, busy, focusSource, setFocusSource, pickTemplate, genTurn, correctIntent, genSessionId, refs, showRefs,
    sendText: (t: string) => void send(t), openPreview,
    deepOk, deepAgain: (q: string) => void send(q, 'deep'),
  }), [byId, busy, focusSource, pickTemplate, genTurn, correctIntent, genSessionId, refs, showRefs, send, openPreview, deepOk]);
  // 文献任务的卡片要的：这条对话、做完后重新载入（结果是后台加的一条回答）、发一句话
  const litCtx = useMemo(() => ({
    sessionId: qaSessionId,
    reload: () => { if (qaSessionId) void openSession(qaSessionId); },
    send: (t: string) => void send(t),
  }), [qaSessionId, openSession, send]);
  // 这条对话里开过的文献任务（右侧「这次用到的」最上面列）
  const litTasks = useQuery({
    queryKey: ['lit-tasks', 'session', qaSessionId], enabled: !!qaSessionId, refetchInterval: 15_000,
    queryFn: () => get<LitTaskRow[]>(`/api/lit-tasks?sessionId=${qaSessionId}`),
  });
  const thinkPicker = canPickLevel
    ? <ThinkPicker value={level} onChange={setLevel} def={defaultLevel} options={levelOptions} modelLevels={levels.data?.modelLevels ?? false} /> : null;

  // 放进项目 / 移出项目：对话已经有了就马上改；还没开始就记着，第一问建对话时带上
  const moveProject = useCallback(async (pid: string | null) => {
    if (qaSessionId) {
      try { await put(`/api/qa-sessions/${qaSessionId}/project`, { projectId: pid }); }
      catch (err) { push({ id: newId(), role: 'assistant', text: '', error: err instanceof ApiError ? err.message : '没能放进项目' }); return; }
      void qc.invalidateQueries({ queryKey: ['qa-sessions'] });
      void qc.invalidateQueries({ queryKey: ['chat-projects'] });
      void qc.invalidateQueries({ queryKey: ['chat-project'] });
    }
    setProjectId(pid);
  }, [qaSessionId, qc]);
  const project = projects.data?.find((p) => p.id === projectId) ?? null;
  const narrowed = scopeLabel(scope, scopeOptions);
  const plus: PlusProps = {
    // 选了做 PPT 的技能：顺手弹出模板，挑一套或者让助手挑
    skills: skills.data?.length ? { list: skills.data, value: skill, onChange: (s) => { setSkill(s); if (PPT_TEMPLATE_PICK && s?.ppt && pptList.data?.length) setPptPick(true); } } : undefined,
    plugins: plugins.data?.length ? { list: plugins.data, off, onToggle: toggleOff } : undefined,
    onManage: profile?.roleCode === 'admin' ? () => nav('/admin/skills') : undefined,
    memory: mem.data?.globalOn ? { on: mem.data.enabled, onToggle: () => void toggleMemory() } : undefined,
    scope: canScope ? { value: scope, options: scopeOptions, onChange: setScope } : undefined,
    project: { list: projects.data ?? [], value: projectId, onChange: (pid) => void moveProject(pid), onNew: () => setProjectDlg('here') },
    ppt: PPT_TEMPLATE_PICK && pptList.data?.length ? { value: ppt?.name ?? null, onOpen: () => setPptPick(true) } : undefined,
  };
  const chips = (
    <>
      {pidEdit && (
        <span className="chipx dark"><i>画图中</i><span className="chipx-n">{pidEdit.title}</span>
          <button type="button" aria-label="关掉画图栏" onClick={() => setPidEdit(null)}><Icon name="x" size={12} stroke={2.2} /></button>
        </span>
      )}
      {project && msgs.length === 0 && <span className="chipx"><i>项目</i><span className="chipx-n">{project.name}</span></span>}
      {skill && (
        <span className="chipx dark"><i>{agent ? '智能体' : '技能'}</i><span className="chipx-n">{skill.name}</span>
          <button type="button" aria-label={`不用${agent ? "智能体" : "技能"}「${skill.name}」`} onClick={() => setSkill(null)}><Icon name="x" size={12} stroke={2.2} /></button>
        </span>
      )}
      {ppt && (
        <span className="chipx"><i>PPT 模板</i><span className="chipx-n">{ppt.name}</span>
          <button type="button" aria-label={`不用模板「${ppt.name}」`} onClick={() => setPpt(null)}><Icon name="x" size={12} stroke={2.2} /></button>
        </span>
      )}
      {narrowed && (
        <span className="chipx"><i>资料</i><span className="chipx-n">{narrowed}</span>
          <button type="button" aria-label="资料范围改回全部" onClick={() => setScope(ALL_SCOPE)}><Icon name="x" size={12} stroke={2.2} /></button>
        </span>
      )}
    </>
  );
  const attachProps = canAttach ? { files: att.files, onAdd: att.add, onRemove: att.remove } : undefined;
  const crumbTitle = sessions.data?.find((x) => x.id === qaSessionId)?.title ?? msgs.find((m) => m.role === 'user')?.text.slice(0, 30) ?? '';
  const refMsg = refs ? byId.get(refs.msgId) : undefined;
  // 右边已经被预览、参考资料占着时，「这次用到的」先让开
  const sideBusy = !!panel || !!pidEdit || !!(genSessionId && showPreview) || !!(refs && refMsg?.evidence);
  // 画图栏开着的那张卡：数据、版本号从对话里拿（改了存回同一张卡）
  const pidArt = useMemo(() => {
    if (!pidEdit) return null;
    // 画好的那张优先；还在画的草稿也拿来，右边跟着长出来
    let live = null;
    for (const m of msgs) for (const a of m.artifacts ?? []) if (a.kind === 'block' && a.draft === pidEdit.draft) { if (!a.partial) return a; live = a; }
    return live;
  }, [msgs, pidEdit]);
  // 画图栏跟着的那张没了（助手想重画、系统没让它再画，草稿收掉了）：回到最后画好的那一张
  useEffect(() => {
    if (!busy || !pidEdit || pidArt) return;
    let last: { draft: string; title: string } | null = null;
    for (const m of msgs) for (const a of m.artifacts ?? []) if (a.kind === 'block' && a.block === 'pid' && !a.partial && typeof a.draft === 'string') last = { draft: a.draft, title: a.title };
    if (last && !pidClosed.current.has(last.draft)) setPidEdit(last); else setPidEdit(null);
  }, [busy, msgs, pidEdit, pidArt]);
  const pidCtx = useMemo(() => ({
    open: (draft: string, title: string) => { pidClosed.current.delete(draft); setPanel(null); setRefs(null); setPidEdit({ draft, title }); },
    active: pidEdit?.draft ?? null,
  }), [pidEdit]);
  const updatePid = useCallback((draft: string, data: unknown, rev: number) => {
    setMsgs((x) => x.map((m) => (m.artifacts?.some((a) => a.kind === 'block' && a.draft === draft)
      ? { ...m, artifacts: m.artifacts.map((a) => (a.kind === 'block' && a.draft === draft ? { ...a, data, rev } : a)) } : m)));
  }, []);
  const usedSources = useMemo(() => msgs.filter((m) => m.role === 'assistant' && (m.evidence?.used.length ?? 0) > 0)
    .map((m) => ({ msgId: m.id, cards: m.evidence!.used })), [msgs]);
  // 「这次用到的」最上面的条件：你话里说的（同名的后说的为准）、计算书里的参数（同名的后算的为准）、确认卡上你定的
  const usedConds = useMemo(() => {
    const said = new Map<string, UsedCond>();
    const params = new Map<string, UsedCond>();
    const answers: UsedCond[] = [];
    const str = (v: unknown) => (typeof v === 'string' ? v.trim() : typeof v === 'number' ? String(v) : '');
    for (const m of msgs) {
      if (m.role !== 'assistant') continue;
      for (const a of m.artifacts ?? []) {
        if (a.kind === 'conds') { for (const c of a.items) if (c.label && c.value) said.set(c.label, { label: c.label, value: c.value, kind: 'said' }); continue; }
        if (a.kind !== 'block' || a.block !== 'formula' || !a.data || typeof a.data !== 'object') continue;
        const vars = (a.data as { vars?: unknown }).vars;
        if (!Array.isArray(vars)) continue;
        for (const v of vars as Record<string, unknown>[]) {
          const name = str(v.name), sym = str(v.symbol), value = str(v.value);
          if (!value || (!name && !sym)) continue;
          // 符号写成 LaTeX 的（\sigma、下标）不往名字里拼，只留中文名
          const plainSym = sym && !/[\\^_{}]/.test(sym) ? sym : '';
          const label = name ? (plainSym ? `${name} ${plainSym}` : name) : sym;
          params.set(label, { label, value, kind: 'param' });
        }
      }
      if (m.ask?.answered) answers.push({ label: m.ask.question.length > 18 ? m.ask.question.slice(0, 18) + '…' : m.ask.question, value: m.ask.answered, kind: 'answer', note: m.ask.question });
    }
    return [...said.values(), ...answers, ...params.values()];
  }, [msgs]);
  // 这条对话里写过的所有网页（每次改都是新的一版）
  const htmlVersions = useMemo(() => msgs.filter((m) => m.role === 'assistant' && !m.streaming).flatMap((m) => htmlBlocks(m.text)), [msgs]);

  return (
    <AssistantRuntimeProvider runtime={runtime}>
      <MsgCtx.Provider value={ctx}>
        <LitSessionCtx.Provider value={litCtx}>
        <PreviewCtx.Provider value={openPreview}>
        <PidEditCtx.Provider value={pidCtx}>
        <div className={'chat-shell' + (pidEdit && pidArt ? ' drawing' : '')}>
        {pc.run && createPortal(
          <PcTakeover run={pc.run} answer={pc.answer} setAnswer={pc.setAnswer} onReply={(ok) => void pc.reply(ok)} onStop={pc.stop} />, document.body)}
        {/* 最近的对话放进外框侧栏（导航下面），状态仍在这一页 */}
        {sideSlot && createPortal(
          <>
            {/* 侧栏顶上的放大镜点开：按名字找任务 */}
            {sideOpen === 'search' && (
              <input className="side-search" autoFocus value={sideQuery} onChange={(e) => setSideQuery(e.target.value)} placeholder="按名字找任务"
                onKeyDown={(e) => { if (e.key === 'Escape') { setSideQuery(''); setSideOpen(null); } }} />
            )}
            <TaskList active={opening ?? qaSessionId} activeProject={projectId} disabled={busy} query={sideOpen === 'search' ? sideQuery : ''}
              onOpen={(id) => void openSession(id)} onOpenProject={(id) => newChat(id)}
              onHidden={(ids) => { if (qaSessionId && ids.includes(qaSessionId)) newChat(); }} />
          </>, sideSlot)}

        <div className="chat-page" aria-busy={opening ? true : undefined}>
          {opening && <div className="chat-opening" role="progressbar" aria-label="正在打开这条对话" />}
          {msgs.length > 0 && !usedOpen && !sideBusy && (
            <button type="button" className="used-open" title="展开右边「这次用到的」" aria-label="展开右边" onClick={() => toggleUsed(true)}>
              <Icon name="panelR" size={16} />
            </button>
          )}
          {pptLiveRunning(pptLive) && panel?.kind !== 'ppt' && !pidEdit && (
            <button type="button" className="gbtn ppt-open" title="在右边看正在做的 PPT，画好一页多一页" onClick={() => { setRefs(null); setPanel({ kind: 'ppt' }); }}>
              <Icon name="present" size={13} />看 PPT 预览
            </button>
          )}
          {project && msgs.length > 0 && (
            <div className="chat-crumb">
              <Icon name="box" size={13} />
              <button type="button" onClick={() => newChat(project.id)} disabled={busy} title="回项目首页">{project.name}</button>
              <Icon name="right" size={12} style={{ color: 'var(--ink-4)' }} />
              <b>{crumbTitle}</b>
            </div>
          )}
          {genSessionId && (
            <div className="chat-mode">
              <span className="chat-mode-t">{genTitle}</span>
              <span className="pill pill-brand" title="这条对话里说的都算这份文档的内容；问知识、要建议也照常">正在填写</span>
              <div style={{ flexGrow: 1 }} />
              <button className="gbtn" onClick={() => setShowPreview(!showPreview)}>{showPreview ? '收起预览' : '看预览'}</button>
              <button className="gbtn" onClick={() => nav(`/generate?session=${genSessionId}`)}>逐项核对</button>
              <button className="gbtn" onClick={() => { setGenSessionId(null); setGenTitle(null); }}>结束这份文档</button>
            </div>
          )}

          <ThreadPrimitive.Root className="chat-root">
            <ThreadPrimitive.Viewport className="chat-view sc" autoScroll={msgs.length > 0}>
              <ThreadPrimitive.Empty>
                {projectId ? (
                  <ProjectHome id={projectId} busy={busy} onOpenSession={(sid) => void openSession(sid, projectId)}
                    onEdit={(p) => setProjectDlg(p)} onGone={() => { newChat(); void qc.invalidateQueries({ queryKey: ['chat-projects'] }); }}
                    onPreview={(f) => openPreview({ kind: 'file', src: `/api/chat/attachments/${f.id}/file`, fileName: f.fileName })}
                    composer={(
                      <Composer big busy={busy} attach={attachProps} plus={plus} chips={chips}
                        placeholder={`在「${project?.name ?? '这个项目'}」里问点什么`}>{thinkPicker}</Composer>
                    )} />
                ) : agent ? (
                  <AgentWelcome agent={agent} onAsk={putInComposer}
                    composer={(
                      <Composer big attach={attachProps} plus={plus} chips={chips} placeholder={agent.placeholder}>{thinkPicker}</Composer>
                    )} />
                ) : (
                  <Welcome has={has} name={profile?.displayName ?? ''}
                    composer={(
                      <Composer big attach={attachProps} plus={plus} chips={chips}
                        placeholder={attachProps ? '请输入新消息，也可以把文件拖进来' : '请输入新消息'}>{thinkPicker}</Composer>
                    )}
                    skills={skills.data ?? []} onSkill={(s) => plus.skills?.onChange(s)}
                    onPick={(q) => void send(q)} onOpenDoc={(id) => nav(`/generate?session=${id}`)} />
                )}
              </ThreadPrimitive.Empty>
              <ThreadPrimitive.Messages components={{ UserMessage, AssistantMessage }} />
            </ThreadPrimitive.Viewport>

            {msgs.length > 0 && (
              <div className="chat-composer">
                {!genSessionId && (sessionFiles.data?.length ?? 0) > 0 && (
                  <div className="sess-files" aria-label="本对话的文件">
                    <span className="hint">本对话的文件</span>
                    {sessionFiles.data!.map((f) => (
                      <button key={f.id} type="button" className="sess-file" title={f.status === 'Failed' ? f.error ?? '解析失败' : `${f.fileName} · ${formatSize(f.size)} · 点开预览`}
                        onClick={() => openPreview({ kind: 'file', src: `/api/chat/attachments/${f.id}/file`, fileName: f.fileName })}>
                        <FileGlyph name={f.fileName} size={13} />{f.fileName}{f.status === 'Failed' && <b>（没读出来）</b>}
                      </button>
                    ))}
                  </div>
                )}
                {pc.allow && <PcAllowBar allow={pc.allow} onAnswer={(ok) => void pc.answerAllow(ok)} />}
                <Composer busy={busy} placeholder={genSessionId ? '接着说这份文档的内容，或问我别的' : '接着问，或说下一件要做的事'}
                  attach={!genSessionId ? attachProps : undefined} plus={genSessionId ? undefined : plus} chips={genSessionId ? undefined : chips}>
                  {!genSessionId && thinkPicker}
                </Composer>
              </div>
            )}
          </ThreadPrimitive.Root>
        </div>

        {pidEdit && pidArt && (
          <PidEditor key={pidEdit.draft} draft={pidEdit.draft} title={pidArt.title || pidEdit.title} data={(pidArt.data ?? {}) as Record<string, unknown>}
            rev={pidArt.rev ?? 1} sessionId={qaSessionId} busy={busy} live={!!pidArt.partial} play={!!pidEdit.play} onChange={(d, r) => updatePid(pidEdit.draft, d, r)}
            onAsk={(t) => void send(t)} onClose={() => { pidClosed.current.add(pidEdit.draft); setPidEdit(null); }} />
        )}
        {genSessionId && showPreview && !panel && !pidEdit && (
          <LivePreview sessionId={genSessionId} title={genTitle} revision={revision}
            onClose={() => setShowPreview(false)} />
        )}
        {panel && !pidEdit && (
          <PreviewPanel panel={panel} htmlVersions={htmlVersions} webTabs={webTabs} webActive={webActive} sessionId={qaSessionId} pptLive={pptLive}
            setPanel={setPanel} setWebActive={setWebActive} closeWebTab={closeWebTab}
            openWeb={(url) => openPreview({ kind: 'web', url })} setLive={setLive} adoptTabs={adoptTabs} onClose={() => setPanel(null)} />
        )}
        {!panel && !pidEdit && !(genSessionId && showPreview) && refs && refMsg?.evidence && (
          <RefPanel key={refs.msgId} used={refMsg.evidence.used} other={refMsg.evidence.other} focus={refs.focus}
            onFocus={(n) => setRefs({ msgId: refs.msgId, focus: n })} onClose={() => setRefs(null)}
            onOpenWeb={(n) => { const it = webItem(refMsg.evidence!.used, n); if (it) openPreview(it); }} />
        )}
        {!sideBusy && usedOpen && msgs.length > 0 && (
          <UsedPanel sources={usedSources} conds={usedConds} lit={litTasks.data ?? []} onOpen={(msgId, n) => setRefs({ msgId, focus: n })} onClose={() => toggleUsed(false)} />
        )}
        {pptPick && <PptPicker value={ppt} onPick={setPpt} onClose={() => setPptPick(false)} skillName={skill?.ppt ? skill.name : undefined} />}
        {projectDlg && (
          <ProjectDialog edit={typeof projectDlg === 'string' ? null : projectDlg} onClose={() => setProjectDlg(null)}
            onDone={(pid) => {
              const how = projectDlg;
              setProjectDlg(null);
              void qc.invalidateQueries({ queryKey: ['chat-projects'] });
              void qc.invalidateQueries({ queryKey: ['chat-project', pid] });
              // 「＋」里新建的：这条对话已经开了就放进去；其余新建的都进项目首页
              if (how === 'here' && qaSessionId) void moveProject(pid);
              else if (how === 'new' || how === 'here') newChat(pid);
            }} />
        )}
        </div>
        </PidEditCtx.Provider>
        </PreviewCtx.Provider>
        </LitSessionCtx.Provider>
      </MsgCtx.Provider>
    </AssistantRuntimeProvider>
  );
}

type Mode = 'auto' | 'knowledge' | 'ledger' | 'generate';

const ALL_SCOPE: Scope = { kbId: null, docCategory: null };

interface AttachProps { files: PendingFile[]; onAdd: (f: FileList | File[]) => void; onRemove: (key: string) => void }

/** 输入框：上面是带的文件，中间打字（跟着内容长高，到半屏左右在框里滚），下面一条：左边「＋」和选过的小标签，右边思考档位和发送。
    首页是大框（默认 3 行）。也可以把文件直接拖到框上。 */
function Composer({ placeholder, big, attach, plus, chips, children, busy = false }: {
  placeholder: string; big?: boolean; attach?: AttachProps;
  /** 「＋」菜单里除了传文件以外的几项 */
  plus?: Omit<PlusProps, 'onUpload'>;
  /** 「＋」旁边的小标签：选过的技能、资料范围 */
  chips?: ReactNode;
  /** 右边、发送前面：思考档位 */
  children?: ReactNode;
  /** 助手正在回答：发送左边多一个「停止」 */
  busy?: boolean;
}) {
  const pick = useRef<HTMLInputElement>(null);
  const [drag, setDrag] = useState(false);
  // 粘贴文件、截图（资源管理器里复制的文件、截图工具截的图）：和拖进来一样当附件；只粘贴文字的照常进输入框
  const onPaste = attach ? (e: ReactClipboardEvent) => {
    const fs = e.clipboardData?.files;
    if (fs && fs.length > 0) { e.preventDefault(); attach.onAdd(fs); }
  } : undefined;
  return (
    <ComposerPrimitive.Root className={'composer' + (big ? ' big' : '') + (drag ? ' drag' : '')}
      onDragOver={attach ? (e) => { if (e.dataTransfer.types.includes('Files')) { e.preventDefault(); setDrag(true); } } : undefined}
      onDragLeave={attach ? () => setDrag(false) : undefined}
      onDrop={attach ? (e) => { e.preventDefault(); setDrag(false); if (e.dataTransfer.files.length) attach.onAdd(e.dataTransfer.files); } : undefined}
      onPaste={onPaste}>
      {attach && attach.files.length > 0 && (
        <div className="att-list">
          {attach.files.map((f) => (
            <div key={f.key} className={'att att-' + f.state} title={f.note ?? f.name}>
              <FileGlyph name={f.name} size={20} />
              <span className="att-txt">
                <span className="att-n">{f.name}</span>
                <span className="att-s">
                  {(f.state === 'uploading' || f.state === 'parsing') && <span className="comet" style={{ width: 9, height: 9 }} aria-hidden="true" />}
                  {f.state === 'uploading' ? '上传中…' : f.state === 'parsing' ? (f.note ?? '解析中…')
                    : f.state === 'error' ? (f.note ?? '失败') : `${formatSize(f.size)} · ${f.note ?? '已读取'}`}
                </span>
              </span>
              <button type="button" className="att-x" aria-label={`移除 ${f.name}`} onClick={() => attach.onRemove(f.key)}>
                <Icon name="x" size={13} stroke={2.2} />
              </button>
            </div>
          ))}
        </div>
      )}
      {/* 滚到底时不抢焦点：右边「可操作」的网页画面上打字时，字要留在网页里 */}
      {/* 按 Esc 不停止回答：组件默认 Esc 就取消，关预览、关输入法候选时顺手一按，正在做的就断了。停止只认那个停止按钮 */}
      <ComposerPrimitive.Input className="composer-input" minRows={big ? 3 : 1} autoFocus unstable_focusOnScrollToBottom={false} cancelOnEscape={false}
        aria-label="输入你的问题或任务" placeholder={placeholder} />
      <div className="composer-bar">
        <PlusMenu {...plus} onUpload={attach ? () => pick.current?.click() : undefined} />
        {/* 设计稿：下排只有「＋」、模型和发送。传文件、技能、联网都在「＋」里，也能直接拖文件进来、打 / 叫技能 */}
        {attach && (
          <input ref={pick} type="file" multiple accept={ATTACH_ACCEPT} hidden
            onChange={(e) => { if (e.target.files?.length) attach.onAdd(e.target.files); e.target.value = ''; }} />
        )}
        <span className="composer-chips">{chips}</span>
        {children}
        {/* 停止单独一个写着字的按钮，不占发送的位置：回答中顺手打下一句、点圆按钮想发送，不会误点成停止 */}
        {busy && (
          <ComposerPrimitive.Cancel className="composer-stop" title="停止生成（做完的部分会留着，可以接着做）">
            <Icon name="stop" size={10} />停止
          </ComposerPrimitive.Cancel>
        )}
        <ComposerPrimitive.Send className="composer-send" aria-label="发送">
          <Icon name="up" size={18} stroke={2.2} />
        </ComposerPrimitive.Send>
      </div>
      {drag && <div className="composer-drop"><Icon name="upload" size={18} />松开即可添加文件</div>}
    </ComposerPrimitive.Root>
  );
}

/** 首页（对话还没开始时）：问候、大输入框和常用技能、需要你看的（见 home/Home）。 */
function Welcome({ has, name, composer, onPick, onOpenDoc, skills, onSkill }: {
  has: (p: string) => boolean; name: string; composer: ReactNode;
  onPick: (q: string) => void; onOpenDoc: (sessionId: string) => void;
  skills: SkillRow[]; onSkill: (s: SkillRow) => void;
}) {
  const docs = useQuery({
    queryKey: ['gen-sessions'], enabled: has(Perm.Generate),
    queryFn: () => get<SessionRowT[]>('/api/generate/sessions'),
  });
  const drafts = (docs.data ?? []).filter((d) => d.status !== 'Completed');
  return <Home fallbackName={name} onPick={onPick} composer={composer} skills={skills} onSkill={onSkill} drafts={drafts} onOpenDoc={onOpenDoc} onFill={putInComposer} />;
}

/** 把一句话放回输入框（改一改再发）：走输入框自己的输入事件，和用户亲手打字一样。 */
function putInComposer(text: string) {
  const el = document.querySelector<HTMLTextAreaElement>('textarea.composer-input');
  if (!el) return;
  Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')?.set?.call(el, text);
  el.dispatchEvent(new Event('input', { bubbles: true }));
  el.focus();
  el.setSelectionRange(text.length, text.length);
}

function UserMessage() {
  const id = useAuiState((s) => s.message.id);
  const { byId, busy } = useContext(MsgCtx);
  const files = byId.get(id)?.files;
  const skill = byId.get(id)?.skill;
  const text = byId.get(id)?.text ?? '';
  return (
    <MessagePrimitive.Root className="chat-user">
      {skill && <span className="sess-file" title="这一问点名用的技能"><Icon name="book" size={13} />技能：{skill}</span>}
      {files && files.length > 0 && (
        <div className="chat-user-files">
          {files.map((n) => <span key={n} className="sess-file"><FileGlyph name={n} size={13} />{n}</span>)}
        </div>
      )}
      <div className="chat-user-bubble"><MessagePrimitive.Parts /></div>
      {text && !busy && (
        <button type="button" className="chat-user-edit" title="把这个问题放回输入框，改一改再发" onClick={() => putInComposer(text)}>
          <Icon name="edit" size={13} />编辑重发
        </button>
      )}
    </MessagePrimitive.Root>
  );
}

const HIDDEN_STEPS = new Set(['plan', 'use_skill']);
const OFF_KEY = 'htlab.plugins.off';

/** 助手一条：正文按标记语法排版，后面挂这一轮长出来的结果件。 */
function AssistantMessage() {
  const id = useAuiState((s) => s.message.id);
  const { byId, busy, focusSource, setFocusSource, pickTemplate, genTurn, correctIntent, genSessionId, refs, showRefs, sendText, openPreview, deepOk, deepAgain } = useContext(MsgCtx);
  const m = byId.get(id);
  // 对照原文（设计稿「回答怎么展示」D）：有出处的回答可以切到「一段话对一句原文」
  const [compare, setCompare] = useState(false);
  if (!m) return null;
  const isLast = [...byId.keys()].pop() === id;
  const active = isLast && !busy;

  // 正在回答：小人跳进这条回答里干活（左边的头像先空着，免得两个小人）
  // 有执行计划时不上「舞台」，小人留在左边的头像里，跟着当前那一步换动作
  const hasPlan = !!m.plan && m.plan.items.length > 0;
  const staging = !!m.streaming && !m.agentSteps && !hasPlan;
  // 「列计划」「翻看技能」不算查了几步，也不摆给用户看（技能是助手自己的答题指南）
  const plainSteps = (m.steps ?? []).filter((s) => !HIDDEN_STEPS.has(s.tool));
  return (
    <MessagePrimitive.Root className={'chat-assistant' + (staging ? ' staging' : '')}>
      <span className="chat-avatar mascot" aria-hidden="true" title="小桐"><AvatarPet steps={m.steps ?? []} live={!!m.streaming && hasPlan && !m.plan?.finished} hasText={!!m.text} /></span>
      <div className="chat-bubble">
        {m.intent === 'general' && (
          <div className="hint" style={{ marginBottom: 7 }}>通用回答 · 未引用企业资料</div>
        )}
        {m.notice && <div className="hint" style={{ marginBottom: 7 }}>{m.notice}</div>}
        {m.agentSteps && <AgentProgressCard steps={m.agentSteps} streaming={m.streaming} />}
        {m.plan && hasPlan
          ? <PlanCard plan={m.plan} steps={m.steps ?? []} streaming={!!m.streaming} seconds={m.seconds} tokens={m.tokens} cards={(m.artifacts ?? []).filter(isProcessCard)} />
          : <>
            {staging && <ThinkingStage steps={plainSteps} hasText={!!m.text} tokens={m.tokens} />}
            {m.steps && !staging && <StepsCard steps={plainSteps} streaming={m.streaming} seconds={m.seconds} tokens={m.tokens} />}
          </>}
        {m.agents?.map((c) => <AgentsCard key={c.id} card={c} live={!!m.streaming} />)}
        {/* 条件（conds）只在右侧「这次用到的」里列，回答里不单独出卡片。
            列了计划的回答：过程里查到的资料（查文献、国家目录、读网页……）收在计划卡那一步下面，这里只留做出来的结果 */}
        {m.artifacts && m.artifacts.some((x) => x.kind !== 'conds' && !(hasPlan && isProcessCard(x)))
          && <ArtifactCards items={m.artifacts} skip={hasPlan ? isProcessCard : undefined} onSend={active ? sendText : undefined} messageId={m.messageId} />}
        {(() => {
          if (!m.text) return null;
          const onCite = m.evidence ? (n: number) => {
            // 网上的来源直接在右侧打开那个网页；公司资料照旧看参考资料
            const web = webItem(m.evidence!.used, n);
            if (web) { showRefs(id, n); openPreview(web); } else showRefs(id, n);
          } : m.sources ? (n: number) => setFocusSource(n) : undefined;
          return compare && m.evidence && !m.streaming
            ? <CompareView text={m.text} cards={m.evidence.used} onCite={onCite} />
            : <Prose text={m.text} live={m.streaming} flags={m.verify?.issues.map((i) => i.value)}
                focus={refs?.msgId === id ? refs.focus : null} onCite={onCite} />;
        })()}
        {m.evidence && m.evidence.used.length > 0 && !m.streaming && /\[\d/.test(m.text) && (
          <Btn kind="text" className="as-link" icon={compare ? 'left' : undefined} iconRight={compare ? undefined : 'right'} aria-pressed={compare} onClick={() => setCompare(!compare)}>
            {compare ? '回到正文' : '对照原文：每段话对着它引用的那句原文'}
          </Btn>
        )}
        {m.text && !m.streaming && isLongDoc(m.text) && (
          <Btn kind="text" className="as-link" iconRight="right" onClick={() => openPreview({ kind: 'doc', title: (lastQuestion(byId, id) || '助手回答').slice(0, 30), markdown: m.text })}>
            在面板里按文档看（有目录，可导出 Word / PDF）
          </Btn>
        )}
        {m.ask && <AskCard ask={m.ask} active={active && !m.ask.answered} onAnswer={sendText} />}
        {m.verify && !m.streaming && <VerifyBar report={m.verify} onCite={(n) => showRefs(id, n)} />}
        {m.evidence && m.evidence.used.length > 0 && !m.streaming && refs?.msgId !== id && (
          <Btn kind="text" className="as-link" icon="book" iconRight="right" onClick={() => showRefs(id)}>
            参考资料 <span className="m">{new Set(m.evidence.used.map((c) => c.docId ?? c.kind + (c.fileName ?? ''))).size}</span> 份 · <span className="m">{m.evidence.used.length}</span> 段原文
          </Btn>
        )}
        {m.wrap && !m.streaming && <WrapCard wrap={m.wrap} unfinished={m.unfinished} active={active} onSend={sendText} />}
        {!m.wrap && m.unfinished && m.unfinished.length > 0 && !m.streaming && (
          <Notice tone="info" icon="list" title={`计划还有 ${m.unfinished.length} 步没做完`} detail={m.unfinished.join('、')}
            action={isLast ? '接着做' : null} actionIcon="play" primary disabled={busy}
            onAction={() => sendText(`接着做没做完的步骤：${m.unfinished!.join('、')}。前面查到的直接用，不用重新查。`)} />
        )}
        {m.interrupted && !m.streaming && !m.ask && (
          <Notice tone="warn" icon="pause" title="这一轮做到一半断了"
            detail={m.steps && m.steps.length > 0 ? `做完的 ${m.steps.length} 步已经存下，接着做不用重新查` : '点「接着做」从断的地方继续'}
            action={isLast ? '接着做' : null} actionIcon="play" primary disabled={busy}
            onAction={() => sendText('接着做：从中断的地方继续，前面查到的直接用，不用重新查。')} />
        )}
        {m.truncated && !m.streaming && (
          <Notice icon="warn" title="回答写到长度上限停了"
            detail={deepOk && m.level !== 'deep' && m.level !== 'max' ? '可以用深度档再答一遍，或把问题拆小一点' : '可以把问题拆小一点，分几次问'}
            action={deepOk && m.level !== 'deep' && m.level !== 'max' ? '用深度再答一遍' : null} actionIcon="refresh" disabled={busy}
            onAction={() => deepAgain(lastQuestion(byId, id))} />
        )}
        {!m.streaming && (m.text || (m.messageId && m.noResult)) && (
          <MsgActions key={m.messageId ?? id} id={id} text={m.text} title={(lastQuestion(byId, id) || '助手回答').slice(0, 30)}
            sources={m.evidence?.used ?? []} messageId={m.messageId} helpful={m.helpful} reason={m.feedbackReason} at={m.at} keep={isLast}
            onRetry={active && lastQuestion(byId, id) ? () => sendText(lastQuestion(byId, id)) : undefined}
            onDeep={!busy && deepOk && m.steps && m.level !== 'deep' && m.level !== 'max' && !m.truncated && lastQuestion(byId, id) ? () => deepAgain(lastQuestion(byId, id)) : undefined} />
        )}
        {m.error && <ErrorBox message={m.error} />}

        {m.noResult && <NoResultCard message={m.noResult.message} docs={m.noResult.docs} />}
        {m.sources && m.sources.length > 0 && <SourcesCard sources={m.sources} focus={focusSource} />}
        {m.gen?.baseCandidates && m.gen.baseCandidates.length > 0 && (
          <BaseCards items={m.gen.baseCandidates} active={active}
            onPick={(no) => void genTurn({ baseProjectNo: no ?? '' })} />
        )}
        {m.table && <LedgerCard table={m.table} onCorrect={() => correctIntent(lastQuestion(byId, id))} />}
        {m.translation && <TranslationCard data={m.translation} />}
        {m.cases && <CasesCard {...m.cases} />}
        {m.tickets && <TicketsCard {...m.tickets} />}
        {m.templates && m.templates.length > 0 && (
          <TemplatePicker templates={m.templates} onPick={pickTemplate} busy={busy} />
        )}

        {/* 方案生成这一轮的结果件：设备清单、建议、汇总、选项、下载 */}
        {m.gen?.equipment && (
          <EquipmentCard data={m.gen.equipment} active={active} onTurn={genTurn} />
        )}
        {m.gen?.advices && m.gen.advices.length > 0 && (
          <AdviceCard advices={m.gen.advices} active={active} onTurn={genTurn} />
        )}
        {m.gen?.suggestions && m.gen.suggestions.length > 0 && (
          <EvidenceCard suggestions={m.gen.suggestions} active={active} onTurn={genTurn} />
        )}
        {m.gen?.summary && <SummaryCard summary={m.gen.summary} />}
        {m.gen?.translated && <TranslatedCard data={m.gen.translated} />}
        {active && m.gen?.asks && m.gen.asks.filter((a) => a.choices?.length).length > 0 && (
          <div className="ask-box">
            {m.gen.asks.filter((a) => a.choices?.length).map((a) => (
              <div key={a.tag} className="ask-row">
                <div className="ask-name">{a.name}{a.dataType === 'ChoiceOrText' && <span className="hint">可选，也可直接输入</span>}</div>
                <div className="ask-chips">
                  {a.choices!.map((c) => (
                    <button key={c} type="button" className="chip"
                      onClick={() => void genTurn({ optionFills: [{ tag: a.tag, value: c }] })}>{c}</button>
                  ))}
                </div>
              </div>
            ))}
          </div>
        )}
        {active && m.gen?.canForce && !m.gen.rendered && (
          <div style={{ marginTop: 12, display: 'flex', alignItems: 'center', gap: 10, flexWrap: 'wrap' }}>
            <button className="pbtn" onClick={() => void genTurn({ render: true, forceRender: true })}>
              仍然生成（空项留白）
            </button>
            <span className="hint">先出一版看整体，回来接着补，再生成一版</span>
          </div>
        )}
        {m.gen?.rendered && m.genSessionId && (
          <div style={{ marginTop: 9 }}>
            <button className="pbtn"
              onClick={() => void download(`/api/generate/sessions/${m.genSessionId}/output`, m.gen!.rendered!.fileName)}>
              下载《{m.gen.rendered.fileName}》<Icon name="download" size={13} className="gi" />
            </button>
          </div>
        )}
        {active && genSessionId && m.gen && !m.gen.rendered && (
          <div style={{ marginTop: 12, display: 'flex', gap: 6, flexWrap: 'wrap' }}>
            {(['查历史项目', '推荐参数', '出英文版', '跳过', '汇总', '生成文档'] as const).map((label) => (
              <button key={label} className={label === '生成文档' ? 'pbtn' : 'gbtn'}
                onClick={() => void genTurn({ message: label === '查历史项目' ? '查一下历史做过的项目'
                  : label === '出英文版' ? '给我一份英文版的文档' : label })}>{label}</button>
            ))}
          </div>
        )}
      </div>
    </MessagePrimitive.Root>
  );
}

/** 断了自动接着做时替用户说的那句话（服务端认「接着」开头的话从存下的进度续上）；历史里不显示这句。 */
/** 回答卡片的草稿（边写边显示，还没写完）。 */
const draftOf = (a: ToolArtifact) => ('draft' in a ? a.draft : undefined);
const isDraft = (a: ToolArtifact) => 'partial' in a && !!a.partial;
/** 同一个调用编号的卡片原地换掉（草稿换草稿、正式卡片换草稿）；没有就加在后面。 */
function upsertDraft(list: ToolArtifact[], card: ToolArtifact): ToolArtifact[] {
  const key = draftOf(card);
  const at = key ? list.findIndex((a) => draftOf(a) === key && isDraft(a)) : -1;
  if (at < 0) return [...list, card];
  const next = list.slice();
  next[at] = card;
  return next;
}

const AUTO_RESUME = '接着做：刚才连接断了一下，从中断的地方继续，前面查到的直接用，不用重新查。';
/** 连着断几次以内自动续；再断就给「接着做」按钮。 */
const AUTO_RETRIES = 2;

/** 把存下来的结果件还原成这条消息的字段。老数据没有 payload，就只剩正文与依据。 */
/** 断了又自动接着做的两轮并成一段：查过的步骤接着排（前一轮断在半路的那步不算，后一轮会重做），
 *  算出来的卡片都留着，用时加起来，其余（回答、依据、计划、反馈）以后一轮为准，后一轮没有的沿用前一轮。 */
function joinResumed(a: Msg, b: Msg): Msg {
  const later = new Set((b.steps ?? []).map((s) => s.id));
  const steps = a.steps || b.steps
    ? [...(a.steps ?? []).filter((s) => s.status !== 'running' && !later.has(s.id)), ...(b.steps ?? [])]
    : undefined;
  const merged: Msg = { ...a };
  for (const [k, v] of Object.entries(b) as [keyof Msg, unknown][]) {
    if (v !== undefined && v !== null && v !== '') (merged as unknown as Record<string, unknown>)[k] = v;
  }
  // 后一轮的步骤编号是从头排的：前一轮的卡片要是和后一轮的步骤撞了号，就不再挂在那一步下面（免得挂错）
  const artifacts = [...(a.artifacts ?? []).map((x) => (x.step && later.has(x.step) ? { ...x, step: undefined } : x)), ...(b.artifacts ?? [])];
  const seconds = (a.seconds ?? 0) + (b.seconds ?? 0);
  const tokens = (a.tokens ?? 0) + (b.tokens ?? 0);
  return { ...merged, id: a.id, steps, artifacts: artifacts.length > 0 ? artifacts : undefined,
    seconds: seconds > 0 ? seconds : null, tokens: tokens > 0 ? tokens : null, interrupted: b.interrupted, error: b.error };
}

/** 临时排查「打开历史对话先空白几秒」：之后 4 秒每 0.25 秒记一次对话区的样子（滚动位置、字体、正中间是什么、透明度），一起打到控制台。 */
function watchView() {
  const view = document.querySelector<HTMLElement>('.chat-view');
  if (!view) { console.info('[打开对话] 找不到对话区'); return; }
  const rows: string[] = [];
  const t0 = performance.now();
  const name = (el: Element | null) => (el ? el.tagName.toLowerCase() + (typeof el.className === 'string' && el.className ? '.' + el.className.trim().split(/\s+/).slice(0, 2).join('.') : '') : '无');
  const tick = () => {
    const r = view.getBoundingClientRect();
    const hit = document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2);
    let op = 1; let hidden = '';
    for (let el: Element | null = hit; el; el = el.parentElement) {
      const cs = getComputedStyle(el);
      op *= Number(cs.opacity);
      if (!hidden && (cs.visibility !== 'visible' || cs.display === 'none' || cs.contentVisibility === 'hidden')) hidden = name(el);
    }
    const msgs = view.querySelectorAll('.chat-user, .chat-assistant');
    const last = msgs[msgs.length - 1]?.getBoundingClientRect();
    rows.push(`${String(Math.round(performance.now() - t0)).padStart(4)} ms  滚动 ${Math.round(view.scrollTop)}/${view.scrollHeight} 窗高 ${view.clientHeight}  字体 ${document.fonts.status}  消息 ${msgs.length}（最后一条 ${last ? Math.round(last.top - r.top) + '~' + Math.round(last.bottom - r.top) : '-'}）  正中间 ${name(hit)} 透明度 ${op.toFixed(2)}${hidden ? ' 被藏：' + hidden : ''}`);
    if (performance.now() - t0 < 4000) setTimeout(tick, 250);
    else console.info('[打开对话] 之后 4 秒对话区的样子：\n' + rows.join('\n'));
  };
  tick();
}

/** 等这一帧画到屏幕上之后再做。 */
function afterPaint(fn: () => void) {
  requestAnimationFrame(() => { setTimeout(fn, 0); });
}

function restore(raw: string | null | undefined): Partial<Msg> {
  if (!raw) return {};
  try {
    const parsed = JSON.parse(raw) as { kind: string; mode?: string; data?: Record<string, unknown>; table?: unknown; agentSteps?: AgentStep[]; steps?: unknown };
    const { kind } = parsed;
    const data = parsed.data ?? {};
    const storedSteps = Array.isArray(parsed.agentSteps) ? parsed.agentSteps : mergeAgentSteps(undefined, parsed.steps);
    const steps = storedSteps.length > 0 ? { agentSteps: storedSteps } : {};
    switch (kind) {
      case 'table': return { ...steps, table: data as unknown as LedgerTable };
      case 'multi_agent': {
        const table = parsed.table ?? data.table;
        return {
          ...steps,
          ...(table && typeof table === 'object' ? { table: table as LedgerTable } : {}),
        };
      }
      case 'assistant': {
        const a = parsed as unknown as { steps?: AssistantStep[]; evidence?: Msg['evidence']; verify?: VerifyReport; seconds?: number; tokens?: number | null;
          ask?: AskSpec; answered?: string; artifacts?: ToolArtifact[]; level?: string; truncated?: boolean; agents?: AgentsCardData[]; plan?: PlanState | null;
          unfinished?: string[] | null; wrap?: WrapData | null; interrupted?: boolean; resumed?: string };
        return {
          steps: a.steps ?? [], evidence: a.evidence, verify: a.verify, seconds: a.seconds ?? null, tokens: a.tokens ?? null, artifacts: a.artifacts,
          level: a.level, truncated: a.truncated, agents: a.agents, plan: a.plan, unfinished: a.unfinished ?? undefined, wrap: a.wrap ?? undefined,
          interrupted: !!a.interrupted && !a.resumed,
          ...(a.ask ? { ask: { ...a.ask, answered: a.answered ?? null }, text: '' } : {}),
        };
      }
      case 'translation': return { ...steps, translation: data as unknown as Msg['translation'], text: '' };
      case 'cases': return {
        ...steps,
        text: '',
        cases: {
          rows: data.rows as CaseRow[], detail: (data.detail as CaseDetailData | null) ?? null,
          keyword: (data.keyword as string) ?? '', note: (data.note as string) ?? '',
        },
      };
      case 'tickets': return {
        ...steps,
        text: '',
        tickets: {
          rows: data.rows as TicketRow[], status: (data.status as string | null) ?? null,
          note: (data.note as string) ?? '',
        },
      };
      case 'generate': return { ...steps, templates: (data.templates as QaTemplateRec[] | null) ?? null };
      default: return steps;
    }
  } catch { return {}; }
}

/** 新版 SSE 可能将台账包在 {table} 中，旧版直接发送表格；两者都兼容。 */
function ledgerFromEvent(payload: unknown): LedgerTable {
  return unwrapLedgerTable(payload) ?? { rows: [], filters: { customer: null, deviceType: null, yearFrom: null, yearTo: null }, amountVisible: false, note: '台账结果格式无效。' };
}

/** 这条助手消息对应的那句提问——纠正意图时要把原话再发一次。 */
function lastQuestion(byId: Map<string, Msg>, assistantId: string): string {
  const ids = [...byId.keys()];
  const i = ids.indexOf(assistantId);
  for (let k = i - 1; k >= 0; k--) {
    const m = byId.get(ids[k]);
    if (m?.role === 'user') return m.text;
  }
  return '';
}

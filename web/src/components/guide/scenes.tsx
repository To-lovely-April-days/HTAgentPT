// 使用教程的每一步：一个缩小的真界面（760 × 380 的舞台），按时间线一点点演出来。
// 每一步 = 时长 + 节拍（几秒时光标走到哪、点不点、字幕换成哪句）+ 一个按当前秒数画出来的画面。
// 画面里的东西都用绝对位置摆，光标的坐标就是这些东西的中心，所以光标一定点在按钮上。
import type { CSSProperties, ReactNode } from 'react';
import { Icon } from '../Icons';
import { FileGlyph } from '../FileTypeIcon';

export interface Beat { at: number; cur?: [number, number]; click?: boolean; say?: string }
export type Group = 'chat' | 'drive' | 'review' | 'project' | 'more';
export interface Step {
  id: string; group: Group; title: string; dur: number; beats: Beat[];
  Scene: (p: { t: number }) => ReactNode;
  /** 「在真的界面上试试」：按顺序找这些元素，第一个找到的框起来；找不到就先去 path 那一页 */
  tryIt: { sel: string[]; path: 'chat' | 'drive' | 'approvals' | 'projects'; tip: string };
}

export const STAGE_W = 760;
export const STAGE_H = 380;

// ── 小工具 ───────────────────────────────────────────
const A = ({ x, y, w, h, children, className, style }: { x: number; y: number; w?: number; h?: number; children?: ReactNode; className?: string; style?: CSSProperties }) => (
  <div className={'gs-a' + (className ? ' ' + className : '')} style={{ left: x, top: y, width: w, height: h, ...style }}>{children}</div>
);
/** 打字：从 start 秒开始，每秒 cps 个字。 */
const typed = (text: string, t: number, start: number, cps = 6) => text.slice(0, Math.max(0, Math.min(text.length, Math.floor((t - start) * cps))));
const between = (t: number, a: number, b = 1e9) => t >= a && t < b;

const Cite = ({ n, on }: { n: number; on?: boolean }) => <span className={'gs-cite' + (on ? ' on' : '')}>{n}</span>;
const Comet = ({ s = 10 }: { s?: number }) => <span className="comet" style={{ width: s, height: s }} aria-hidden="true" />;
const Tag = ({ children, kind }: { children: ReactNode; kind?: 'acc' | 'ok' | 'warn' }) => <span className={'gs-tag' + (kind ? ' ' + kind : '')}>{children}</span>;
const Btn = ({ children, pri, icon }: { children: ReactNode; pri?: boolean; icon?: string }) => (
  <span className={'gs-btn' + (pri ? ' pri' : '')}>{icon && <Icon name={icon} size={11} />}{children}</span>
);
const Dot = ({ c }: { c: string }) => <i className="gs-dot" style={{ background: c }} />;
const OK = '#087A45', AMB = '#D98E04', ACC = '#3B33A6', RED = '#C8262B';

/** 左边对话列表（缩小）。 */
function Side({ project }: { project?: boolean }) {
  return (
    <div className="gs-side">
      <span className="gs-new">新建对话</span>
      {project && <span className="gs-side-g gs-in">项目 · 滨化 2L 釜</span>}
      {[72, 86, 58, 78, 64].map((w, i) => <span key={i} className={'gs-side-r' + (i === 0 ? ' on' : '')}><i style={{ width: `${w}%` }} /></span>)}
    </div>
  );
}

/** 输入框（缩小）：left 150 · top 296 · 580 × 70；工具条中心 y = 350。 */
function Composer({ text, ph = '接着问，或说下一件要做的事', skill, think = '自动', att, drop }: {
  text?: string; ph?: string; skill?: boolean; think?: string; att?: ReactNode; drop?: boolean;
}) {
  return (
    <A x={150} y={att ? 250 : 296} w={580} h={att ? 116 : 70} className="gs-comp">
      {att && <div className="gs-att-row">{att}</div>}
      <span className={'gs-comp-t' + (text ? '' : ' ph')}>{text || ph}{text && <i className="gs-caret" />}</span>
      <span className="gs-comp-bar">
        <span className="gs-rb">+</span><Icon name="clip" size={12} />
        <span className="gs-tool"><Icon name="book" size={11} />技能</span>
        <span className="gs-tool on"><Icon name="globe" size={11} />联网</span>
        {skill && <span className="gs-chip dark gs-in"><i>技能</i>壁厚计算</span>}
        <span className={'gs-tool' + (think !== '自动' ? ' on' : '')} style={{ marginLeft: 'auto' }}><Icon name="gauge" size={11} />思考 · {think}</span>
        <span className="gs-send"><Icon name="up" size={12} stroke={2.4} /></span>
      </span>
      {drop && <span className="gs-drop gs-in"><Icon name="upload" size={14} />松开即可添加文件</span>}
    </A>
  );
}

const User = ({ text, y = 14 }: { text: string; y?: number }) => <A x={430} y={y} w={300} className="gs-in" style={{ display: 'flex', justifyContent: 'flex-end' }}><span className="gs-user">{text}</span></A>;

function StepsBar({ t, from, done, label = '技术协议 · 读原文…', n = 3, y = 52 }: { t: number; from: number; done: number; label?: string; n?: number; y?: number }) {
  if (t < from) return null;
  return (
    <A x={150} y={y} w={580} h={30} className="gs-card gs-row gs-in">
      {t < done ? <><Comet /><b>正在查</b><span className="gs-mute">{label}</span></>
        : <><Icon name="check" size={12} /><b>查了 {n} 步</b><span className="gs-mute gs-m">用时 6 s</span><span className="gs-link" style={{ marginLeft: 'auto' }}>展开</span></>}
    </A>
  );
}

/** 结论块：left 150 · top 92；角标中心约 (289, 121)。 */
function Concl({ text = '设计压力 6.4 MPa', on }: { text?: string; on?: boolean }) {
  return (
    <A x={150} y={92} w={580} h={46} className="gs-concl gs-in">
      <span className="gs-concl-l">结论</span>
      <span className="gs-concl-t"><span style={{ display: 'inline-block', width: 124 }}>{text}</span><Cite n={1} on={on} /></span>
    </A>
  );
}

function Kv({ y = 146, rows = [['设计温度', '250 ℃'], ['容积', '2.0 L'], ['材质', '316L']] }: { y?: number; rows?: string[][] }) {
  return (
    <A x={150} y={y} w={580} className="gs-in">
      {rows.map(([k, v]) => <div key={k} className="gs-kv"><span>{k}</span><b>{v}</b></div>)}
    </A>
  );
}

function RefPanel({ show, mark }: { show: boolean; mark: boolean }) {
  return (
    <div className={'gs-ref' + (show ? ' on' : '')}>
      <div className="gs-ref-h"><b>参考资料</b><span className="gs-mute">1 份</span><Icon name="x" size={11} /></div>
      <span className="gs-sec">公司资料</span>
      <div className="gs-row"><FileGlyph name="x.docx" size={14} /><b>2L反应釜技术协议3.10</b></div>
      <div className={'gs-quote' + (mark ? ' on' : '')}>
        <span className="gs-mute"><Cite n={1} on /> 第 3 页 · 三、设计参数</span>
        <span>釜体<span className={'gs-mark' + (mark ? ' on' : '')}>设计压力 6.4 MPa</span>，设计温度 250 ℃，材质 316L。</span>
      </div>
    </div>
  );
}

function Pop({ x, y, w, rows, on }: { x: number; y: number; w: number; rows: [string, string, string?][]; on?: number }) {
  return (
    <A x={x} y={y} w={w} className="gs-pop gs-in">
      {rows.map(([ic, t, sub], i) => (
        <div key={t} className={'gs-pop-r' + (i === on ? ' on' : '')}>{ic && <Icon name={ic} size={12} />}<span>{t}{sub && <small>{sub}</small>}</span></div>
      ))}
    </A>
  );
}

const Toast = ({ children }: { children: ReactNode }) => <A x={250} y={14} w={380} className="gs-toast gs-in">{children}</A>;

function App({ children, project }: { children: ReactNode; project?: boolean }) {
  return <><Side project={project} /><div className="gs-main">{children}</div></>;
}

// ── 资料夹（缩小）────────────────────────────────────
function DriveTop({ sel }: { sel?: boolean }) {
  return (
    <A x={16} y={12} w={728} h={36} className="gs-row" style={{ padding: '0 4px' }}>
      <b style={{ fontSize: 13 }}>我的资料夹</b><span className="gs-mute">交给 王建国（工艺部主管）审核</span>
      <span style={{ marginLeft: 'auto', display: 'flex', gap: 6 }}>
        {sel && <><span className="gs-btn gs-in"><Icon name="refresh" size={11} />换新版本</span><span className="gs-btn gs-in"><Icon name="trash" size={11} />删除</span></>}
        <Btn pri icon="upload">上传</Btn>
      </span>
    </A>
  );
}
type Row = { name: string; ext: string; scope: string; st: 'parse' | 'wait' | 'ok' | 'new' | 'no'; v?: string; sel?: boolean };
const ST: Record<Row['st'], [string, string | null]> = { parse: ['解析中', null], wait: ['待审核', AMB], ok: ['已入库', OK], new: ['新版本待审', AMB], no: ['已驳回', RED] };
function FileRows({ rows, y = 56 }: { rows: Row[]; y?: number }) {
  return (
    <A x={16} y={y} w={728} className="gs-list">
      <div className="gs-lh"><span>名称</span><span>谁能查到</span><span>状态</span><span>版本</span></div>
      {rows.map((r) => (
        <div key={r.name} className={'gs-lr gs-in' + (r.sel ? ' on' : '')}>
          <span className="gs-row"><FileGlyph name={`x.${r.ext}`} size={14} />{r.name}</span>
          <span className="gs-mute">{r.scope}</span>
          <span className="gs-row">{ST[r.st][1] ? <Dot c={ST[r.st][1]!} /> : <Comet s={9} />}{ST[r.st][0]}</span>
          <span className="gs-m">{r.v ?? 'v1'}</span>
        </div>
      ))}
    </A>
  );
}

// ── 11 步 ────────────────────────────────────────────
const Q1 = '2 L 釜的设计压力是多少？';

export const STEPS: Step[] = [
  {
    id: 'ask', group: 'chat', title: '问第一个问题', dur: 13,
    beats: [
      { at: 0, cur: [520, 150], say: '在下面的框里打字，按回车或点右边的箭头发出去。' },
      { at: 0.8, cur: [300, 329] }, { at: 1.4, click: true },
      { at: 4.6, cur: [707, 355] }, { at: 5.2, click: true, say: '助手先去公司资料里查，上面一行写着它正在查什么。' },
      { at: 8, say: '第一行是结论，关键数字一行一个；数字后面的小方块是出处。' },
      { at: 10.5, cur: [600, 240] },
    ],
    Scene: ({ t }) => (
      <App>
        {t >= 5.2 && <User text={Q1} />}
        <StepsBar t={t} from={5.5} done={8} />
        {t >= 8 && <Concl />}
        {t >= 8.6 && <Kv />}
        <Composer text={t < 5.2 ? typed(Q1, t, 1.6, 5) : ''} />
      </App>
    ),
    tryIt: { sel: ['.composer'], path: 'chat', tip: '在这里打字问第一个问题，回车发出去。' },
  },
  {
    id: 'cite', group: 'chat', title: '看出处、对照原文', dur: 14,
    beats: [
      { at: 0, cur: [560, 240], say: '数字后面的小方块是出处，点一下。' },
      { at: 1.2, cur: [294, 120] }, { at: 2, click: true, say: '右边打开参考资料，标黄的就是那句原文，写着第几页。' },
      { at: 6.5, cur: [200, 242] }, { at: 7.3, click: true, say: '点「对照原文」：每段话对着它引用的那句原文，给客户正式答复前用它核一遍。' },
      { at: 12.5, cur: [600, 300] },
    ],
    Scene: ({ t }) => {
      const compare = t >= 7.4;
      return (
        <App>
          <User text={Q1} />
          <StepsBar t={t} from={0} done={0} />
          {!compare ? <>
            <Concl on={between(t, 2, 7.3)} />
            <Kv />
            <A x={150} y={234} className="gs-link"><Icon name="right" size={11} />对照原文：每段话对着它引用的那句原文</A>
          </> : (
            <A x={150} y={92} w={580} className="gs-cmp gs-in">
              <div className="gs-cmp-h"><span>回答</span><span>对应的原文</span></div>
              <div className="gs-cmp-r"><span><b>结论：</b>设计压力 6.4 MPa <Cite n={1} /></span>
                <span className="gs-cmp-q"><span className="gs-mute"><Cite n={1} /> 技术协议3.10 · p.3</span><span className="gs-mark on">釜体设计压力 6.4 MPa</span></span></div>
              <div className="gs-cmp-r"><span>容积 2.0 L，材质 316L。</span><span className="gs-mute">这段没有引用资料</span></div>
            </A>
          )}
          <Composer />
          <RefPanel show={between(t, 2.3, 7.3)} mark={between(t, 3.3, 7.3)} />
        </App>
      );
    },
    tryIt: { sel: ['.pcite', '.composer'], path: 'chat', tip: '回答里数字后面的小方块就是出处，点一下看原文。' },
  },
  {
    id: 'file', group: 'chat', title: '带文件来问', dur: 14,
    beats: [
      { at: 0, cur: [460, 120], say: '把文件拖到输入框上（或点回形针）：Word、Excel、PDF、图片都行。' },
      { at: 1.8, cur: [440, 320] },
      { at: 3.2, say: '文件变成一张小卡片，读完写「已读取」，就可以问了。' },
      { at: 4.2, cur: [300, 316] }, { at: 4.6, click: true },
      { at: 7.4, cur: [707, 349] }, { at: 8, click: true, say: '回答引用的就是你给的文件，出处写到第几页；这个对话里接着问不用再传。' },
      { at: 12.5, cur: [600, 200] },
    ],
    Scene: ({ t }) => {
      const dragging = between(t, 0.3, 2.6);
      const att = t >= 2.6 && t < 8 ? (
        <span className="gs-att gs-in"><FileGlyph name="x.docx" size={18} /><span><b>技术协议3.10.docx</b><small>{t < 3.6 ? <><Comet s={8} /> 解析中…</> : <span className="gs-m">86 KB · 已读取</span>}</small></span></span>
      ) : undefined;
      return (
        <App>
          {dragging && <A x={0} y={0} className="gs-drag" style={{ transform: `translate(${t < 1.8 ? 420 : 400}px, ${t < 1.8 ? 100 + (t - 0.3) * 60 : 300}px)` }}><FileGlyph name="x.docx" size={22} /><span>技术协议3.10.docx</span></A>}
          {t >= 8 && <User text="按这份协议算一下釜体壁厚" />}
          {t >= 8 && <A x={150} y={52} w={580} className="gs-row gs-in"><span className="gs-mute">本对话的文件</span><span className="gs-chip"><FileGlyph name="x.docx" size={11} />技术协议3.10.docx</span></A>}
          {t >= 9.6 && <Concl text="名义壁厚取 6 mm 够用" />}
          {t >= 10.2 && <A x={150} y={148} w={580} className="gs-card gs-row gs-in" style={{ height: 30 }}><Cite n={1} /><FileGlyph name="x.docx" size={12} /><b>技术协议3.10.docx</b><span className="gs-mute">第 3 页 · 三、设计参数</span></A>}
          <Composer text={t < 8 ? typed('按这份协议算一下釜体壁厚', t, 4.8, 5) : ''} att={att} drop={between(t, 1.8, 2.6)} />
        </App>
      );
    },
    tryIt: { sel: ['.composer-tool[title^="添加文件"]', '.composer'], path: 'chat', tip: '点回形针选文件，或者直接把文件拖到输入框上。' },
  },
  {
    id: 'skill', group: 'chat', title: '用技能和「+」菜单', dur: 15,
    beats: [
      { at: 0, cur: [520, 150], say: '点输入框左下的「+」：传文件、开关工具、选技能、限定资料范围、放进项目都在这里。' },
      { at: 0.8, cur: [175, 355] }, { at: 1.4, click: true },
      { at: 3.2, cur: [255, 207] }, { at: 3.8, click: true, say: '选一个技能，这一轮就按它的做法来（比如按 GB 150 算壁厚）。' },
      { at: 5.4, cur: [265, 214] }, { at: 6, click: true },
      { at: 8, say: '输入框里多一个深色标签；不要了点 ×。难的问题把「思考」调到深度，多查几轮再答。' },
      { at: 9.2, cur: [651, 355] }, { at: 9.8, click: true },
      { at: 11.4, cur: [635, 286] }, { at: 12, click: true },
      { at: 13.6, cur: [520, 200] },
    ],
    Scene: ({ t }) => (
      <App>
        {between(t, 1.5, 3.9) && <Pop x={150} y={150} w={210} on={1} rows={[['upload', '上传文件', 'Word Excel PPT PDF'], ['puzzle', '插件', '工具开关、技能'], ['database', '资料范围', '全部资料'], ['layers', '放进项目', '现在不在项目里']]} />}
        {between(t, 3.9, 6.1) && <Pop x={150} y={170} w={230} on={1} rows={[['left', '插件'], ['book', '壁厚计算', '技能 · 按 GB 150 算筒体、封头'], ['book', '询价缺项单', '技能 · 列出客户没说清的参数'], ['book', '出 PPT', '技能 · 按模板出方案汇报']]} />}
        {between(t, 9.9, 12.1) && <Pop x={540} y={160} w={190} on={3} rows={[['gauge', '自动', '默认'], ['bolt', '快速', '约 3–8 秒'], ['list', '标准', '约 10–25 秒'], ['layers', '深度', '约 30–90 秒']]} />}
        <Composer skill={t >= 6.1} think={t >= 12.1 ? '深度' : '自动'} />
      </App>
    ),
    tryIt: { sel: ['.pm-btn', '.composer'], path: 'chat', tip: '点这个「+」看看里面有什么。' },
  },
  {
    id: 'plan', group: 'chat', title: '多步任务、停下来问你', dur: 15,
    beats: [
      { at: 0, cur: [600, 120], say: '要好几步的事，助手先列计划，一步一步做，正在做的那步是靛蓝。' },
      { at: 4.6, say: '缺关键条件时它会停下来问你：点一个就接着做，前面查到的不重来。' },
      { at: 5.6, cur: [299, 264] }, { at: 6.2, click: true },
      { at: 7.2, cur: [686, 299] }, { at: 7.8, click: true },
      { at: 10.6, say: '做完写清楚按什么假设做的、还差什么；想改主意随时点「停止」，做完的部分会留着。' },
      { at: 13.5, cur: [600, 340] },
    ],
    Scene: ({ t }) => {
      const k = t < 2 ? 1 : t < 4.6 ? 2 : t < 7.8 ? 2 : t < 9.4 ? 3 : 4;
      const asking = between(t, 4.6, 7.9);
      const items = ['读技术协议，列出设计条件', '按 GB 150 算筒体壁厚', '核对封头、法兰', '出计算书（Word）'];
      return (
        <App>
          <User text="按协议出一份壁厚计算书" />
          <A x={150} y={52} w={580} className="gs-card gs-in" style={{ padding: '8px 10px' }}>
            <div className="gs-row"><Icon name="checks" size={12} /><b>执行计划</b><span className="gs-mute">共 4 步 · 已完成 {t >= 10.4 ? 4 : k - 1}</span>
              <span style={{ marginLeft: 'auto' }}>{t >= 10.4 ? <Tag kind="ok">已完成</Tag> : asking ? <Tag kind="warn">等你确认</Tag> : <Tag kind="acc">进行中</Tag>}</span></div>
            <div className="gs-seg">{items.map((_, i) => <i key={i} style={{ background: i < k - 1 || t >= 10.4 ? OK : i === k - 1 ? ACC : '#EEF0F3' }} />)}</div>
            {items.map((s, i) => {
              const st = i < k - 1 || t >= 10.4 ? 'done' : i === k - 1 ? 'now' : 'todo';
              return <div key={s} className={'gs-plan-r ' + st}><span className="gs-mk">{st === 'done' ? <Icon name="check" size={9} stroke={3} /> : i + 1}</span>{s}</div>;
            })}
          </A>
          {asking && (
            <A x={150} y={214} w={580} className="gs-card gs-in" style={{ padding: '8px 10px' }}>
              <div className="gs-row"><Icon name="help" size={12} /><b>需要你确认</b><span className="gs-mute">设计压力取多少？</span></div>
              <div className="gs-row" style={{ marginTop: 6, gap: 6 }}>
                <span className={'gs-opt' + (t >= 6.2 ? ' on' : '')}><b>6.4 MPa</b><small>协议写的 × 1.1</small></span>
                <span className="gs-opt"><b>10 MPa</b><small>按客户口头说的</small></span>
              </div>
              <div className="gs-row" style={{ marginTop: 6, justifyContent: 'flex-end' }}><Btn>按常规做法定</Btn><Btn pri>确认并继续</Btn></div>
            </A>
          )}
          {t >= 10.6 && (
            <A x={150} y={214} w={580} className="gs-card gs-in" style={{ padding: '8px 10px' }}>
              <div className="gs-row"><Icon name="checks" size={12} /><b>交付说明</b><span className="gs-mute">自查：4 / 4 项对上</span></div>
              <div className="gs-row gs-mute" style={{ marginTop: 4, gap: 18 }}><span>按这些假设做的：腐蚀裕量 1 mm</span><span>还没做：法兰校核</span></div>
              <div className="gs-row" style={{ marginTop: 6, justifyContent: 'flex-end' }}><Btn>不用</Btn><Btn pri icon="play">接着做</Btn></div>
            </A>
          )}
          {t < 10.4 && !asking && <A x={630} y={330} className="gs-btn gs-in"><Icon name="stop" size={10} />停止</A>}
        </App>
      );
    },
    tryIt: { sel: ['.composer'], path: 'chat', tip: '问一件要好几步的事，比如「按协议出一份壁厚计算书」。' },
  },
  {
    id: 'export', group: 'chat', title: '导出、反馈', dur: 14,
    beats: [
      { at: 0, cur: [560, 120], say: '回答下面一排导出：Word、PDF、PPT，有表格还能导出 Excel。' },
      { at: 1, cur: [190, 215] }, { at: 1.6, click: true },
      { at: 4.6, say: '答得不对点「没帮上」，选一下哪里不对，管理员会看，处理完首页提醒你。' },
      { at: 5.2, cur: [236, 252] }, { at: 5.8, click: true },
      { at: 7.4, cur: [261, 311] }, { at: 8, click: true },
      { at: 9.4, cur: [701, 311] }, { at: 10, click: true },
      { at: 12.6, cur: [560, 120] },
    ],
    Scene: ({ t }) => (
      <App>
        <User text={Q1} />
        <Concl />
        <Kv y={146} rows={[['设计温度', '250 ℃']]} />
        <A x={150} y={204} w={580} className="gs-row" style={{ gap: 5 }}>
          <Btn icon="file">导出 Word</Btn><Btn icon="file">PDF</Btn><Btn icon="file">PPT</Btn><Btn icon="copy">复制</Btn>
          {between(t, 1.6, 3.2) && <span className="gs-row gs-mute gs-in"><Comet s={9} />正在生成 Word…</span>}
          {t >= 3.2 && <span className="gs-row gs-in" style={{ color: OK }}><Icon name="check" size={11} />已下载 2L釜设计压力.docx</span>}
        </A>
        <A x={150} y={242} className="gs-row" style={{ gap: 4 }}>
          <span className="gs-tool"><Icon name="thumbUp" size={11} />有帮助</span>
          <span className={'gs-tool' + (t >= 5.8 ? ' on' : '')}><Icon name="thumbDown" size={11} />没帮上</span>
          {t >= 10 && <span className="gs-mute gs-in">已记下，管理员会看</span>}
        </A>
        {between(t, 5.9, 10.1) && (
          <A x={150} y={270} w={580} className="gs-card gs-in" style={{ padding: '8px 10px' }}>
            <b style={{ fontSize: 11 }}>哪里不对？</b>
            <div className="gs-row" style={{ gap: 5, marginTop: 5 }}>
              <span className="gs-pill">没找到资料</span><span className={'gs-pill' + (t >= 8 ? ' on' : '')}>找错了资料</span><span className="gs-pill">答错了</span><span className="gs-pill">不完整</span>
              <span style={{ marginLeft: 'auto' }}><Btn pri>发送</Btn></span>
            </div>
          </A>
        )}
      </App>
    ),
    tryIt: { sel: ['.export-bar', '.fb', '.composer'], path: 'chat', tip: '回答下面这一排就是导出；再往下是「有帮助 / 没帮上」。' },
  },
  {
    id: 'upload', group: 'drive', title: '上传资料、选谁能看', dur: 14,
    beats: [
      { at: 0, cur: [520, 200], say: '点「上传」选文件，或者把文件、整个文件夹直接拖进来。' },
      { at: 0.8, cur: [715, 30] }, { at: 1.4, click: true },
      { at: 2.8, say: '选「传上去后谁能查到」：默认本人和主管，也能选本部门、指定部门、全公司。' },
      { at: 3.6, cur: [300, 193] }, { at: 4.2, click: true },
      { at: 5.8, cur: [498, 277] }, { at: 6.4, click: true, say: '传上去先解析，再交给部门主管审核，通过后在助手里就能查到。' },
      { at: 12.6, cur: [520, 300] },
    ],
    Scene: ({ t }) => {
      const dlg = between(t, 1.5, 6.5);
      const after = t >= 6.5;
      const rows: Row[] = [
        ...(after ? [{ name: '滨化 250 mL 反应釜技术协议.pdf', ext: 'pdf', scope: '本部门', st: (t < 9 ? 'parse' : 'wait') as Row['st'] },
          { name: '2L 反应釜报价明细.xlsx', ext: 'xlsx', scope: '本部门', st: (t < 9.8 ? 'parse' : 'wait') as Row['st'] }] : []),
        { name: '万华 500 mL 高压釜技术协议 v3.docx', ext: 'docx', scope: '本部门', st: 'ok', v: 'v3' },
      ];
      return (
        <>
          <DriveTop />
          <FileRows rows={rows} />
          {dlg && (
            <A x={200} y={56} w={360} className="gs-card gs-dlg gs-in">
              <b>上传 2 个文件</b>
              <div className="gs-row gs-mute" style={{ gap: 6 }}><FileGlyph name="x.pdf" size={12} />滨化 250 mL 反应釜技术协议.pdf</div>
              <div className="gs-row gs-mute" style={{ gap: 6 }}><FileGlyph name="x.xlsx" size={12} />2L 反应釜报价明细.xlsx</div>
              <span className="gs-sec">传上去后谁能查到</span>
              {['本人和主管', '本部门', '指定部门', '全公司'].map((s, i) => {
                const on = t >= 4.2 ? i === 1 : i === 0;
                return <span key={s} className={'gs-radio' + (on ? ' on' : '')}><i />{s}</span>;
              })}
              <div className="gs-row" style={{ justifyContent: 'flex-end' }}><Btn>取消</Btn><Btn pri icon="upload">上传 2 个文件</Btn></div>
            </A>
          )}
        </>
      );
    },
    tryIt: { sel: ['.dv-b.pbtn'], path: 'drive', tip: '点这里上传，或把文件拖进下面的列表。' },
  },
  {
    id: 'progress', group: 'drive', title: '看审核进度、换新版本', dur: 14,
    beats: [
      { at: 0, cur: [600, 200], say: '状态一列：解析中 → 待审核 → 已入库；被驳回的下面写着原因。' },
      { at: 4.4, cur: [300, 132] }, { at: 5, click: true, say: '选中一份：内容改了点「换新版本」，原来的谁能看照旧，新版本再审一次。' },
      { at: 6.2, cur: [591, 30] }, { at: 6.8, click: true },
      { at: 9.2, cur: [658, 30] }, { at: 9.8, click: true, say: '删错了也不怕：删掉的在左边「最近删除」里留 30 天，点「找回」就回来了。' },
      { at: 13, cur: [520, 260] },
    ],
    Scene: ({ t }) => {
      const sel = between(t, 5, 9.9);
      const rows: Row[] = [
        { name: '滨化 250 mL 反应釜技术协议.pdf', ext: 'pdf', scope: '本部门', st: t < 1.6 ? 'parse' : t < 3.4 ? 'wait' : 'ok' },
        { name: '2L 反应釜报价明细.xlsx', ext: 'xlsx', scope: '本人和主管', st: t >= 6.9 ? 'new' : 'ok', v: t >= 6.9 ? 'v2' : 'v1', sel },
        ...(t < 9.9 ? [{ name: '尼龙 66 装置图（扫描件）.pdf', ext: 'pdf', scope: '本人和主管', st: 'no' as Row['st'] }] : []),
      ];
      return (
        <>
          <DriveTop sel={sel} />
          <FileRows rows={rows} />
          {t >= 9.9 && <Toast><Icon name="trash" size={11} />已删除，在「最近删除」里留 30 天 <span className="gs-link">撤销</span></Toast>}
        </>
      );
    },
    tryIt: { sel: ['.dv-list'], path: 'drive', tip: '状态一列看审核到哪了；选中一份能换新版本、删除。' },
  },
  {
    id: 'review', group: 'review', title: '主管：审核', dur: 13,
    beats: [
      { at: 0, cur: [600, 200], say: '部门主管在「审批」（资料夹里是左边「审核 · 资料」）看本部门同事传的资料：点一份，右边看原件。' },
      { at: 1, cur: [146, 74] }, { at: 1.6, click: true },
      { at: 4.6, say: '内容没问题点「通过」，就按上传人选的范围能查到；有问题点「驳回」写一句原因。' },
      { at: 6.4, cur: [715, 347] }, { at: 7, click: true },
      { at: 11.6, cur: [400, 300] },
    ],
    Scene: ({ t }) => (
      <>
        <A x={16} y={12} w={728} h={30} className="gs-row"><b style={{ fontSize: 13 }}>审批 · 资料</b><Tag>{t >= 7 ? 1 : 2} 份待审</Tag></A>
        <A x={16} y={50} w={260} className="gs-list">
          {[['滨化 250 mL 反应釜技术协议.pdf', '李娜 · 本部门'], ['2L 反应釜报价明细.xlsx', '孙磊 · 本人和主管']].map(([n, m], i) => (
            <div key={n} className={'gs-lr2' + (i === 0 && t >= 1.6 ? ' on' : '')}>
              <span className="gs-row"><FileGlyph name={n} size={13} /><b>{n}</b></span>
              <span className="gs-row gs-mute">{m} · {i === 0 && t >= 7 ? <><Dot c={OK} />已通过</> : <><Dot c={AMB} />待审核</>}</span>
            </div>
          ))}
        </A>
        {t >= 1.7 && (
          <A x={290} y={50} w={454} h={316} className="gs-card gs-in" style={{ display: 'flex', flexDirection: 'column' }}>
            <div className="gs-row" style={{ padding: '7px 10px', borderBottom: '1px solid #EEF0F3' }}><FileGlyph name="x.pdf" size={13} /><b>滨化 250 mL 反应釜技术协议.pdf</b><span className="gs-mute">李娜 · 12 页</span></div>
            <div style={{ flex: 1, background: '#F7F8FA', display: 'flex', justifyContent: 'center', padding: 10 }}>
              <div className="gs-paper"><b>技术协议</b>{[90, 80, 86, 60, 76, 70].map((w, i) => <i key={i} style={{ width: `${w}%` }} />)}</div>
            </div>
            <div className="gs-row" style={{ padding: '7px 10px', justifyContent: 'flex-end', borderTop: '1px solid #EEF0F3' }}>
              {t >= 7 ? <span className="gs-row gs-in" style={{ color: OK }}><Icon name="check" size={11} />已通过，按「本部门」能查到</span> : <><Btn>驳回</Btn><Btn pri>通过</Btn></>}
            </div>
          </A>
        )}
      </>
    ),
    tryIt: { sel: ['.app-nv[href="/approvals"]', '[data-guide="review"]'], path: 'approvals', tip: '部门主管在这里审本部门同事传的资料。' },
  },
  {
    id: 'project', group: 'project', title: '把对话放进项目', dur: 13,
    beats: [
      { at: 0, cur: [520, 150], say: '同一个客户、同一台设备的对话放进一个项目：项目里的资料和背景助手都知道。' },
      { at: 0.8, cur: [175, 355] }, { at: 1.4, click: true },
      { at: 3, cur: [255, 262] }, { at: 3.6, click: true },
      { at: 5, cur: [265, 214] }, { at: 5.6, click: true, say: '放进去以后，左边「项目」下面能找到这个对话；项目页里能传资料、关联台账。' },
      { at: 11.6, cur: [520, 200] },
    ],
    Scene: ({ t }) => (
      <App project={t >= 5.7}>
        <User text="滨化这台釜的密封怎么选？" />
        {t >= 5.7 && <A x={150} y={52} className="gs-chip gs-in"><i>项目</i>滨化 2L 釜</A>}
        {between(t, 1.5, 3.7) && <Pop x={150} y={160} w={210} on={4} rows={[['upload', '上传文件'], ['puzzle', '插件'], ['database', '资料范围', '全部资料'], ['layers', '放进项目', '现在不在项目里']]} />}
        {between(t, 3.7, 5.7) && <Pop x={150} y={170} w={230} on={1} rows={[['left', '放进项目'], ['', '滨化 2L 釜', '台账 HT-2024-031'], ['', '万华 500 mL 高压釜', '台账 HT-2023-112'], ['plus', '新建项目']]} />}
        <Composer />
      </App>
    ),
    tryIt: { sel: ['.pm-btn', '.composer'], path: 'chat', tip: '点「+」→「放进项目」。' },
  },
  {
    id: 'ledger', group: 'more', title: '查台账、案例', dur: 15,
    beats: [
      { at: 0, cur: [300, 329], say: '直接问台账：哪个客户、哪年、什么设备，出来的是表，点编号打开项目档案。' },
      { at: 2.8, cur: [707, 355] }, { at: 3.4, click: true },
      { at: 5.4, cur: [709, 96] }, { at: 6, click: true },
      { at: 8, say: '问故障：说报警码或现象，出来的是以前的故障案例，点一条看怎么处理的。' },
      { at: 13.6, cur: [600, 320] },
    ],
    Scene: ({ t }) => {
      const casesOn = t >= 8;
      return (
        <App>
          {t >= 3.4 && !casesOn && <User text="滨化 2024 年的项目" />}
          {between(t, 3.8, 8) && (
            <A x={150} y={52} w={580} className="gs-card gs-in">
              <div className="gs-row" style={{ padding: '6px 10px' }}><Icon name="table" size={12} /><b>项目台账</b><span className="gs-mute">本轮理解：客户 滨化 · 2024</span><span style={{ marginLeft: 'auto' }}><Tag>2 条</Tag></span></div>
              {[['HT-2024-031', '滨化', 'HT-R2L', '已交付'], ['HT-2024-058', '滨化', 'HT-R500', '进行中']].map((r) => (
                <div key={r[0]} className="gs-tr"><span className="gs-m" style={{ color: ACC }}>{r[0]}</span><span>{r[1]}</span><span className="gs-m">{r[2]}</span><span className="gs-row"><Dot c={r[3] === '已交付' ? OK : ACC} />{r[3]}</span><span className="gs-link">预览</span></div>
              ))}
            </A>
          )}
          {between(t, 6.1, 8) && (
            <A x={330} y={110} w={320} className="gs-card gs-in" style={{ padding: '8px 10px', boxShadow: '0 12px 28px -12px rgba(16,24,40,.3)' }}>
              <div className="gs-row"><span className="gs-m" style={{ color: ACC }}>HT-2024-031</span><b>滨化集团</b><span style={{ marginLeft: 'auto' }}><Btn pri>打开完整档案</Btn></span></div>
              <div className="gs-kv"><span>设备</span><b>HT-R2L 加氢反应釜</b></div><div className="gs-kv"><span>规格</span><b>2 L · 6.4 MPa</b></div>
            </A>
          )}
          {casesOn && <User text="E07 报警怎么处理" />}
          {t >= 9.6 && (
            <A x={150} y={52} w={580} className="gs-card gs-in">
              <div className="gs-row" style={{ padding: '6px 10px' }}><Icon name="wrench" size={12} /><b>故障案例</b><span className="gs-mute">检索词：E07 · 2 条</span></div>
              <div className="gs-tr"><span className="gs-m" style={{ color: ACC }}>CS-0412</span><span className="gs-mute">HT-R2L · E07 —</span><span style={{ gridColumn: 'span 2' }}>搅拌轴高速时异响</span><Tag>来自 售后部</Tag></div>
              <div className="gs-tr"><span className="gs-m" style={{ color: ACC }}>CS-0388</span><span className="gs-mute">HT-R500 · E07 —</span><span style={{ gridColumn: 'span 2' }}>温控表报警，热电偶松动</span><Tag>来自 售后部</Tag></div>
            </A>
          )}
          <Composer text={t < 3.4 ? typed('滨化 2024 年的项目', t, 0.6, 5) : t >= 8 && t < 9.4 ? typed('E07 报警怎么处理', t, 8, 8) : ''} />
        </App>
      );
    },
    tryIt: { sel: ['.app-nv[href="/projects"]', '.composer'], path: 'chat', tip: '在对话里直接问台账、问故障；顶上「项目」「案例」也能翻。' },
  },
];

export const GROUP_LABEL: Record<Group, string> = { chat: '对话', drive: '资料夹', review: '资料夹', project: '项目和其他', more: '项目和其他' };

// 助手工具生成的卡片：请你确认（选项）、计算结果（代码/输出/图）、化学品数据，以及回答下面的导出条。
import { useState } from 'react';
import { ApiError, download, postDownload } from '../../lib/api';
import type { AskQuestion, AskSpec, EvidenceCard, HazardChemCard, HazardProcessCard, ToolArtifact } from '../../lib/types';
import { EstimateCard, TableCard } from './DataCards';
import { FileGlyph, FileTile } from '../../components/FileTypeIcon';
import { BlockCard } from './blocks/BlockCard';
import { LitOfferCard, LitResultCard } from './LitCards';
import { SimCard } from './SimCard';
import { PptPages, Restyle } from './PptTemplates';
import { usePreview } from '../../components/code/preview';
import { Icon } from '../../components/Icons';
import { SiteIcon, hostOf } from '../../components/SiteIcon';

// ── 请你确认 ─────────────────────────────────────────
export function AskCard({ ask, active, onAnswer }: { ask: AskSpec; active: boolean; onAnswer: (text: string) => void }) {
  // 一张卡上可以有几个问题（助手把要问的一次问完）：每个问题各选各的，全选了才能确定；也可以不选，直接自己说
  const qs: AskQuestion[] = [ask, ...(ask.more ?? [])];
  const many = qs.length > 1;
  const [picked, setPicked] = useState<string[][]>(() => qs.map(() => []));
  const [own, setOwn] = useState('');
  const toggle = (qi: number, l: string) => setPicked((all) => all.map((p, i) => (i !== qi ? p
    : qs[qi].multiple ? (p.includes(l) ? p.filter((x) => x !== l) : [...p, l]) : [l])));
  const allPicked = picked.every((p) => p.length > 0);
  const answer = !many
    ? own.trim() || picked[0].join('、')
    : allPicked
      ? qs.map((q, i) => `${q.question}：${picked[i].join('、')}`).join('\n') + (own.trim() ? `\n补充：${own.trim()}` : '')
      : own.trim();
  return (
    <section className={'ask-card' + (active ? '' : ' done')} aria-label="需要你确认">
      <div className="ask-hd">
        <b>{many ? `需要你确认 ${qs.length} 件事` : '需要你确认'}</b>
        <span className="hint">{active ? '选好后接着做，前面查到的不会重来；其余没说清的按常规做法定' : '已回答'}</span>
      </div>
      {qs.map((q, qi) => (
        <fieldset key={qi} className="ask-one">
          <legend className="ask-q">
            {many && <span className="ask-n">{String(qi + 1).padStart(2, '0')}</span>}{q.question}
            <small>{q.multiple ? '可多选' : '单选'}</small>
          </legend>
          <div className="ask-opts" role={q.multiple ? 'group' : 'radiogroup'} aria-label={q.question}>
            {q.options.map((o) => {
              const on = picked[qi]?.includes(o.label) || (!active && ask.answered?.includes(o.label));
              return (
                <button key={o.label} type="button" className={'ask-opt' + (on ? ' on' : '')} disabled={!active}
                  role={q.multiple ? 'checkbox' : 'radio'} aria-checked={!!on} onClick={() => toggle(qi, o.label)}>
                  <span className={'ask-mark' + (q.multiple ? ' sq' : '')} aria-hidden="true">{on && <Icon name={q.multiple ? 'check' : 'dot'} size={q.multiple ? 11 : 12} stroke={2.6} />}</span>
                  <span className="ask-t"><b>{o.label}</b>{o.detail && <span>{o.detail}</span>}</span>
                </button>
              );
            })}
          </div>
        </fieldset>
      ))}
      {active ? (
        <form className="ask-ft" onSubmit={(e) => { e.preventDefault(); if (answer) onAnswer(answer); }}>
          <label className="ask-own">补充说明
            <input className="inp" placeholder={many ? '可选；都不是的话直接写在这里' : '都不是的话直接写在这里'} value={own} onChange={(e) => setOwn(e.target.value)} />
          </label>
          <button type="button" className="gbtn" onClick={() => onAnswer('按常规做法定，直接开始，不合适的地方在回答里说明。')}>按常规做法定，直接开始</button>
          <button type="submit" className="pbtn" disabled={!answer}>{many && !allPicked && !own.trim() ? `还有 ${picked.filter((p) => p.length === 0).length} 个没选` : '确认并继续'}</button>
        </form>
      ) : ask.answered && <div className="ask-answered hint">你的回答：{ask.answered}</div>}
    </section>
  );
}

// ── 计算过程 ─────────────────────────────────────────
// 助手在隔离环境里跑的代码：一轮回答里不管跑了几段，都收成一张卡，默认只露一行（跑了几段、有没有出错改好）。
// 代码、打印的中间输出、报错原文点「看代码」才展开；算出来的图是结果，一直显示。结果数字助手会写进回答。
type CalcRun = Extract<ToolArtifact, { kind: 'calc' }>;

function CalcGroup({ runs: given }: { runs: CalcRun[] }) {
  const [open, setOpen] = useState(false);
  // 系统自动改代码前出错的那几次也摊开成一次次（排在改好的那次前面），只在展开时看得到
  const runs = given.flatMap((r): CalcRun[] => [
    ...(r.attempts ?? []).map((t): CalcRun => ({ kind: 'calc', code: t.code, stdout: '', error: t.error, images: [], seconds: t.seconds })),
    r,
  ]);
  const failed = runs.filter((r) => r.error).length;
  const lastFailed = !!runs[runs.length - 1].error;
  const seconds = runs.reduce((n, r) => n + r.seconds, 0);
  const images = runs.flatMap((r) => r.images);
  const status = failed === 0 ? '运行成功' : lastFailed ? '最后一次没跑通' : `出错 ${failed} 次，已改好重跑`;
  return (
    <section className={'tool-card calc-group' + (open ? ' open' : '')}>
      <div className="tool-card-hd">
        <span className="tool-ic calc" aria-hidden="true">算</span>
        <b>计算过程</b>
        <span className="hint">Python{given.length > 1 ? ` · ${given.length} 段代码` : ''} · {seconds.toFixed(1)} 秒 · {status}</span>
        <button type="button" className="tool-link" aria-expanded={open} onClick={() => setOpen(!open)}>{open ? '收起' : '看代码'}<Icon name={open ? 'chevUp' : 'down'} size={12} className="gi" /></button>
      </div>
      {open && runs.map((r, i) => (
        <div key={i} className="calc-run">
          {runs.length > 1 && <div className="calc-run-hd">第 {i + 1} 次 · {r.seconds.toFixed(1)} 秒 · {r.error ? '出错' : '跑通'}</div>}
          <pre className="tool-code">{r.code}</pre>
          {(r.stdout || r.error) && (
            <div className="tool-card-body">
              {r.stdout && <pre className="tool-out">{r.stdout}</pre>}
              {r.error && <pre className="tool-out err">{r.error}</pre>}
            </div>
          )}
        </div>
      ))}
      {images.length > 0 && (
        <div className="tool-card-body">
          {images.map((src, i) => <img key={i} className="tool-img" src={src} alt={`计算生成的图 ${i + 1}`} />)}
        </div>
      )}
    </section>
  );
}

// ── 化学品数据 ───────────────────────────────────────
function ChemCard({ a }: { a: Extract<ToolArtifact, { kind: 'chem' }> }) {
  const props = Object.entries(a.props);
  return (
    <section className="tool-card">
      <div className="tool-card-hd">
        <span className="tool-ic chem" aria-hidden="true">化</span>
        <b>{a.title}{a.cas ? ` · CAS ${a.cas}` : ''}</b>
        {a.hazchem === true && <span className="tool-flag bad">列入《危险化学品目录》</span>}
        {a.hazchem === false && <span className="tool-flag">未列入本地危化品目录</span>}
        <a className="tool-link" href={a.url} target="_blank" rel="noopener noreferrer">PubChem<Icon name="external" size={12} className="gi" /></a>
      </div>
      <div className="chem-grid">
        {a.formula && <div><span>分子式</span><b>{a.formula}{a.weight ? ` · ${a.weight}` : ''}</b></div>}
        {props.slice(0, 7).map(([k, v]) => <div key={k}><span>{k}</span><b title={v.join('；')}>{v[0]}</b></div>)}
      </div>
      {a.hazards.length > 0 && (
        <div className="chem-ghs">{a.hazards.map((h) => <span key={h}>{h}</span>)}</div>
      )}
      <div className="hint" style={{ padding: '0 16px 10px' }}>来自 PubChem 公开数据库（英文原文），用于选型参考前请核实。</div>
    </section>
  );
}

// ── 国家目录：重点监管危险化工工艺、危化品 ─────────────────
/** 危险性类别的颜色：燃爆类红、毒性腐蚀类橙、其余灰。只是看着醒目，不代表分级。 */
const hzTone = (c: string) => (/爆炸|易燃|自燃|氧化性|自反应|有机过氧化物|遇水放出/.test(c) ? 'r' : /毒性|腐蚀|致癌|致突变|生殖|致敏|吸入危害/.test(c) ? 'o' : 'g');

function HzProcess({ p }: { p: HazardProcessCard }) {
  const [more, setMore] = useState(false);
  return (
    <div className="hz-proc">
      <div className="hz-proc-hd">
        <b>重点监管危险化工工艺 · {p.name}</b><span className="ref-chip">{p.n}</span>
        <span className="hint">{p.reactionType} · 重点监控单元：{p.monitorUnits}</span>
      </div>
      <dl className="hz-kv">
        <dt>重点监控工艺参数</dt><dd>{p.params}</dd>
        <dt>安全控制的基本要求</dt><dd>{p.requirements}</dd>
        <dt>宜采用的控制方式</dt><dd>{p.controls}</dd>
        {more && <><dt>工艺危险特点</dt><dd>{p.hazards}</dd><dt>典型工艺</dt><dd>{p.typical}</dd></>}
      </dl>
      <div className="hz-foot">
        <button type="button" className="hm-link" onClick={() => setMore(!more)}>{more ? '收起' : '看危险特点、典型工艺'}</button>
        <span className="hint">来源：{p.source}{p.edited ? '（公司在后台补充过）' : '（原文）'}</span>
      </div>
    </div>
  );
}

function HzChem({ c }: { c: HazardChemCard }) {
  if (!c.found) {
    return (
      <div className="hz-chem miss">
        <b>{c.query}</b><span className="hint">《危险化学品目录》里没有这个名称{c.suggest?.length ? `；名字相近的：${c.suggest.join('、')}` : ''}</span>
      </div>
    );
  }
  return (
    <div className="hz-chem">
      <b title={c.aliases ? `别名：${c.aliases}` : undefined}>{c.name}{c.query !== c.name && <span className="hint">（{c.query}）</span>}</b>
      {c.n != null && <span className="ref-chip">{c.n}</span>}
      <span className="hz-tags">
        {c.listed ? <span className="hz r">危险化学品{c.seq ? ` · 第 ${c.seq} 号` : ''}</span> : <span className="hz g">不在危化品目录</span>}
        {c.toxic && <span className="hz r">剧毒</span>}
        {c.controlled?.map((x) => <span key={x} className="hz o">{x}</span>)}
        {c.classes?.map((x, i) => <span key={i} className={'hz ' + hzTone(x)}>{x}</span>)}
      </span>
      {c.cas && <span className="hint hz-cas">CAS {c.cas}</span>}
      {!!c.variants?.length && <span className="hint hz-var">{c.variants.map((v) => `${v.name}：${v.classes || '—'}`).join('；')}</span>}
      {c.note && <span className="hint hz-var">{c.note}</span>}
    </div>
  );
}

function HazardCard({ a }: { a: Extract<ToolArtifact, { kind: 'hazard' }> }) {
  return (
    <section className="tool-card">
      <div className="tool-card-hd">
        <span className="tool-ic hz" aria-hidden="true"><Icon name="shield" size={15} /></span>
        <b>国家目录</b>
        <span className="hint">本地数据：重点监管危险化工工艺、危险化学品目录（2015 版）及分类信息表、易制爆、易制毒</span>
      </div>
      <div className="tool-card-body">
        {a.processes.map((p) => <HzProcess key={p.no} p={p} />)}
        {a.chemicals.length > 0 && <div className="hz-chems">{a.chemicals.map((c) => <HzChem key={c.query} c={c} />)}</div>}
      </div>
    </section>
  );
}

// ── 已记住 / 已删掉（长期记忆）───────────────────────
function MemoryPill({ a }: { a: Extract<ToolArtifact, { kind: 'memory' }> }) {
  return (
    <div className="mem-pill">
      {a.saved.map((t) => <span key={'s' + t}><b>已记住</b>{t}</span>)}
      {a.removed.map((t) => <span key={'r' + t} className="rm"><b>已删掉</b>{t}</span>)}
      <a href="/profile#memory">管理我的记忆</a>
    </div>
  );
}

// ── 询价缺项单 ───────────────────────────────────────
const STATUS: Record<string, [string, string]> = { known: ['已知', 'known'], must: ['必须问', 'must'], should: ['建议问', 'should'] };

function formMarkdown(a: Extract<ToolArtifact, { kind: 'form' }>, vals: Record<string, string>) {
  const lines = [`# ${a.title}`, ''];
  for (const g of a.groups) {
    lines.push(`## ${g.name}`, '', '| 项目 | 内容 | 状态 | 为什么要问 |', '| --- | --- | --- | --- |');
    for (const it of g.items) {
      const k = `${g.name}/${it.field}`;
      lines.push(`| ${it.field} | ${(vals[k] ?? (it.status === 'known' ? it.value : '')).replace(/\|/g, '/')} | ${STATUS[it.status][0]} | ${it.why.replace(/\|/g, '/')} |`);
    }
    lines.push('');
  }
  return lines.join('\n');
}

function FormCard({ a, onSend }: { a: Extract<ToolArtifact, { kind: 'form' }>; onSend?: (text: string) => void }) {
  const [vals, setVals] = useState<Record<string, string>>({});
  const [msg, setMsg] = useState<string | null>(null);
  const filled = Object.values(vals).filter((v) => v.trim()).length;
  const all = a.groups.flatMap((g) => g.items.map((it) => ({ g: g.name, it })));
  const must = all.filter((x) => x.it.status === 'must');
  const mustLeft = must.filter((x) => !vals[`${x.g}/${x.it.field}`]?.trim()).length;
  const send = () => {
    const parts: string[] = [];
    for (const g of a.groups) for (const it of g.items) {
      const v = vals[`${g.name}/${it.field}`]?.trim();
      if (v) parts.push(`${it.field}：${v}`);
    }
    if (parts.length && onSend) onSend(`缺项单补充的信息——${parts.join('；')}。请按这些接着选型。`);
  };
  const word = async () => {
    setMsg(null);
    try { await postDownload('/api/export/docx', { title: a.title, markdown: formMarkdown(a, vals), sources: [] }, `${a.title}.docx`); }
    catch (err) { setMsg(err instanceof ApiError ? err.message : '导出失败'); }
  };
  const excel = async () => {
    const XLSX = await import('xlsx');
    const rows = [['分组', '项目', '内容', '状态', '为什么要问']];
    for (const g of a.groups) for (const it of g.items)
      rows.push([g.name, it.field, vals[`${g.name}/${it.field}`] ?? (it.status === 'known' ? it.value : ''), STATUS[it.status][0], it.why]);
    const wb = XLSX.utils.book_new();
    XLSX.utils.book_append_sheet(wb, XLSX.utils.aoa_to_sheet(rows), '缺项单');
    XLSX.writeFile(wb, `${a.title}.xlsx`);
  };
  let no = 0;
  return (
    <section className="form-card">
      <div className="form-hd">
        <div className="form-ttl">
          <b>{a.title.includes('缺项单') ? a.title : `询价缺项单 · ${a.title}`}</b>
          <span className="hint">发给客户确认后，按已填的接着选型和报价</span>
        </div>
        <div className="form-kpi">
          <span><small>已知</small><b>{a.known}</b></span>
          <span><small>待确认</small><b>{a.missing}</b></span>
          {must.length > 0 && <span><small>其中必须</small><b className="must">{must.length}</b></span>}
          <span><small>已填写</small><b className="ok">{filled}</b></span>
        </div>
      </div>
      <div className="form-legend">
        <span><i className="must" />必须确认：缺了没法选型报价</span>
        <span><i className="should" />建议确认：影响价格和配置</span>
        <span><Icon name="check" size={11} stroke={3} style={{ color: '#1c6b45' }} />已知或按常规定</span>
      </div>
      <div className="form-scroll">
        <table className="form-t">
          <colgroup><col style={{ width: 52 }} /><col style={{ width: 200 }} /><col /><col style={{ width: 220 }} /></colgroup>
          <thead><tr><th>序号</th><th>项目</th><th>客户答复 / 已知内容</th><th>为什么要问</th></tr></thead>
          {a.groups.map((g) => (
            <tbody key={g.name}>
              <tr className="form-g"><td colSpan={4}>{g.name}<span>{g.items.length} 项</span></td></tr>
              {g.items.map((it) => {
                const k = `${g.name}/${it.field}`;
                no += 1;
                return (
                  <tr key={k}>
                    <td className="no">{String(no).padStart(2, '0')}</td>
                    <td><span className="form-f"><i className={it.status} aria-hidden="true" /><label htmlFor={'f-' + k}>{it.field}</label></span></td>
                    <td>
                      {it.status === 'known'
                        ? <span className="form-v"><Icon name="check" size={12} stroke={3} style={{ color: '#1c6b45' }} />{it.value}</span>
                        : <input id={'f-' + k} className={'form-inp' + (vals[k]?.trim() ? ' has' : '')} placeholder={it.value || '客户答复后填写'} value={vals[k] ?? ''}
                            aria-label={`${it.field}（${STATUS[it.status][0]}）`} onChange={(e) => setVals({ ...vals, [k]: e.target.value })} />}
                    </td>
                    <td className="why">{it.why}</td>
                  </tr>
                );
              })}
            </tbody>
          ))}
        </table>
      </div>
      <div className="form-ft">
        <span className="hint">{msg ?? (filled === 0 ? '客户答复后填在表里，或导出发给客户' : `已填 ${filled} 项${must.length > 0 ? ` · 必须确认的还差 ${mustLeft} 项` : ''}`)}</span>
        <button type="button" className="gbtn" onClick={() => void word()}><FileGlyph name="x.docx" />导出 Word 发给客户</button>
        <button type="button" className="gbtn" onClick={() => void excel()}><FileGlyph name="x.xlsx" />导出 Excel</button>
        {onSend && <button type="button" className="pbtn" disabled={filled === 0} onClick={send}>按已填的接着选型{filled ? `（${filled} 项）` : ''}</button>}
      </div>
    </section>
  );
}

// ── 专利 / 论文 ──────────────────────────────────────
function LitCard({ a }: { a: Extract<ToolArtifact, { kind: 'lit' }> }) {
  const [open, setOpen] = useState<number | null>(null);
  return (
    <section className="tool-card">
      <div className="tool-card-hd">
        <span className="tool-ic lit" aria-hidden="true">献</span>
        <b>文献检索</b>
        <span className="hint">「{a.query}」 · 专利 {a.patents} · 论文 {a.papers}</span>
      </div>
      {a.notes.length > 0 && <div className="hint" style={{ padding: '8px 16px 0' }}>{a.notes.join('；')}</div>}
      <div className="lit-list">
        {a.items.map((it) => (
          <div key={it.n} className="lit-row">
            <span className="refs-n">{it.n}</span>
            <div style={{ minWidth: 0, display: 'flex', flexDirection: 'column', gap: 3 }}>
              <span><span className={'lit-kind' + (it.kind === '专利' ? ' pat' : '')}>{it.kind}</span>
                <a href={it.url} target="_blank" rel="noopener noreferrer" className="lit-t">{it.title}</a></span>
              <span className="hint">{it.meta}{it.fullText && <> · <a className="lit-ft" href={it.fullText} target="_blank" rel="noopener noreferrer">开放全文<Icon name="external" size={12} className="gi" /></a></>}</span>
              {it.abstract && (open === it.n
                ? <span className="lit-abs">{it.abstract}</span>
                : <button type="button" className="tool-link" style={{ marginLeft: 0, alignSelf: 'flex-start' }} onClick={() => setOpen(it.n)}>看摘要<Icon name="down" size={12} className="gi" /></button>)}
            </div>
          </div>
        ))}
      </div>
      <div className="hint" style={{ padding: '0 16px 10px' }}>来自 OpenAlex 和欧洲专利局公开数据，引用前请打开原文核实。</div>
    </section>
  );
}

// ── 看图 / 识别文字 ──────────────────────────────────
function ImageCard({ a }: { a: Extract<ToolArtifact, { kind: 'image' }> }) {
  return (
    <section className="tool-card">
      <div className="tool-card-hd">
        <span className="tool-ic img" aria-hidden="true">图</span>
        <b>{a.file}</b>
        <span className="hint">看图：{a.question}</span>
      </div>
      <div className="img-body">
        {a.thumb && <img src={a.thumb} alt={a.file} className="img-thumb" />}
        <div className="tool-out" style={{ fontFamily: 'inherit' }}>{a.answer}</div>
      </div>
      <div className="hint" style={{ padding: '0 16px 10px' }}>模型看图得出，位号和数字请对照原图。</div>
    </section>
  );
}

function OcrCard({ a }: { a: Extract<ToolArtifact, { kind: 'ocr' }> }) {
  const [msg, setMsg] = useState<string | null>(null);
  const copy = async () => { try { await navigator.clipboard.writeText(a.text); setMsg('已复制'); } catch { setMsg('复制失败'); } };
  return (
    <section className="tool-card">
      <div className="tool-card-hd">
        <span className="tool-ic img" aria-hidden="true">字</span>
        <b>识别出的文字 · {a.file}</b>
        <button type="button" className="tool-link" onClick={() => void copy()}>{msg ?? '复制全部'}</button>
      </div>
      <pre className="tool-out" style={{ padding: '12px 16px', fontFamily: 'inherit' }}>{a.text}</pre>
      <div className="hint" style={{ padding: '0 16px 10px' }}>{a.note}</div>
    </section>
  );
}

// ── 生成的文件（整份翻译）───────────────────────────
/** 助手读过的网页：点开在右侧看。 */
function WebPageCard({ a }: { a: Extract<ToolArtifact, { kind: 'webpage' }> }) {
  const open = usePreview();
  return (
    <section className="tool-card file-card">
      <span className="site-box" aria-hidden="true"><SiteIcon host={a.host || hostOf(a.url)} size={18} /></span>
      <span style={{ minWidth: 0, display: 'flex', flexDirection: 'column', gap: 2 }}>
        <b>{a.title}</b><span className="hint">{a.host} · 已读，用了 {a.pieces} 段</span>
      </span>
      <button type="button" className="pbtn" style={{ marginLeft: 'auto' }}
        onClick={() => (open ? open({ kind: 'web', url: a.url, title: a.title }) : window.open(a.url, '_blank', 'noopener,noreferrer'))}>
        {open ? '在右侧打开' : '打开网页'}
      </button>
    </section>
  );
}

function FileCard({ a, onSend }: { a: Extract<ToolArtifact, { kind: 'file' }>; onSend?: (text: string) => void }) {
  const [msg, setMsg] = useState<string | null>(null);
  const open = usePreview();
  const ext = (a.title.split('.').pop() ?? '').toUpperCase().slice(0, 4) || 'DOCX';
  // CAD 文件（DXF、STEP）浏览器里看不了，只给下载
  const canPreview = !!open && !['DXF', 'STEP', 'STP'].includes(ext);
  if (a.pages?.length || a.template) return <PptFileCard a={a} onSend={onSend} />;
  return (
    <section className="tool-card file-card">
      <FileTile name={a.title} />
      <span style={{ minWidth: 0, display: 'flex', flexDirection: 'column', gap: 2 }}>
        <b>{a.title}</b>
        <span className="hint">{a.ok && !msg && <Icon name="check" size={12} stroke={2.4} style={{ verticalAlign: '-2px', marginRight: 3, color: '#1c6b45' }} />}{msg ?? a.detail}</span>
      </span>
      {canPreview && <button type="button" className="gbtn" style={{ marginLeft: 'auto' }} onClick={() => open!({ kind: 'file', src: a.url, fileName: a.title })}>预览</button>}
      <button type="button" className="pbtn" style={canPreview ? undefined : { marginLeft: 'auto' }}
        onClick={() => void download(a.url, a.title).catch((e) => setMsg(e instanceof ApiError ? e.message : '下载失败'))}>下载</button>
    </section>
  );
}

/** 按模板做的 PPT：一排每页的图、检查结果、用的模板、换个风格。 */
function PptFileCard({ a, onSend }: { a: Extract<ToolArtifact, { kind: 'file' }>; onSend?: (text: string) => void }) {
  const [msg, setMsg] = useState<string | null>(null);
  return (
    <section className="tool-card file-card ppt-card">
      <div className="ppt-card-hd">
        <FileTile name={a.title.toLowerCase().endsWith('.pptx') ? a.title : 'x.pptx'} />
        <span style={{ minWidth: 0, display: 'flex', flexDirection: 'column', gap: 2 }}>
          <b>{a.title}</b>
          <span className="hint">{msg ?? a.detail}{a.template?.license ? `（${a.template.license}）` : ''}</span>
        </span>
        <span className="ppt-card-act">
          {onSend && <Restyle current={a.template} fileName={a.title} onSend={onSend} />}
          <button type="button" className="pbtn" onClick={() => void download(a.url, a.title).catch((e) => setMsg(e instanceof ApiError ? e.message : '下载失败'))}>下载</button>
        </span>
      </div>
      {!!a.pages?.length && <PptPages pages={a.pages} title={a.title} />}
      {!!a.checks?.length && (
        <div className={'ppt-checks' + (a.checks.some((c) => c.includes('放不下')) ? ' warn' : '')}>
          <Icon name={a.checks.some((c) => c.includes('放不下')) ? 'warn' : 'check'} size={13} stroke={2.2} />
          <span>检查过：{a.checks.join(' · ')}</span>
        </div>
      )}
    </section>
  );
}

export function ArtifactCards({ items, onSend, messageId }: { items: ToolArtifact[]; onSend?: (text: string) => void; messageId?: string }) {
  // 跑的几段代码并成一张「计算过程」，放在第一段的位置
  const calcs = items.filter((a): a is CalcRun => a.kind === 'calc');
  const firstCalc = items.findIndex((a) => a.kind === 'calc');
  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 10, margin: '4px 0 12px' }}>
      {items.map((a, i) => {
        switch (a.kind) {
          case 'calc': return i === firstCalc ? <CalcGroup key={i} runs={calcs} /> : null;
          case 'chem': return <ChemCard key={i} a={a} />;
          case 'hazard': return <HazardCard key={i} a={a} />;
          case 'sim': return <SimCard key={i} a={a} />;
          case 'memory': return <MemoryPill key={i} a={a} />;
          case 'form': return <FormCard key={i} a={a} onSend={onSend} />;
          case 'lit': return <LitCard key={i} a={a} />;
          case 'image': return <ImageCard key={i} a={a} />;
          case 'ocr': return <OcrCard key={i} a={a} />;
          case 'file': return <FileCard key={i} a={a} onSend={onSend} />;
          case 'estimate': return <EstimateCard key={i} a={a} />;
          case 'table': return <TableCard key={i} a={a} />;
          case 'block': return <BlockCard key={i} a={a} />;
          case 'webpage': return <WebPageCard key={i} a={a} />;
          case 'lit_offer': return <LitOfferCard key={i} a={a} messageId={messageId} />;
          case 'lit_result': return <LitResultCard key={i} a={a} />;
          default: return null;
        }
      })}
    </div>
  );
}

// ── 导出 ─────────────────────────────────────────────
/** 回答里的 Markdown 表格 → 二维数组。 */
function tablesOf(md: string): string[][][] {
  const lines = md.split('\n');
  const out: string[][][] = [];
  for (let i = 0; i < lines.length; i++) {
    if (!lines[i].trim().startsWith('|') || !/^\s*\|?\s*:?-{2,}/.test(lines[i + 1] ?? '')) continue;
    const rows: string[][] = [];
    const cells = (l: string) => l.trim().replace(/^\||\|$/g, '').split('|').map((c) => c.trim().replace(/\*\*/g, '').replace(/\[(\d+)\]/g, '[$1]'));
    rows.push(cells(lines[i]));
    i += 2;
    while (i < lines.length && lines[i].trim().startsWith('|')) rows.push(cells(lines[i++]));
    out.push(rows);
  }
  return out;
}

export function ExportBar({ text, title, sources }: { text: string; title: string; sources: EvidenceCard[] }) {
  const [msg, setMsg] = useState<string | null>(null);
  const tables = tablesOf(text);
  const srcLines = sources.map((c) => `[${c.n}] ${c.title}${c.pageNo != null ? ` 第 ${c.pageNo} 页` : ''}${c.url ? ` ${c.url}` : ''}`);
  const word = async () => {
    setMsg(null);
    try { await postDownload('/api/export/docx', { title, markdown: text, sources: srcLines }, `${title}.docx`); }
    catch (err) { setMsg(err instanceof ApiError ? err.message : '导出失败'); }
  };
  const excel = async () => {
    const XLSX = await import('xlsx');
    const wb = XLSX.utils.book_new();
    tables.forEach((t, i) => XLSX.utils.book_append_sheet(wb, XLSX.utils.aoa_to_sheet(t), `表${i + 1}`));
    if (srcLines.length) XLSX.utils.book_append_sheet(wb, XLSX.utils.aoa_to_sheet([['参考资料'], ...srcLines.map((s) => [s])]), '参考资料');
    XLSX.writeFile(wb, `${title}.xlsx`);
  };
  const copy = async () => { try { await navigator.clipboard.writeText(text); setMsg('已复制'); } catch { setMsg('复制失败，请手动选中复制'); } };
  const pdf = async () => {
    setMsg('正在生成 PDF…');
    try { await postDownload('/api/export/pdf', { title, markdown: text, sources: srcLines }, `${title}.pdf`); setMsg(null); }
    catch (err) { setMsg(err instanceof ApiError ? err.message : '导出失败'); }
  };
  const ppt = async () => {
    const { buildPpt } = await import('./pptExport');
    await buildPpt(title, text, srcLines);
  };
  return (
    <div className="export-bar">
      <button type="button" onClick={() => void word()}><FileGlyph name="x.docx" />导出 Word</button>
      <button type="button" onClick={() => void pdf()}><FileGlyph name="x.pdf" />PDF</button>
      <button type="button" onClick={() => void ppt()}><FileGlyph name="x.pptx" />PPT</button>
      {tables.length > 0 && <button type="button" onClick={() => void excel()}><FileGlyph name="x.xlsx" />导出 Excel（{tables.length} 个表）</button>}
      <button type="button" onClick={() => void copy()}>复制</button>
      {msg && <span className="hint">{msg}</span>}
    </div>
  );
}

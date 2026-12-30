// 助手工具生成的卡片：请你确认（选项）、计算结果（代码/输出/图）、化学品数据，以及回答下面的导出条。
import { Component, useState } from 'react';
import type { ReactNode } from 'react';
import { ApiError, download, postDownload } from '../../lib/api';
import type { AskQuestion, AskSpec, HazardChemCard, HazardProcessCard, ToolArtifact } from '../../lib/types';
import { EstimateCard, TableCard } from './DataCards';
import { FileGlyph, FileTile } from '../../components/FileTypeIcon';
import { BlockCard, blockMeta } from './blocks/BlockCard';
import { LitOfferCard, LitResultCard } from './LitCards';
import { SimCard } from './SimCard';
import { PptPages, Restyle } from './PptTemplates';
import { PPT_TEMPLATE_PICK } from './pptUtil';
import { isModelFile, usePreview } from '../../components/code/preview';
import { Icon } from '../../components/Icons';
import { Btn, FootNote, KvList, ResultCard, Tag } from '../../components/Kit';
import type { Tone } from '../../components/Kit';
import { SiteIcon, hostOf } from '../../components/SiteIcon';
import { AuthImage } from '../../components/Common';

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
        <Icon name="help" size={15} className="ask-ic" />
        <b>{active ? (many ? `需要你确认 ${qs.length} 件事` : '需要你确认') : '已回答'}</b>
        {active && <span className="hint">选好后接着做，前面查到的不会重来；其余没说清的按常规做法定</span>}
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
          <Btn onClick={() => onAnswer('按常规做法定，直接开始，不合适的地方在回答里说明。')}>按常规做法定，直接开始</Btn>
          <Btn type="submit" kind="pri" disabled={!answer}>{many && !allPicked && !own.trim() ? `还有 ${picked.filter((p) => p.length === 0).length} 个没选` : '确认并继续'}</Btn>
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
    <ResultCard className="calc-group" icon="code" title="计算过程" error={lastFailed} flush
      sub={<>Python{given.length > 1 ? ` · ${given.length} 段代码` : ''} · <span className="m">{seconds.toFixed(1)} s</span> · {status}</>}
      right={<Btn kind="text" aria-expanded={open} iconRight={open ? 'chevUp' : 'down'} onClick={() => setOpen(!open)}>{open ? '收起' : '看代码'}</Btn>}>
      {(open || images.length > 0) && <>
        {open && runs.map((r, i) => (
          <div key={i} className="calc-run">
            {runs.length > 1 && <div className="calc-run-hd">第 {i + 1} 次 · <span className="m">{r.seconds.toFixed(1)} s</span> · <span className={r.error ? 'run-bad' : 'run-ok'}>{r.error ? '出错' : '跑通'}</span></div>}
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
      </>}
    </ResultCard>
  );
}

// ── 化学品数据 ───────────────────────────────────────
function ChemCard({ a }: { a: Extract<ToolArtifact, { kind: 'chem' }> }) {
  const props = Object.entries(a.props);
  return (
    <ResultCard icon="flask" title={a.title} sub={a.cas ? <>CAS <span className="m">{a.cas}</span></> : undefined}
      foot={<FootNote>来自 PubChem 公开数据库（英文原文），用于选型参考前请核实。</FootNote>}>
      <div className="rc-tags">
        {a.hazchem === true && <Tag kind="err">列入《危险化学品目录》</Tag>}
        {a.hazchem === false && <Tag>未列入本地危化品目录</Tag>}
        <a className="kb kb-text kb-sm" href={a.url} target="_blank" rel="noopener noreferrer">PubChem<Icon name="external" size={12} /></a>
      </div>
      <KvList items={[
        ...(a.formula ? [{ name: '分子式', value: <>{a.formula}{a.weight ? ` · ${a.weight}` : ''}</> }] : []),
        ...props.slice(0, 7).map(([k, v]) => ({ name: k, value: <span title={v.join('；')}>{v[0]}</span> })),
      ]} />
      {a.hazards.length > 0 && (
        <div className="chem-ghs">{a.hazards.map((h) => <Tag key={h}>{h}</Tag>)}</div>
      )}
    </ResultCard>
  );
}

// ── 国家目录：重点监管危险化工工艺、危化品 ─────────────────
/** 危险性类别的颜色：燃爆类红、毒性腐蚀类橙、其余灰。只是看着醒目，不代表分级。 */
const hzTone = (c: string): Tone => (/爆炸|易燃|自燃|氧化性|自反应|有机过氧化物|遇水放出/.test(c) ? 'err' : /毒性|腐蚀|致癌|致突变|生殖|致敏|吸入危害/.test(c) ? 'warn' : 'mute');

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
        <Btn kind="text" iconRight={more ? 'chevUp' : 'down'} onClick={() => setMore(!more)}>{more ? '收起' : '看危险特点、典型工艺'}</Btn>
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
        {c.listed ? <Tag kind="err">危险化学品{c.seq ? ` · 第 ${c.seq} 号` : ''}</Tag> : <Tag>不在危化品目录</Tag>}
        {c.toxic && <Tag kind="err">剧毒</Tag>}
        {c.controlled?.map((x) => <Tag key={x} kind="warn">{x}</Tag>)}
        {c.classes?.map((x, i) => <Tag key={i} kind={hzTone(x)}>{x}</Tag>)}
      </span>
      {c.cas && <span className="hint hz-cas">CAS {c.cas}</span>}
      {!!c.variants?.length && <span className="hint hz-var">{c.variants.map((v) => `${v.name}：${v.classes || '—'}`).join('；')}</span>}
      {c.note && <span className="hint hz-var">{c.note}</span>}
    </div>
  );
}

function HazardCard({ a }: { a: Extract<ToolArtifact, { kind: 'hazard' }> }) {
  return (
    <ResultCard icon="shield" title="国家目录" sub="本地数据：重点监管危险化工工艺、危险化学品目录（2015 版）及分类信息表、易制爆、易制毒">
      <div className="hz-body">
        {a.processes.map((p) => <HzProcess key={p.no} p={p} />)}
        {a.chemicals.length > 0 && <div className="hz-chems">{a.chemicals.map((c) => <HzChem key={c.query} c={c} />)}</div>}
      </div>
    </ResultCard>
  );
}

// ── 已记住 / 已删掉（长期记忆）───────────────────────
function MemoryPill({ a }: { a: Extract<ToolArtifact, { kind: 'memory' }> }) {
  return (
    <div className="mem-pill">
      <Icon name="mark" size={13} className="mem-ic" />
      {a.saved.map((t) => <span key={'s' + t}>已记住：<b>{t}</b></span>)}
      {a.removed.map((t) => <span key={'r' + t} className="rm">已删掉：<s>{t}</s></span>)}
      <a href="/profile#memory" className="kb kb-text kb-sm">管理我的记忆<Icon name="right" size={12} /></a>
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
    <ResultCard className="form-card" icon="checks" title={a.title.includes('缺项单') ? a.title : '询价缺项单'}
      sub={a.title.includes('缺项单') ? '发给客户确认后，按已填的接着选型和报价' : a.title} flush
      foot={<>
        <FootNote>{msg ?? (filled === 0 ? '客户答复后填在表里，或导出发给客户' : `已填 ${filled} 项${must.length > 0 ? ` · 必须确认的还差 ${mustLeft} 项` : ''}`)}</FootNote>
        <Btn icon={<FileGlyph name="x.xlsx" />} onClick={() => void excel()}>导出 Excel</Btn>
        <Btn icon={<FileGlyph name="x.docx" />} onClick={() => void word()}>导出 Word 发给客户</Btn>
        {onSend && <Btn kind="pri" disabled={filled === 0} onClick={send}>按已填的接着选型{filled ? `（${filled} 项）` : ''}</Btn>}
      </>}>
      <KvList items={[
        { name: '已知', value: a.known, unit: '项' },
        { name: '待确认', value: a.missing, unit: '项', note: must.length > 0 ? `其中必须 ${must.length}` : undefined },
        { name: '已填写', value: filled, unit: '项', tone: filled > 0 ? 'ok' : undefined },
      ]} />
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
    </ResultCard>
  );
}

// ── 专利 / 论文 ──────────────────────────────────────
function LitCard({ a }: { a: Extract<ToolArtifact, { kind: 'lit' }> }) {
  const [open, setOpen] = useState<number | null>(null);
  return (
    <ResultCard icon="book" title="查文献" sub={`「${a.query}」`} flush
      right={<><Tag>专利 {a.patents}</Tag><Tag>论文 {a.papers}</Tag></>}
      foot={<FootNote>{a.notes.length > 0 ? a.notes.join('；') + '。' : ''}来自 OpenAlex 和欧洲专利局公开数据，引用前请打开原文核实。</FootNote>}>
      <div className="lit-list">
        {a.items.map((it) => (
          <div key={it.n} className="lit-row">
            <span className="lit-n m">{it.n}</span>
            <div style={{ minWidth: 0, flex: 1, display: 'flex', flexDirection: 'column', gap: 2 }}>
              <span><Tag>{it.kind}</Tag>{' '}
                <a href={it.url} target="_blank" rel="noopener noreferrer" className="lit-t">{it.title}</a></span>
              <span className="hint">{it.meta}{it.fullText && <> · <a className="lit-ft" href={it.fullText} target="_blank" rel="noopener noreferrer">开放全文<Icon name="external" size={12} className="gi" /></a></>}</span>
              {it.abstract && (open === it.n
                ? <span className="lit-abs">{it.abstract}</span>
                : <Btn kind="text" iconRight="down" style={{ alignSelf: 'flex-start', marginLeft: -4 }} onClick={() => setOpen(it.n)}>看摘要</Btn>)}
            </div>
          </div>
        ))}
      </div>
    </ResultCard>
  );
}

// ── 看图 / 识别文字 ──────────────────────────────────
function ImageCard({ a }: { a: Extract<ToolArtifact, { kind: 'image' }> }) {
  return (
    <ResultCard icon="image" title="看图" sub={a.file}
      foot={<FootNote>模型看图得出，位号和数字请对照原图。</FootNote>}>
      <div className="img-body">
        {a.thumb && <img src={a.thumb} alt={a.file} className="img-thumb" />}
        <div className="img-qa"><b>问：{a.question}</b><span>{a.answer}</span></div>
      </div>
    </ResultCard>
  );
}

/** 图像模型出的图：两张候选并排，点开放大，每张能下载。过了保留期文件被清掉后，图位置显示「图片加载失败」。 */
function MadeImageCard({ a }: { a: Extract<ToolArtifact, { kind: 'made_image' }> }) {
  const [zoom, setZoom] = useState<number | null>(null);
  const [msg, setMsg] = useState<string | null>(null);
  const save = (i: number) => void download(a.images[i].url, a.images[i].name).catch((e) => setMsg(e instanceof ApiError ? e.message : '下载失败'));
  return (
    <ResultCard icon="image" title={a.title} sub={msg ?? (a.basedOn ? `在《${a.basedOn}》上改 · ${a.images.length} 张候选` : `${a.images.length} 张候选`)}
      foot={<FootNote>图像模型画的，仅供示意：细节可能和原图有出入，图里的中文字可能不对，不能当图纸用。</FootNote>}>
      <div className="mi-row">
        {a.images.map((im, i) => (
          <figure key={im.url} className="mi-pic">
            <button type="button" className="mi-img" onClick={() => setZoom(i)} title="点开放大"><AuthImage src={im.url} alt={im.name} /></button>
            <figcaption><span title={im.name}>{im.name}</span><Btn icon="download" onClick={() => save(i)}>下载</Btn></figcaption>
          </figure>
        ))}
      </div>
      {zoom !== null && a.images[zoom] && (
        <div className="img-zoom" role="dialog" aria-label={a.images[zoom].name} onClick={() => setZoom(null)}>
          <figure onClick={(e) => e.stopPropagation()}>
            <AuthImage src={a.images[zoom].url} alt={a.images[zoom].name} style={{ maxWidth: '88vw', maxHeight: '82vh', borderRadius: 8, background: '#fff' }} />
            <figcaption>{a.images[zoom].name}<Btn icon="download" onClick={() => save(zoom)} style={{ marginLeft: 12 }}>下载</Btn><Btn icon="x" onClick={() => setZoom(null)} style={{ marginLeft: 6 }}>关掉</Btn></figcaption>
          </figure>
        </div>
      )}
    </ResultCard>
  );
}

function OcrCard({ a }: { a: Extract<ToolArtifact, { kind: 'ocr' }> }) {
  const [msg, setMsg] = useState<string | null>(null);
  const copy = async () => { try { await navigator.clipboard.writeText(a.text); setMsg('已复制'); } catch { setMsg('复制失败'); } };
  return (
    <ResultCard icon="scan" title="识别出的文字" sub={a.file}
      right={<Btn icon="copy" onClick={() => void copy()}>{msg ?? '复制全部'}</Btn>}
      foot={a.note ? <FootNote>{a.note}</FootNote> : undefined}>
      <pre className="tool-out ocr-out">{a.text}</pre>
    </ResultCard>
  );
}

// ── 生成的文件（整份翻译）───────────────────────────
/** 助手读过的网页：点开在右侧看。 */
function WebPageCard({ a }: { a: Extract<ToolArtifact, { kind: 'webpage' }> }) {
  const open = usePreview();
  return (
    <ResultCard icon="globe" title="读了 1 个网页">
      <div className="web-row">
        <span className="site-box" aria-hidden="true"><SiteIcon host={a.host || hostOf(a.url)} size={16} /></span>
        <span className="web-t"><b>{a.title}</b><span>{a.host} · 已读，用了 <span className="m">{a.pieces}</span> 段</span></span>
        <Btn iconRight={open ? 'right' : 'external'}
          onClick={() => (open ? open({ kind: 'web', url: a.url, title: a.title }) : window.open(a.url, '_blank', 'noopener,noreferrer'))}>
          {open ? '在右侧打开' : '打开网页'}
        </Btn>
      </div>
    </ResultCard>
  );
}

function FileCard({ a, onSend }: { a: Extract<ToolArtifact, { kind: 'file' }>; onSend?: (text: string) => void }) {
  const [msg, setMsg] = useState<string | null>(null);
  const open = usePreview();
  const ext = (a.title.split('.').pop() ?? '').toUpperCase().slice(0, 4) || 'DOCX';
  // 三维模型（STEP）在右侧开三维预览；DXF 图纸浏览器里看不了，只给下载
  const is3d = isModelFile(a.title) && a.url.startsWith('/api/chat/made-files/');
  const canPreview = !!open && !['DXF', 'STEP', 'STP'].includes(ext);
  if (a.pages?.length || a.template) return <PptFileCard a={a} onSend={onSend} />;
  return (
    <ResultCard className="rc-file" icon={<FileTile name={a.title} size={30} />}
      title={<>{a.title}{a.ok && !msg && <Icon name="check" size={13} stroke={2.4} className="rc-ok" />}</>}
      sub={msg ?? a.detail}
      right={<>
        {canPreview && <Btn icon="eye" onClick={() => open!({ kind: 'file', src: a.url, fileName: a.title })}>预览</Btn>}
        {is3d && open && <Btn icon="box" onClick={() => open({ kind: 'model', src: a.url, fileName: a.title })}>三维预览</Btn>}
        <Btn kind="pri" icon="download" onClick={() => void download(a.url, a.title).catch((e) => setMsg(e instanceof ApiError ? e.message : '下载失败'))}>下载</Btn>
      </>} />
  );
}

/** 按模板做的 PPT：一排每页的图、检查结果、用的模板、换个风格。 */
function PptFileCard({ a, onSend }: { a: Extract<ToolArtifact, { kind: 'file' }>; onSend?: (text: string) => void }) {
  const [msg, setMsg] = useState<string | null>(null);
  const tight = !!a.checks?.some((c) => c.includes('放不下'));
  return (
    <ResultCard className="ppt-card" icon="present" title={a.title}
      sub={<>{msg ?? a.detail}{a.template?.license ? `（${a.template.license}）` : ''}</>}
      right={<>
        {onSend && PPT_TEMPLATE_PICK && <Restyle current={a.template} fileName={a.title} onSend={onSend} />}
        <Btn kind="pri" icon="download" onClick={() => void download(a.url, a.title).catch((e) => setMsg(e instanceof ApiError ? e.message : '下载失败'))}>下载</Btn>
      </>}
      >
      {!!a.pages?.length && <PptPages pages={a.pages} title={a.title} />}
      {!!a.checks?.length && (
        <span className={'ppt-checks' + (tight ? ' warn' : '')}>
          <Icon name={tight ? 'warn' : 'check'} size={12} stroke={2.2} />
          <span>检查过：{a.checks.join(' · ')}</span>
        </span>
      )}
    </ResultCard>
  );
}

// ── 过程里查到的资料 ─────────────────────────────────
/** 查文献、国家目录、读网页、化学品数据、看图：是做的过程中查到、读到的东西，不是交付的结果。
 *  列了计划的回答里，这几种收在执行计划那一步下面（PlanCard），不一张张堆在回答里；文件、图、表格这些结果照常显示。 */
export const isProcessCard = (a: ToolArtifact) => a.kind === 'lit' || a.kind === 'hazard' || a.kind === 'webpage' || a.kind === 'chem' || a.kind === 'image';
const PROCESS_NAME: Record<string, string> = { lit: '查文献', hazard: '国家目录', webpage: '网页', chem: '化学品数据', image: '看图' };
/** 几张过程卡片合起来的一句话：「查文献 2 · 国家目录 1 · 网页 1」。 */
export function processSummary(cards: ToolArtifact[]) {
  const n = new Map<string, number>();
  for (const c of cards) n.set(c.kind, (n.get(c.kind) ?? 0) + 1);
  return [...n].map(([k, v]) => `${PROCESS_NAME[k] ?? '资料'} ${v}`).join(' · ');
}
/** 单独一张过程卡片（计划卡里点开时用）。 */
export function ProcessCard({ a }: { a: ToolArtifact }) {
  switch (a.kind) {
    case 'lit': return <LitCard a={a} />;
    case 'hazard': return <HazardCard a={a} />;
    case 'webpage': return <WebPageCard a={a} />;
    case 'chem': return <ChemCard a={a} />;
    case 'image': return <ImageCard a={a} />;
    default: return null;
  }
}

export function ArtifactCards({ items, onSend, messageId, skip }: {
  items: ToolArtifact[]; onSend?: (text: string) => void; messageId?: string;
  /** 不在这里显示的卡片（已经收进执行计划里的） */
  skip?: (a: ToolArtifact) => boolean;
}) {
  // 跑的几段代码并成一张「计算过程」，放在第一段的位置
  const calcs = items.filter((a): a is CalcRun => a.kind === 'calc');
  const firstCalc = items.findIndex((a) => a.kind === 'calc');
  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 10, margin: '4px 0 12px' }}>
      {items.map((a, i) => {
        if (skip?.(a)) return null;
        if ('partial' in a && a.partial) return <DraftView key={i} a={a} />;
        switch (a.kind) {
          case 'calc': return i === firstCalc ? <CalcGroup key={i} runs={calcs} /> : null;
          case 'chem': return <ChemCard key={i} a={a} />;
          case 'hazard': return <HazardCard key={i} a={a} />;
          case 'sim': return <SimCard key={i} a={a} />;
          case 'memory': return <MemoryPill key={i} a={a} />;
          case 'form': return <FormCard key={i} a={a} onSend={onSend} />;
          case 'lit': return <LitCard key={i} a={a} />;
          case 'image': return <ImageCard key={i} a={a} />;
          case 'made_image': return <MadeImageCard key={i} a={a} />;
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
export function tablesOf(md: string): string[][][] {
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

/** 还在写的卡片草稿（边写边显示）：表格、清单这类一行一行长出来；图这类画一半没法看，只出「正在画」。
 *  写到一半的数据不全、某个组件画不出来时，也只退回「正在画」，不影响整页。写完后换成正式卡片（核对过、能导出）。 */
function DraftView({ a }: { a: ToolArtifact }) {
  const block = a.kind === 'block' ? a.block : '';
  const title = a.kind === 'block' || a.kind === 'table' ? a.title : '';
  const [label, icon] = a.kind === 'table' ? ['表格', 'table'] : blockMeta(block);
  const drawing = (
    <ResultCard live icon={icon} title={title || label} sub={title && title !== label ? label : undefined}
      foot={<FootNote>正在画，画完整张一起出来</FootNote>} />
  );
  if (a.kind === 'block') {
    if (a.pending || !a.data) return drawing;
    return <DraftBoundary fallback={drawing}><BlockCard a={a} draft /></DraftBoundary>;
  }
  if (a.kind === 'table') return <DraftBoundary fallback={drawing}><TableCard a={a} draft /></DraftBoundary>;
  return null;
}

/** 草稿画不出来时退回 fallback；下一份草稿（多写了几行）来了再试一次。 */
class DraftBoundary extends Component<{ fallback: ReactNode; children: ReactNode }, { bad: boolean }> {
  state = { bad: false };
  static getDerivedStateFromError() { return { bad: true }; }
  componentDidUpdate(prev: { children: ReactNode }) {
    if (this.state.bad && prev.children !== this.props.children) this.setState({ bad: false });
  }
  render() { return this.state.bad ? this.props.fallback : this.props.children; }
}

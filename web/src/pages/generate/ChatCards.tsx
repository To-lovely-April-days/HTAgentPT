// 方案生成对话里的输出件：两张建议卡与一张汇总卡。
// 共同的口径是信息分层——先给能一眼扫完的概览，细节点开再看，
// 而不是把几十条内容一次性铺满屏幕。
import React, { useMemo, useState } from 'react';
import type { GenAdvice, GenChatPayload, GenEquipmentCard, GenEquipmentItem, GenSuggestion } from '../../lib/types';
import { Icon } from '../../components/Icons';
import { Btn, CardRow, Empty, FootNote, KvList, ResultCard, Seg, Tag } from '../../components/Kit';
import type { Tone } from '../../components/Kit';

/** 一条建议一行：名称 + 现值→建议值 + 状态，点开才展开理由/风险/出处。
    默认收起是有意的——工程师先扫一眼哪几项要动，再决定读哪条的为什么，
    而不是被整屏文字糊住。工况建议与资料依据共用这一行，差别在配色与展开区内容。 */
function AdviceRow({ name, current, value, tag, high, detail, active, onAdopt }: {
  name: string; current?: string | null; value: string;
  tag: React.ReactNode; high?: boolean;
  detail: React.ReactNode; active: boolean; onAdopt: () => void;
}) {
  const [open, setOpen] = useState(false);
  const changed = !!current && current.trim() !== value.trim();
  return (
    <>
      <CardRow open={open} onClick={() => setOpen(!open)}
        lead={<span className={'adv-name' + (high ? ' high' : '')}>{high && <Icon name="warn" size={12} />}{name}</span>}
        right={<>
          {tag}
          {active && <Btn kind="text" onClick={onAdopt}>采纳</Btn>}
        </>}>
        {changed && <><span className="adv-old">{current}</span><Icon name="forward" size={12} className="adv-arr" /></>}
        <span style={{ fontWeight: changed ? 600 : 400 }}>{value}</span>
      </CardRow>
      {open && <div className="rc-row-more">{detail}</div>}
    </>
  );
}

/** 和当前填写比：要改（琥珀）、待补（灰）、一致（绿）——颜色只说状态。 */
const ADVICE_KIND: Record<string, [string, Tone]> = {
  change: ['要改', 'warn'],
  fill: ['待补', 'mute'],
  keep: ['一致', 'ok'],
};

/** 工况建议卡：模型按工艺常识判断，没有文档依据。关系到安全的标红条并排在前面，
    与当前填写冲突的标「要改」——先让人看见哪几项动了，再看为什么。 */
export function AdviceCard({ advices, active, onTurn }: {
  advices: GenAdvice[]; active: boolean; onTurn: (b: Record<string, unknown>) => Promise<void>;
}) {
  const high = advices.filter((a) => a.level === 'high').length;
  const change = advices.filter((a) => a.kind === 'change').length;
  return (
    <ResultCard className="rc-mt" icon="bulb" title="工况建议" sub="按工艺常识判断 · 无文档依据，请工程师确认" flush
      right={<>
        {high > 0 && <Tag kind="err">{high} 项关系到安全</Tag>}
        {change > 0 && <Tag kind="warn">{change} 项要改</Tag>}
        <Tag>{advices.length} 项</Tag>
      </>}
      foot={active && advices.length > 1 && <>
        <FootNote>{change > 0 ? `会覆盖已填的 ${change} 项` : '点一条看理由'}</FootNote>
        <Btn kind="pri" onClick={() => void onTurn({ adoptTags: advices.map((a) => a.tag) })}>全部采纳</Btn>
      </>}>
      {advices.map((a) => {
        const k = ADVICE_KIND[a.kind];
        return (
          <AdviceRow key={a.tag} name={a.name} current={a.current} value={a.value}
            high={a.level === 'high'} tag={k ? <Tag kind={k[1]}>{k[0]}</Tag> : null}
            active={active} onAdopt={() => void onTurn({ adoptTags: [a.tag] })}
            detail={<>
              {a.reason}
              {a.risk && <div className="adv-risk">不这么做：{a.risk}</div>}
            </>} />
        );
      })}
    </ResultCard>
  );
}

/** 资料依据卡：检索命中知识库或基准文档，出处逐条可追溯（FR-5.9/5.10）。 */
export function EvidenceCard({ suggestions, active, onTurn }: {
  suggestions: GenSuggestion[]; active: boolean; onTurn: (b: Record<string, unknown>) => Promise<void>;
}) {
  return (
    <ResultCard className="rc-mt" icon="book" title="资料依据" sub="检索命中，出处可追溯 · 采纳后才落表" flush
      right={<Tag>{suggestions.length} 项</Tag>}
      foot={active && suggestions.length > 1 && <>
        <FootNote>点一条看出处</FootNote>
        <Btn kind="pri" onClick={() => void onTurn({ adoptTags: suggestions.map((s) => s.tag) })}>全部采纳</Btn>
      </>}>
      {suggestions.map((s) => (
        <AdviceRow key={s.tag} name={s.name} value={s.value ?? ''}
          tag={<span><span className="m">{s.evidence.length}</span> 条依据</span>}
          active={active} onAdopt={() => void onTurn({ adoptTags: [s.tag] })}
          detail={<>
            {s.note}
            {s.evidence.map((e, i) => (
              <div key={i} className="adv-src">
                <span className="ref-chip">{i + 1}</span> {e.sourceTitle}
                {e.section ? ` / ${e.section}` : ''}{e.pageNo != null ? ` · 第 ${e.pageNo} 页` : ''}
              </div>
            ))}
          </>} />
      ))}
    </ResultCard>
  );
}

/** 汇总卡：几十项平铺过去没人看得下来。先给「已填 / 未填」的数，
    再按章节分组，未填的标出来并且可以一键只看未填——汇总是用来查漏的。 */
export function SummaryCard({ summary }: { summary: NonNullable<GenChatPayload['summary']> }) {
  const [onlyBlank, setOnlyBlank] = useState(false);
  const { filled, blank } = useMemo(() => {
    const all = summary.flatMap((s) => s.items);
    return { filled: all.filter((i) => i.value).length, blank: all.filter((i) => !i.value).length };
  }, [summary]);
  const sections = summary
    .map((sec) => ({ ...sec, items: onlyBlank ? sec.items.filter((i) => !i.value) : sec.items }))
    .filter((sec) => sec.items.length > 0);

  return (
    <ResultCard className="rc-mt" icon="list" title="汇总" flush
      sub={<>已填 <span className="m">{filled}</span>{blank > 0 && <> · 未填 <span className="m">{blank}</span></>}</>}
      right={blank > 0 && <Seg label="看哪些" value={onlyBlank ? 'blank' : 'all'} onChange={(v) => setOnlyBlank(v === 'blank')}
        items={[{ value: 'all', label: '全部' }, { value: 'blank', label: `只看未填 ${blank}` }]} />}>
      {sections.map((sec) => (
        <div key={sec.section}>
          <div className="rc-sec">{sec.section}<em>{sec.items.filter((i) => i.value).length}/{sec.items.length}</em></div>
          <KvList className="sum-kv" items={sec.items.map((it) => ({ name: it.name, value: it.value ?? '未填', tone: it.value ? undefined : 'warn' }))} />
        </div>
      ))}
      {sections.length === 0 && <div style={{ padding: 14 }}><Empty>没有未填的项。</Empty></div>}
    </ResultCard>
  );
}

/** 设备卡（技术协议这类按设备展开的模板）：定装置里有哪些设备。
 *  第三章每台设备一张参数表、第四章每类部件一行，都按这张清单展开；
 *  参数表配套的第四章行由系统自动配，这里只列出来给人看，不让单独改。 */
export function EquipmentCard({ data, active, onTurn }: {
  data: GenEquipmentCard; active: boolean; onTurn: (b: Record<string, unknown>) => Promise<void>;
}) {
  const [items, setItems] = useState<GenEquipmentItem[]>(data.items);
  const [pick, setPick] = useState('');
  const [busy, setBusy] = useState(false);
  const byBlock = useMemo(() => new Map(data.catalog.map((c) => [c.block, c])), [data.catalog]);
  const main = items.filter((i) => !i.linkedTo);
  const linked = items.filter((i) => i.linkedTo);
  const tables = data.catalog.filter((c) => c.kind === 'table');
  const parts = data.catalog.filter((c) => c.kind === 'part');

  const update = (idx: number, patch: Partial<GenEquipmentItem>) =>
    setItems((list) => list.map((it) => (it === main[idx] ? { ...it, ...patch } : it)));
  const remove = (idx: number) => {
    const target = main[idx];
    // 删参数表连带删它配套的第四章行
    setItems((list) => list.filter((it) => it !== target && !(target.id && it.linkedTo === target.id)));
  };
  const add = () => {
    const c = byBlock.get(pick);
    if (!c) return;
    setItems((list) => [...list, { id: null, block: c.block, tagNo: c.tagPrefix, name: c.name, qty: 1, linkedTo: null }]);
    setPick('');
  };
  const submit = async (list: GenEquipmentItem[]) => {
    setBusy(true);
    try { await onTurn({ equipment: list }); } finally { setBusy(false); }
  };
  const fi: React.CSSProperties = { height: 28, padding: '0 8px', border: '1px solid var(--line-strong)', borderRadius: 7, fontSize: 12, fontFamily: 'var(--font)' };

  return (
    <ResultCard className="rc-mt" icon="pkg" title="设备清单" sub="第三章参数表、第四章部件清单按此逐台展开"
      right={<>
        {!data.decided && <Tag kind="warn">待确定</Tag>}
        <Tag>{main.length} 项</Tag>
      </>}
      foot={active && <>
        <FootNote>{data.decided ? '改了记得确认' : '确认后按这张清单展开第三、四章'}</FootNote>
        {!data.decided && main.length === 0 && (
          <Btn disabled={busy} onClick={() => void submit([])}>不选设备</Btn>
        )}
        <Btn kind="pri" disabled={busy} onClick={() => void submit(items)}>确认设备清单</Btn>
      </>}>
      <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
        {main.length === 0 && <div className="hint">还没有设备。从下面的目录里添加，或在对话里直接说。</div>}
        {main.map((it, idx) => (
          <div key={it.id ?? `new-${idx}`} style={{ display: 'flex', alignItems: 'center', gap: 6, flexWrap: 'wrap' }}>
            <span style={{ minWidth: 92, display: 'inline-flex' }}><Tag kind={byBlock.get(it.block)?.kind === 'table' ? 'acc' : 'mute'}>{byBlock.get(it.block)?.name ?? it.block}</Tag></span>
            {active ? (
              <>
                <input style={{ ...fi, width: 96 }} placeholder="位号" value={it.tagNo ?? ''}
                  onChange={(e) => update(idx, { tagNo: e.target.value || null })} />
                <input style={{ ...fi, width: 150 }} placeholder="名称" value={it.name ?? ''}
                  onChange={(e) => update(idx, { name: e.target.value || null })} />
                <input style={{ ...fi, width: 52 }} type="number" min={1} value={it.qty}
                  onChange={(e) => update(idx, { qty: Math.max(1, Number(e.target.value) || 1) })} />
                <Btn kind="text" onClick={() => remove(idx)}>删除</Btn>
              </>
            ) : (
              <span style={{ fontSize: 12.5 }}>{[it.tagNo, it.name].filter(Boolean).join(' ')}{it.qty > 1 ? ` ×${it.qty}` : ''}</span>
            )}
          </div>
        ))}
        {linked.length > 0 && (
          <div className="hint">
            第四章已自动配：{linked.map((l) => `${byBlock.get(l.block)?.title ?? l.block}${l.tagNo ? `（${l.tagNo}）` : ''}`).join('、')}
          </div>
        )}
        {active && (
          <div style={{ display: 'flex', gap: 6, alignItems: 'center', flexWrap: 'wrap', marginTop: 2 }}>
            <select style={{ ...fi, minWidth: 220 }} value={pick} onChange={(e) => setPick(e.target.value)}>
              <option value="">添加设备…</option>
              <optgroup label="第三章 设备参数表">
                {tables.map((c) => <option key={c.block} value={c.block}>{c.title}</option>)}
              </optgroup>
              <optgroup label="第四章 部件清单">
                {parts.map((c) => <option key={c.block} value={c.block}>{c.title}</option>)}
              </optgroup>
            </select>
            <Btn icon="plus" disabled={!pick} onClick={add}>添加</Btn>
          </div>
        )}
      </div>
    </ResultCard>
  );
}

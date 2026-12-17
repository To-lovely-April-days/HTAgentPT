// 「你最近在做什么？」（设计稿「推荐弹窗」）：选几个具体方向，首页「为你推荐」按这些推论文。
// 上面搜索框；一排栏目（查机理 / 算参数 / 诊异常 / 优运行 / 出文件）；每组一条紫色竖线 + 组名，右边「全选领域」，下面一排方向小块。
// 底部按钮「保存 N 个方向」，一个没选时是灰的。右上「跳过」：存一个空的，以后不再自己弹。
import { useMemo, useState } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { get, put } from '../../../lib/api';
import { Icon } from '../../../components/Icons';

interface Tab { name: string; groups: { name: string; tags: string[] }[] }

export function InterestPicker({ initial, onClose }: { initial: string[]; onClose: () => void }) {
  const qc = useQueryClient();
  const topics = useQuery({ queryKey: ['discover-topics'], staleTime: Infinity, queryFn: () => get<Tab[]>('/api/discover/topics') });
  const [sel, setSel] = useState<string[]>(initial);
  const [tab, setTab] = useState(0);
  const [q, setQ] = useState('');
  const [busy, setBusy] = useState(false);
  const tabs = topics.data ?? [];
  // 搜索时不分栏，所有栏里名字对得上的方向放在一起
  const groups = useMemo(() => {
    const k = q.trim().toLowerCase();
    if (!k) return tabs[tab]?.groups ?? [];
    return tabs.flatMap((t) => t.groups)
      .map((g) => ({ name: g.name, tags: g.tags.filter((x) => x.toLowerCase().includes(k) || g.name.includes(k)) }))
      .filter((g) => g.tags.length > 0);
  }, [tabs, tab, q]);

  const save = async (names: string[]) => {
    setBusy(true);
    try {
      await put('/api/discover/interests', { interests: names });
      await qc.invalidateQueries({ queryKey: ['discover-interests'] });
      onClose();
    } finally { setBusy(false); }
  };
  const toggle = (t: string) => setSel((s) => (s.includes(t) ? s.filter((x) => x !== t) : [...s, t]));
  const toggleAll = (tags: string[], all: boolean) =>
    setSel((s) => (all ? s.filter((x) => !tags.includes(x)) : [...s, ...tags.filter((x) => !s.includes(x))]));

  return (
    <div className="ip-mask" role="presentation">
      <div className="ip" role="dialog" aria-modal="true" aria-label="你最近在做什么？">
        <button type="button" className="ip-skip" disabled={busy} onClick={() => void save(initial.length ? initial : [])}>跳过</button>
        <h2 className="ip-t">你最近在做什么？</h2>
        <p className="ip-s">选择具体方向，推荐会更准，可多选</p>
        <label className="ip-q">
          <Icon name="search" size={18} stroke={1.8} />
          <input value={q} onChange={(e) => setQ(e.target.value)} placeholder="搜索兴趣方向，如连续流反应器" />
        </label>
        {!q.trim() && (
          <div className="ip-tabs" role="tablist">
            {tabs.map((t, i) => (
              <button key={t.name} type="button" role="tab" aria-selected={i === tab} className={'ip-tab' + (i === tab ? ' on' : '')} onClick={() => setTab(i)}>{t.name}</button>
            ))}
          </div>
        )}
        <div className="ip-body">
          {topics.isLoading && <div className="ip-none">正在取方向…</div>}
          {q.trim() && groups.length === 0 && <div className="ip-none">没有这个方向，换个说法试试</div>}
          {groups.map((g) => {
            const all = g.tags.every((x) => sel.includes(x));
            return (
              <div key={g.name} className="ip-g">
                <div className="ip-gh">
                  <span className="ip-gn">{g.name}</span>
                  <label className="ip-all"><input type="checkbox" checked={all} onChange={() => toggleAll(g.tags, all)} />全选领域</label>
                </div>
                <div className="ip-tags">
                  {g.tags.map((x) => (
                    <button key={x} type="button" aria-pressed={sel.includes(x)} className={'ip-tag' + (sel.includes(x) ? ' on' : '')} onClick={() => toggle(x)}>{x}</button>
                  ))}
                </div>
              </div>
            );
          })}
        </div>
        <div className="ip-foot">
          <button type="button" className="ip-save" disabled={!sel.length || busy} onClick={() => void save(sel)}>保存{sel.length}个方向</button>
        </div>
      </div>
    </div>
  );
}

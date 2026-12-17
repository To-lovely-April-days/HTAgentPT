// 前台「技能库」：照客户设计稿「技能库」「技能库-状态」「技能库弹窗」「技能库确认卸载」1:1。
// 技能默认全都装着；卸载只管自己——「＋ → 技能」里不再列，助手答自己的问题时也不翻看。点「使用」开一条新对话、挂好这个技能。
import { useEffect, useMemo, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { del, get, put } from '../../lib/api';
import { useAuth } from '../../lib/auth';
import { Perm } from '../../lib/types';
import { Icon } from '../../components/Icons';

interface StoreSkill { code: string; name: string; category: string; blurb: string; icon: string | null; installed: boolean; usable: boolean }
interface StoreList { categories: string[]; skills: StoreSkill[] }
interface StoreDetail {
  code: string; name: string; category: string; icon: string | null; detail: string;
  exampleIn: string | null; exampleOut: string | null; installed: boolean; usable: boolean;
}

const ALL = '全部';
const art = (icon: string | null) => `/front/skills/${icon ?? 'datasheet'}.png`;

export default function SkillStorePage() {
  const nav = useNavigate();
  const qc = useQueryClient();
  const { profile } = useAuth();
  const canManage = !!profile?.permissions.includes(Perm.TemplateManage);
  const list = useQuery({ queryKey: ['skill-store'], queryFn: () => get<StoreList>('/api/skill-store') });
  const [tab, setTab] = useState(ALL);
  const [q, setQ] = useState('');
  const [open, setOpen] = useState<string | null>(null);
  const [confirm, setConfirm] = useState<string | null>(null);

  const shown = useMemo(() => {
    const k = q.trim().toLowerCase();
    return (list.data?.skills ?? []).filter((s) => (tab === ALL || s.category === tab)
      && (!k || s.name.toLowerCase().includes(k) || s.blurb.toLowerCase().includes(k)));
  }, [list.data, tab, q]);

  const toggle = useMutation({
    mutationFn: ({ code, on }: { code: string; on: boolean }) =>
      on ? put(`/api/skill-store/${encodeURIComponent(code)}/install`) : del(`/api/skill-store/${encodeURIComponent(code)}/install`),
    onSuccess: () => {
      void qc.invalidateQueries({ queryKey: ['skill-store'] });
      void qc.invalidateQueries({ queryKey: ['skill-store-one'] });
      void qc.invalidateQueries({ queryKey: ['chat-skills'] });
    },
  });

  const use = (code: string) => nav('/chat', { state: { useSkill: code, n: Date.now() } });
  const install = (code: string) => toggle.mutate({ code, on: true });

  return (
    <div className="ss-page">
      <header className="ss-head">
        <div className="ss-hl">
          <h1 className="ss-t">技能商店</h1>
          <p className="ss-d">技能商店汇聚可直接用于任务的专业技能，按工艺与过程、反应与合成等场景分类，帮助你快速找到合适能力并一键使用。</p>
        </div>
        <label className="ss-search">
          <Icon name="search" size={19} stroke={2.2} />
          <input value={q} onChange={(e) => setQ(e.target.value)} placeholder="搜索技能" aria-label="搜索技能" />
        </label>
        {canManage && (
          <button type="button" className="ss-add" onClick={() => nav('/admin/skills', { state: { create: true } })}>
            <Icon name="plus" size={25} stroke={1} />添加技能
          </button>
        )}
      </header>

      <div className="ss-tabs" role="tablist">
        {[ALL, ...(list.data?.categories ?? [])].map((c) => (
          <button key={c} type="button" role="tab" aria-selected={tab === c}
            className={`ss-tab${c === ALL ? ' all' : ''}${tab === c ? ' on' : ''}`} onClick={() => setTab(c)}>{c}</button>
        ))}
      </div>

      {list.isLoading ? (
        <div className="ss-grid">{Array.from({ length: 9 }, (_, i) => <div key={i} className="ss-card ss-skel" />)}</div>
      ) : list.isError ? (
        <p className="ss-empty">技能清单没拉下来，刷新一下再试。</p>
      ) : shown.length === 0 ? (
        <p className="ss-empty">{q.trim() ? `没有找到「${q.trim()}」相关的技能。` : '这一类还没有技能。'}</p>
      ) : (
        <div className="ss-grid">
          {shown.map((s) => (
            <div key={s.code} className={`ss-card${s.installed ? ' in' : ''}`} role="button" tabIndex={0}
              onClick={() => setOpen(s.code)} onKeyDown={(e) => { if (e.key === 'Enter') setOpen(s.code); }}>
              <img className="ss-ic" src={art(s.icon)} alt="" loading="lazy" />
              <h3 className="ss-n">{s.name}</h3>
              <p className="ss-b">{s.blurb}</p>
              {s.installed && <span className="ss-badge">已安装</span>}
              {s.installed ? (
                <button type="button" className="ss-go" onClick={(e) => { e.stopPropagation(); use(s.code); }}>使用</button>
              ) : (
                <button type="button" className="ss-go" disabled={toggle.isPending}
                  onClick={(e) => { e.stopPropagation(); install(s.code); }}>安装</button>
              )}
            </div>
          ))}
        </div>
      )}

      {open && (
        <SkillDialog code={open} busy={toggle.isPending} onClose={() => setOpen(null)}
          onInstall={() => install(open)} onUninstall={() => setConfirm(open)} />
      )}
      {confirm && (
        <UninstallConfirm busy={toggle.isPending} onClose={() => setConfirm(null)}
          onConfirm={() => toggle.mutate({ code: confirm, on: false }, { onSuccess: () => setConfirm(null) })} />
      )}
    </div>
  );
}

function useEsc(fn: () => void) {
  useEffect(() => {
    const h = (e: KeyboardEvent) => { if (e.key === 'Escape') fn(); };
    window.addEventListener('keydown', h);
    return () => window.removeEventListener('keydown', h);
  }, [fn]);
}

/** 「技能库弹窗」：技能描述、技能示例（输入 / 输出）、关闭、卸载（没装的是安装）。 */
function SkillDialog({ code, busy, onClose, onInstall, onUninstall }: {
  code: string; busy: boolean; onClose: () => void; onInstall: () => void; onUninstall: () => void;
}) {
  const one = useQuery({ queryKey: ['skill-store-one', code], queryFn: () => get<StoreDetail>(`/api/skill-store/${encodeURIComponent(code)}`) });
  useEsc(onClose);
  const d = one.data;
  return (
    <div className="ss-mask dark" onClick={onClose}>
      <div className="ss-dlg" role="dialog" aria-modal="true" aria-label={d?.name ?? '技能'} onClick={(e) => e.stopPropagation()}>
        <button type="button" className="ss-x" aria-label="关闭" onClick={onClose}><Icon name="x" size={46} stroke={0.9} /></button>
        {!d ? (
          <p className="ss-loading">{one.isError ? '这个技能没取到，关掉再试一次。' : '正在打开…'}</p>
        ) : (
          <>
            <div className="ss-dh">
              <img src={art(d.icon)} alt="" />
              <div>
                <h2>{d.name}</h2>
                {d.installed && <span className="ss-badge">已安装</span>}
              </div>
            </div>
            <div className="ss-db">
              <h3>技能描述</h3>
              <p>{d.detail}</p>
              {d.exampleIn && (
                <>
                  <h3>技能示例</h3>
                  <h4>输入：</h4>
                  <p>{d.exampleIn}</p>
                  {d.exampleOut && (<><h4>输出：</h4><p>{d.exampleOut}</p></>)}
                </>
              )}
            </div>
            <div className="ss-df">
              <button type="button" className="ss-btn" onClick={onClose}>关闭</button>
              {d.installed
                ? <button type="button" className="ss-btn pri" disabled={busy} onClick={onUninstall}>卸载</button>
                : <button type="button" className="ss-btn pri" disabled={busy} onClick={onInstall}>安装</button>}
            </div>
          </>
        )}
      </div>
    </div>
  );
}

/** 「技能库确认卸载」。 */
function UninstallConfirm({ busy, onClose, onConfirm }: { busy: boolean; onClose: () => void; onConfirm: () => void }) {
  useEsc(onClose);
  return (
    <div className="ss-mask" onClick={onClose}>
      <div className="ss-cf" role="alertdialog" aria-modal="true" aria-label="确认卸载该技能吗？" onClick={(e) => e.stopPropagation()}>
        <button type="button" className="ss-x" aria-label="关闭" onClick={onClose}><Icon name="x" size={46} stroke={0.9} /></button>
        <div className="ss-cf-h">
          <Icon name="circleAlert" size={40} stroke={2.4} className="ss-warn" />
          <h2>确认卸载该技能吗？</h2>
        </div>
        <p>卸载后，可在技能库里重新安装该技能。</p>
        <div className="ss-df cf">
          <button type="button" className="ss-btn" onClick={onClose}>关闭</button>
          <button type="button" className="ss-btn red" disabled={busy} onClick={onConfirm}>确认卸载</button>
        </div>
      </div>
    </div>
  );
}

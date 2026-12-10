// A3 项目详情：左侧台账字段（合同金额按角色整行消失，不打码不置灰），
// 右侧关联文档（机密文档对无权角色整条不出现、不报数量——计数会泄露存在性）。
import React, { useState } from 'react';
import { Link, useLocation, useNavigate, useParams } from 'react-router-dom';
import { useQuery } from '@tanstack/react-query';
import { get, download, ApiError } from '../../lib/api';
import { useAuth } from '../../lib/auth';
import { CLS_LABEL, CLS_PILL, DELIVERY_LABEL } from '../../lib/types';
import type { ProjectDetail } from '../../lib/types';
import { ErrorBox, Spinner } from '../../components/Common';
import { Icon } from '../../components/Icons';
import { FileTile } from '../../components/FileTypeIcon';
import { DocPreviewModal } from '../chat/ResultCards';

export default function ProjectDetailPage() {
  const { projectNo = '' } = useParams();
  const nav = useNavigate();
  // 售后没有独立的「项目查询」导航，经问答台账点行到达——面包屑如实反映来路
  const fromQa = (useLocation().state as { from?: string } | null)?.from === 'qa';
  const { profile } = useAuth();
  const confidentialOk = profile?.classifications.includes('Confidential') ?? false;
  const [question, setQuestion] = useState('');
  const [peek, setPeek] = useState<{ id: string; name: string } | null>(null);

  const q = useQuery({
    queryKey: ['project', projectNo],
    queryFn: () => get<ProjectDetail>(`/api/projects/${encodeURIComponent(projectNo)}`),
    retry: (n, err) => !(err instanceof ApiError && err.status === 404) && n < 2,
  });

  if (q.isLoading) return <div style={{ padding: 40 }}><Spinner text="正在载入项目…" /></div>;
  if (q.isError || !q.data) {
    const notFound = q.error instanceof ApiError && q.error.status === 404;
    return (
      <div style={{ padding: 40, maxWidth: 560 }}>
        <ErrorBox message={notFound ? `台账里没有编号为 ${projectNo} 的项目（或不在你的可见范围内）。` : (q.error instanceof ApiError ? q.error.message : '载入失败，请稍后重试')} />
        <div style={{ marginTop: 12 }}><Link to="/projects" style={{ fontSize: 13 }}><Icon name="back" size={13} className="gi l" />返回项目查询</Link></div>
      </div>
    );
  }

  const { row, documents } = q.data;
  const status = row.deliveryStatus ? DELIVERY_LABEL[row.deliveryStatus] ?? row.deliveryStatus : null;
  const dot = row.deliveryStatus === 'InProgress' ? 'var(--accent)' : row.deliveryStatus === 'Delivered' ? 'var(--ok)' : 'var(--ink-4)';
  // 在对话里问：带上项目编号、客户、设备，开一条新对话直接问
  const ctx = `关于项目 ${row.projectNo}（${row.customerName} · ${row.deviceType}${row.deviceModel ? ` ${row.deviceModel}` : ''}）`;
  const askIt = (text: string) => { const t = text.trim(); if (t) nav('/chat', { state: { ask: `${ctx}：${t}` } }); };

  return (
    <div className="pd">
      {/* 项目头：编号、状态、客户和设备；右边在对话里问 */}
      <header className="pd-head">
        <button className="gbtn pd-back" onClick={() => nav(-1)} title="返回" aria-label="返回"><Icon name="back" size={15} /></button>
        <div className="pd-head-t">
          <span className="pd-crumb">{fromQa ? '对话 · 台账查询结果' : <Link to="/projects">项目</Link>}</span>
          <div className="pd-title">
            <span className="m">{row.projectNo}</span>
            {status && <span className="pj-st"><i style={{ background: dot }} />{status}</span>}
            <b>{row.customerName} · {row.deviceType}{row.deviceModel ? ` ${row.deviceModel}` : ''}</b>
          </div>
        </div>
        <button className="pbtn cs-new" onClick={() => nav('/chat', { state: { ask: `${ctx}：先说说这个项目的基本情况和关联资料。` } })}><Icon name="chat" size={14} />在对话里问这个项目</button>
      </header>

      <div className="pd-body">
        {/* 左：台账字段，名字 — 值 */}
        <section className="pd-card pd-info sc">
          <div className="pd-card-h"><b>项目信息</b><span>来自台账，不经模型</span></div>
          <Kv k="客户">{row.customerName}</Kv>
          <Kv k="年份"><span className="m">{row.year}</span></Kv>
          <Kv k="设备类型">{row.deviceType}</Kv>
          <Kv k="设备型号">{row.deviceModel ? <span className="m">{row.deviceModel}</span> : '—'}</Kv>
          <Kv k="规模参数">{row.specParams ?? '—'}</Kv>
          {row.contractAmount != null && (
            <Kv k="合同金额"><span className="m">¥ {row.contractAmount.toLocaleString()}</span> <span className={CLS_PILL.Confidential}>机密</span></Kv>
          )}
          <Kv k="交付状态">{status ?? '—'}</Kv>
          <Kv k="负责人">{row.ownerName ?? '—'}</Kv>
          <Kv k="更新"><span className="m">{row.updatedAt.slice(0, 10)}</span></Kv>
          <p className="pd-note">
            {confidentialOk
              ? '合同金额是机密字段，按角色给；文档仍按整份定密级。'
              : '你的角色看不到合同金额：这一项由服务端直接不给，界面上也不留空位。'}
          </p>
        </section>

        {/* 中：关联文档，点开看原文 */}
        <section className="pd-card pd-docs">
          <div className="pd-card-h"><b>关联文档 · <span className="m">{documents.length}</span> 份</b><span>按你的密级</span></div>
          <div className="pd-docs-l sc">
            {documents.map((d) => (
              <div key={d.docId} className="pd-doc" role="button" tabIndex={0} onClick={() => setPeek({ id: d.docId, name: d.title })}
                onKeyDown={(e) => { if (e.key === 'Enter') setPeek({ id: d.docId, name: d.title }); }}>
                {d.title.includes('.') ? <FileTile name={d.title} size={24} /> : <span className="pd-doc-i"><Icon name="file" size={16} /></span>}
                <span className="pd-doc-t"><b>{d.title}</b><small>{d.docCategory}</small></span>
                <span className={CLS_PILL[d.classification]}>{CLS_LABEL[d.classification]}</span>
                <span className="m pj-mute">{d.uploadedAt.slice(5, 10).replace('-', '/')}</span>
                <button type="button" className="dv-x" title="下载原件" aria-label="下载原件"
                  onClick={(e) => { e.stopPropagation(); void download(`/api/files/${d.docId}`, d.title).catch((err) => alert(err instanceof ApiError ? err.message : '下载失败')); }}>
                  <Icon name="download" size={14} />
                </button>
              </div>
            ))}
            {documents.length === 0 && <div className="pd-empty">这个项目在你的可见范围内没有关联文档。</div>}
          </div>
        </section>

        {/* 右：在这个项目里问 */}
        <section className="pd-card pd-ask">
          <div className="pd-card-h"><b>在这个项目里问</b></div>
          <p className="pd-note" style={{ marginTop: 0 }}>问的时候会带上项目编号、客户和设备；回答带出处，打开对话接着问。</p>
          <form onSubmit={(e) => { e.preventDefault(); askIt(question); }}>
            <textarea className="inp pd-q" rows={4} placeholder="比如：这台的设计温度和材质是多少？" value={question} onChange={(e) => setQuestion(e.target.value)}
              onKeyDown={(e) => { if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing) { e.preventDefault(); askIt(question); } }} />
            <button type="submit" className="pbtn cs-new pd-go" disabled={!question.trim()}><Icon name="up" size={14} />问</button>
          </form>
        </section>
      </div>
      {peek && <DocPreviewModal src={`/api/files/${peek.id}`} fileName={peek.name} onClose={() => setPeek(null)} />}
    </div>
  );
}

function Kv({ k, children }: { k: string; children: React.ReactNode }) {
  return (
    <div className="pd-kv"><span>{k}</span><b>{children}</b></div>
  );
}

// 按原件类型把文件显示出来：Word 还原版式，PDF 交给浏览器自带的查看器，
// 表格出真表格（含多工作表），演示稿按页出文字大纲，其余给下载按钮——
// 看不了就说看不了，不装样子。
//
// 类型按文件头判，不认扩展名：语料是人上传的，名字不可靠。
// zip 家族（docx/xlsx/pptx）再按包内结构细分，都在浏览器里做，不出网也不加转换服务。
// 老格式（Word 97–2003 的 .doc、.ppt、WPS、RTF）浏览器里还原不了，交给服务器上的 LibreOffice 转成 PDF 再看；老的 .xls 浏览器里直接读。
import { useEffect, useRef, useState } from 'react';
import { download, fetchBlob, uploadForBlob, ApiError } from '../lib/api';
import { ErrorBox, Spinner } from './Common';
import { Icon } from './Icons';

/** 把 docx 渲染进指定容器。新的一版画好再整体替换，切换时不白一下。 */
export async function renderDocxInto(blob: Blob, el: HTMLElement) {
  const { renderAsync } = await import('docx-preview');
  const stage = document.createElement('div');
  await renderAsync(blob, stage, undefined, {
    className: 'docx', inWrapper: true, breakPages: true,
    renderHeaders: true, renderFooters: true,
    // 修订（删除线、下划线）也画出来：助手改客户文件时，预览里要看得到改了哪里（批注另外列在上面，见 docxComments）
    renderChanges: true,
  });
  el.replaceChildren(...Array.from(stage.childNodes));
}

async function sniff(blob: Blob): Promise<'pdf' | 'zip' | 'ole' | 'rtf' | 'other'> {
  const head = new Uint8Array(await blob.slice(0, 8).arrayBuffer());
  const s = String.fromCharCode(...head);
  if (s.startsWith('%PDF')) return 'pdf';
  if (head[0] === 0x50 && head[1] === 0x4b) return 'zip';   // docx/xlsx/pptx 都是 zip
  if (head[0] === 0xd0 && head[1] === 0xcf && head[2] === 0x11 && head[3] === 0xe0) return 'ole';   // .doc/.xls/.ppt/WPS 老格式
  if (s.startsWith('{\\rtf')) return 'rtf';
  return 'other';
}

/** Word 里的批注：作者和内容。预览上方列出来，看得到「为什么这么改」。 */
async function docxComments(blob: Blob): Promise<{ author: string; text: string }[]> {
  const JSZip = (await import('jszip')).default;
  const xml = await (await JSZip.loadAsync(blob)).file('word/comments.xml')?.async('string');
  if (!xml) return [];
  const W = 'http://schemas.openxmlformats.org/wordprocessingml/2006/main';
  const doc = new DOMParser().parseFromString(xml, 'application/xml');
  return Array.from(doc.getElementsByTagNameNS(W, 'comment')).map((c) => ({
    author: c.getAttributeNS(W, 'author') ?? '',
    text: Array.from(c.getElementsByTagNameNS(W, 't')).map((t) => t.textContent ?? '').join(''),
  })).filter((c) => c.text.trim());
}

/** zip 包里放的是什么：按 Office 的固定目录判，比扩展名可靠。 */
async function officeKind(blob: Blob): Promise<'docx' | 'xlsx' | 'pptx' | 'other'> {
  const JSZip = (await import('jszip')).default;
  const zip = await JSZip.loadAsync(blob);
  if (zip.file('word/document.xml')) return 'docx';
  if (zip.file('xl/workbook.xml')) return 'xlsx';
  if (zip.folder('ppt/slides')?.file(/slide\d+\.xml$/).length) return 'pptx';
  return 'other';
}

/** 演示稿：浏览器里没有靠谱的版式还原，按页把文字理出来——
    能看清讲了什么，要看版面就下载。第一段当页标题。 */
async function pptOutline(blob: Blob): Promise<{ title: string; lines: string[] }[]> {
  const JSZip = (await import('jszip')).default;
  const zip = await JSZip.loadAsync(blob);
  const files = zip.folder('ppt/slides')?.file(/slide\d+\.xml$/) ?? [];
  const ordered = files.sort((a, b) =>
    (Number(a.name.match(/slide(\d+)/)?.[1]) || 0) - (Number(b.name.match(/slide(\d+)/)?.[1]) || 0));
  const out: { title: string; lines: string[] }[] = [];
  for (const f of ordered) {
    const xml = await f.async('string');
    const doc = new DOMParser().parseFromString(xml, 'application/xml');
    // 一个 <a:p> 是一段，段内可能被拆成多个 <a:t>，拼回去再算一行
    const lines = Array.from(doc.getElementsByTagName('a:p'))
      .map((para) => Array.from(para.getElementsByTagName('a:t')).map((t) => t.textContent ?? '').join('').trim())
      .filter((t) => t.length > 0);
    out.push({ title: lines[0] ?? '（无标题）', lines: lines.slice(1) });
  }
  return out;
}

/** Word 原件里找到引用的那段话：标黄并滚到眼前。找不到就不动（版式还原和解析出来的文字不总是一字不差）。 */
function markInDocx(root: HTMLElement, find: string) {
  const norm = (t: string) => t.replace(/\s+/g, '');
  const target = norm(find).slice(0, 24);
  if (target.length < 4) return;
  const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
  // 先把全文按文本节点拼起来，记住每个节点在拼接串里的位置，跨节点也能找到
  const nodes: { node: Text; start: number }[] = [];
  let all = '';
  for (let n = walker.nextNode(); n; n = walker.nextNode()) {
    const t = norm(n.textContent ?? '');
    if (!t) continue;
    nodes.push({ node: n as Text, start: all.length });
    all += t;
  }
  const at = all.indexOf(target);
  if (at < 0) return;
  const hit = nodes.filter((x) => x.start + norm(x.node.textContent ?? '').length > at && x.start < at + target.length);
  hit.forEach((x) => {
    const mark = document.createElement('mark');
    mark.className = 'fv-hit';
    x.node.parentNode?.insertBefore(mark, x.node);
    mark.appendChild(x.node);
  });
  hit[0]?.node.parentElement?.scrollIntoView({ block: 'center' });
}

/** 打不开时说清楚为什么：系统刚更新过、旧页面去取预览组件取不到的，提示刷新；别的把原因带上，不只说「打不开」。 */
function whyFailed(e: unknown): string {
  const msg = e instanceof Error ? e.message : String(e);
  if (/dynamically imported module|Importing a module script failed|error loading dynamically|Failed to fetch/i.test(msg))
    return '系统刚更新过，这个页面还是旧的：按 Ctrl+F5 刷新页面后再预览';
  return `原件打不开（${msg.slice(0, 120) || '未知原因'}），可以先下载看`;
}

/** 要看的东西在哪：语料给 docId，别处（比如刚译出来的那一版）直接给取文件的地址。
    page / find：从参考资料点进来时，PDF 跳到那一页，Word 找到那段话标黄。 */
export function FileView({ docId, src, fileName, page, find }: { docId?: string; src?: string; fileName: string; page?: number | null; find?: string | null }) {
  const url = src ?? `/api/files/${docId}`;
  const box = useRef<HTMLDivElement>(null);
  const [state, setState] = useState<'loading' | 'converting' | 'docx' | 'pdf' | 'xlsx' | 'pptx' | 'other' | 'fail'>('loading');
  const [pdfUrl, setPdfUrl] = useState<string | null>(null);
  const [sheets, setSheets] = useState<{ name: string; html: string }[]>([]);
  const [sheetAt, setSheetAt] = useState(0);
  const [slides, setSlides] = useState<{ title: string; lines: string[] }[]>([]);
  const [comments, setComments] = useState<{ author: string; text: string }[]>([]);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let alive = true;
    let objUrl: string | null = null;
    setState('loading');
    setError(null);
    void (async () => {
      try {
        const blob = await fetchBlob(url);
        if (!alive) return;
        const kind = await sniff(blob);
        if (!alive) return;
        if (kind === 'pdf') {
          // 一定要标明是 PDF：服务端按「下载」给的类型（octet-stream）原样放进 iframe，浏览器不显示、直接下载，
          // 下载下来的文件名还是一串乱码（临时地址的编号）
          objUrl = URL.createObjectURL(blob.type === 'application/pdf' ? blob : new Blob([blob], { type: 'application/pdf' }));
          setPdfUrl(objUrl);
          setState('pdf');
          return;
        }
        if (kind === 'ole' && /\.(xls|et)$/i.test(fileName)) {
          // 老的 Excel：浏览器里的表格库直接能读
          const XLSX = await import('xlsx');
          const wb = XLSX.read(await blob.arrayBuffer(), { type: 'array' });
          if (!alive) return;
          setSheets(wb.SheetNames.map((name) => ({ name, html: XLSX.utils.sheet_to_html(wb.Sheets[name], { id: `sh-${name}` }) })));
          setSheetAt(0);
          setState('xlsx');
          return;
        }
        if (kind === 'ole' || kind === 'rtf') {
          // 老格式的 Word、PPT、WPS：服务器上转成 PDF 再看（转不了就照旧给下载）
          setState('converting');
          try {
            const form = new FormData();
            form.append('file', blob, fileName);
            const pdf = await uploadForBlob('/api/export/preview-pdf', form);
            if (!alive) return;
            objUrl = URL.createObjectURL(pdf.type === 'application/pdf' ? pdf : new Blob([pdf], { type: 'application/pdf' }));
            setPdfUrl(objUrl);
            setState('pdf');
          } catch (e) {
            if (!alive) return;
            setError(e instanceof ApiError ? e.message : null);
            setState('other');
          }
          return;
        }
        if (kind === 'zip') {
          const office = await officeKind(blob);
          if (!alive) return;
          if (office === 'docx') {
            try {
              if (box.current) await renderDocxInto(blob, box.current);
              const cs = await docxComments(blob).catch(() => []);
              if (alive) { setComments(cs); setState('docx'); }
              if (alive && find && box.current) requestAnimationFrame(() => box.current && markInDocx(box.current, find));
            } catch { if (alive) setState('other'); }
            return;
          }
          if (office === 'xlsx') {
            const XLSX = await import('xlsx');
            const wb = XLSX.read(await blob.arrayBuffer(), { type: 'array' });
            if (!alive) return;
            setSheets(wb.SheetNames.map((name) => ({
              name, html: XLSX.utils.sheet_to_html(wb.Sheets[name], { id: `sh-${name}` }),
            })));
            setSheetAt(0);
            setState('xlsx');
            return;
          }
          if (office === 'pptx') {
            const outline = await pptOutline(blob);
            if (!alive) return;
            setSlides(outline);
            setState('pptx');
            return;
          }
        }
        setState('other');
      } catch (e) {
        if (!alive) return;
        setError(e instanceof ApiError ? e.message : whyFailed(e));
        setState('fail');
      }
    })();
    return () => { alive = false; if (objUrl) URL.revokeObjectURL(objUrl); };
  }, [url, find, fileName]);

  return (
    <div className="fv">
      {state === 'loading' && <div style={{ padding: 14 }}><Spinner text="打开原件…" /></div>}
      {state === 'converting' && <div style={{ padding: 14 }}><Spinner text="老格式的文件，正在转成能在浏览器里看的版式…" /></div>}
      {state === 'fail' && (
        <div style={{ padding: 14 }}>
          <ErrorBox message={error ?? '原件打不开'} />
          <button className="gbtn" style={{ marginTop: 10 }} onClick={() => void download(url, fileName)}>下载原件<Icon name="download" size={13} className="gi" /></button>
        </div>
      )}
      {state === 'pdf' && pdfUrl && <iframe className="fv-pdf" src={page ? `${pdfUrl}#page=${page}` : pdfUrl} title={fileName} />}

      {state === 'xlsx' && sheets.length > 0 && (
        <div className="fv-xl">
          {sheets.length > 1 && (
            <div className="fv-tabs">
              {sheets.map((sh, i) => (
                <button key={sh.name} className={`fv-tab${i === sheetAt ? ' on' : ''}`}
                  onClick={() => setSheetAt(i)}>{sh.name}</button>
              ))}
            </div>
          )}
          {/* sheet_to_html 的产出是本地解析出来的表格标记，不含脚本 */}
          <div className="fv-sheet sc" dangerouslySetInnerHTML={{ __html: sheets[sheetAt].html }} />
        </div>
      )}

      {state === 'pptx' && (
        <div className="fv-ppt">
          <div className="hint" style={{ padding: '10px 14px 0' }}>
            演示稿在浏览器里只还原文字，版面与图请下载原件看。共 {slides.length} 页。
          </div>
          {slides.map((s2, i) => (
            <div key={i} className="fv-slide">
              <div className="fv-slide-n">第 {i + 1} 页</div>
              <div className="fv-slide-t">{s2.title}</div>
              {s2.lines.map((l, j) => <div key={j} className="fv-slide-l">{l}</div>)}
            </div>
          ))}
          <div style={{ padding: '4px 14px 16px' }}>
            <button className="gbtn" onClick={() => void download(url, fileName)}>下载原件<Icon name="download" size={13} className="gi" /></button>
          </div>
        </div>
      )}
      {state === 'other' && (
        <div style={{ padding: 16, textAlign: 'center' }}>
          <div className="hint" style={{ marginBottom: 8 }}>{error ?? '这个格式没法在浏览器里还原版式。'}</div>
          <button className="pbtn" onClick={() => void download(url, fileName)}>
            下载原件<Icon name="download" size={13} className="gi" />
          </button>
        </div>
      )}
      {state === 'docx' && comments.length > 0 && (
        <div className="fv-cmts" aria-label="批注">
          <b>批注 {comments.length} 条</b>
          {comments.map((c, i) => <div key={i} className="fv-cmt"><span>{c.author || '批注'}</span>{c.text}</div>)}
        </div>
      )}
      <div ref={box} className="fv-doc" style={{ display: state === 'docx' ? 'block' : 'none' }} />
    </div>
  );
}

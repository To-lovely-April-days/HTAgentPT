// 教程每一章要的画面：在真界面上照着教程的讲法点一遍，到要的那一刻存一张（t.shot）。
// shot 的第二个参数是这张画面里光标要找的东西：名字（steps.ts 里 to: 用的）→ 元素。
// 界面上的字、类名改了，这里跟着改；数据在 mock.py。
(function () {
  const MB = 1048576;
  const NEW = [['GB 150.3-2024 压力容器 第 3 部分.pdf', 12.6 * MB], ['釜盖法兰计算书.docx', 420 * 1024], ['材料清单.xlsx', 86 * 1024]];
  const make = (t) => ({
    nav: () => t.q('.fs-nav a[href="/files"]'),
    tree: (text) => t.has('.dv-tree .dv-tr-b', text),
    row: (text) => t.has('.dv-list .dv-row', text),
    side: (sel, text) => (text ? t.has('.dv-side ' + sel, text) : t.q('.dv-side ' + sel)),
    upload: () => t.q('[data-guide="upload"]'),
    toast: () => t.q('.dv-toast'),
    /** 文件详情滚到最下面（「换新版本」「删除」那一排在一屏以下）或滚回最上面 */
    async sideTo(bottom) {
      let e = t.q('.dv-side .dv-acts');
      while (e && !(e.scrollHeight > e.clientHeight + 4 && /auto|scroll/.test(getComputedStyle(e).overflowY))) e = e.parentElement;
      if (e) e.scrollTop = bottom ? e.scrollHeight : 0;
      await t.sleep(120);
    },
  });

  window.__scenes = [
    // ── 普通员工张伟：进资料夹、上传、看进度、换新版本和删除、看同事分享的 ──
    { user: 'staff', path: '/chat', file: 'driveFrames.ts', async play(t) {
      const { nav, tree, row, side, upload, toast, sideTo } = make(t);
      const sharedHead = () => t.has('.dv-tree .dv-tl', '分享给我的');
      const listMarks = () => ({ upload: upload(), 'r-wanhua': row('万华'), 'r-binhua': row('滨化'), 'r-zkkl': row('中科科乐'), 'r-nilong': row('尼龙'),
        'tree-all': tree('全部'), 'tree-trash': tree('最近删除'), 'col-status': t.has('.dv-hd span', '状态'), 'col-scope': t.has('.dv-hd span', '谁能查到') });

      // 第 1 章：从左边栏进资料夹
      await t.until(nav, '左边栏的「资料夹」');
      await t.sleep(1500);
      await t.shot('chat', { 'nav-files': nav() });
      await t.click(nav());
      await t.until(() => row('技术协议'), '我的资料夹');
      await t.shot('root', { 'nav-files': nav(), 'tree-me': tree('张伟'), 'tree-xieyi': tree('技术协议'), 'tree-shared': sharedHead(), 'tree-all': tree('全部'),
        'tree-trash': tree('最近删除'), 'row-xieyi': row('技术协议'), hint: t.q('.dv-hint') });
      await t.click(row('技术协议'));
      await t.until(() => row('万华'), '技术协议里的文件');
      await t.shot('xieyi', listMarks());

      // 第 2 章：上传资料、选谁能查到
      await t.choose(t.q('input[type=file][multiple]'), NEW);
      await t.until(() => t.q('.dv-dlg'), '上传的弹窗');
      const opt = (text) => t.has('.dv-dlg .dv-radio', text);
      const dlgMarks = () => ({ 'opt-owner': opt('本人和主管'), 'opt-dept': opt('本部门'), 'opt-depts': opt('指定部门'), 'opt-all': opt('全公司'),
        who: t.q('.dv-dlg .up-who'), 'do-upload': t.q('.dv-dlg-a .pbtn'), dlg: t.q('.dv-dlg') });
      await t.shot('up0', dlgMarks());
      await t.click(opt('本部门'));
      await t.shot('up1', dlgMarks());
      await t.click(t.q('.dv-dlg-a .pbtn'));
      await t.until(() => toast() && /\d+%/.test(toast().textContent), '上传进度');
      await t.shot('uping', { toast: toast() });
      await t.until(() => toast() && toast().textContent.includes('传完了 3 / 3') && row('GB 150.3') && row('材料清单'), '三个都传完', 15000);
      await t.shot('updone', { toast: toast(), 'r-gb': row('GB 150.3'), 'r-falan': row('釜盖法兰'), 'r-cailiao': row('材料清单') });
      await t.click(t.q('.dv-toast .dv-x'));

      // 第 3 章：看审核进度
      await t.shot('list', listMarks());
      await t.click(row('滨化'));
      await t.until(() => side('.dv-steps'), '文件详情');
      await t.shot('binhua', { ...listMarks(), steps: side('.dv-steps'), 'step-review': side('.dv-step', '部门主管审核'), 'step-parse': side('.dv-step', '解析入库') });
      await t.click(row('尼龙'));
      await t.until(() => side('.dv-step', '解析没成功'), '尼龙那份的详情');
      await sideTo(false);
      await t.shot('nilong', { ...listMarks(), 'step-fail': side('.dv-step', '解析没成功'), 'scope-edit': side('.dv-link', '改') });
      await sideTo(true);
      await t.shot('nilong-b', { ...listMarks(), newver: side('.dv-acts button', '换新版本'), 'scope-edit': side('.dv-link', '改'), delete: side('.dv-acts button', '删除') });

      // 第 4 章：换新版本、删除
      await t.click(t.q('.dv-side .dv-x'));
      await t.click(row('万华'));
      await t.until(() => side('.dv-name', '万华'), '万华那份的详情');
      await sideTo(false);
      await t.shot('wanhua', { ...listMarks(), name: side('.dv-name') });
      await sideTo(true);
      await t.shot('wanhua-b', { ...listMarks(), newver: side('.dv-acts button', '换新版本') });
      await t.choose(t.q('.dv-side input[type=file]'), [['万华 500 mL 高压釜技术协议 v4.docx', 3.5 * MB]]);
      await t.until(() => toast() && toast().textContent.includes('传完了 1 / 1') && side('.dv-note'), '新版本传完', 15000);
      await t.click(t.q('.dv-toast .dv-x'));
      await sideTo(false);
      await t.shot('wanhua2', { ...listMarks(), note: side('.dv-note'), 'step-review': side('.dv-step', '部门主管审核'), name: side('.dv-name') });
      await t.click(row('尼龙'));
      await t.until(() => side('.dv-step', '解析没成功'), '尼龙那份的详情');
      await sideTo(true);
      await t.shot('nilong2', { ...listMarks(), delete: side('.dv-acts button', '删除'), foot: side('.dv-foot') });
      await t.click(side('.dv-acts button', '删除'));
      await t.until(() => t.q('.dv-dlg'), '删除前问的那一句');
      await t.shot('del-ask', { 'do-delete': t.q('.dv-dlg-a .pbtn'), dlg: t.q('.dv-dlg') });
      await t.click(t.q('.dv-dlg-a .pbtn'));
      await t.until(() => !row('尼龙') && !t.q('.dv-dlg'), '删掉以后的列表');
      await t.shot('deleted', { 'tree-trash': tree('最近删除'), 'r-wanhua': row('万华'), 'tree-all': tree('全部') });
      await t.click(tree('最近删除'));
      await t.until(() => t.q('.dv-row.trash'), '最近删除');
      await t.shot('trash', { 'tr-nilong': t.q('.dv-row.trash'), restore: t.has('.dv-row.trash button', '找回'), 'tree-trash': tree('最近删除'), 'tree-all': tree('全部') });

      // 第 5 章：看同事分享的资料
      await t.click(tree('技术协议'));
      await t.until(() => row('万华'), '回到技术协议');
      await t.shot('list2', { 'tree-all': tree('全部'), 'tree-shared': sharedHead() });
      await t.click(tree('全部'));
      await t.until(() => t.q('.dv-row.shared:not(.dv-hd)'), '分享给我的');
      await t.shot('shared', { 'sh-0': row('GB 150.1'), 'sh-1': row('操作手册'), 'sh-2': row('选型对照表'), 'tree-all': tree('全部'), 'tree-company': tree('全公司共享'), 'tree-dept': tree('分享给工艺部') });
      await t.click(row('GB 150.1'));
      await t.until(() => side('.dv-sharer'), '分享的详情');
      await t.shot('shared1', { 'sh-0': row('GB 150.1'), sharer: side('.dv-sharer'), why: side('.dv-kv', '分享给'), acts: side('.dv-acts'), foot: side('.dv-foot') });
    } },

    // ── 部门主管王建国：审同事交上来的资料 ──
    { user: 'head', path: '/files', file: 'driveFrames.ts', async play(t) {
      const { row, side } = make(t);
      const review = () => t.q('[data-guide="review"]');
      await t.until(() => t.q('.dv-banner') && review(), '「有几份资料等你审核」');
      await t.shot('rv-home', { banner: t.q('.dv-banner'), 'go-review': t.q('.dv-banner button'), 'tree-review': review() });
      await t.click(review());
      await t.until(() => row('釜盖法兰'), '待我审核的列表');
      await t.shot('rv-list', { 'rv-0': row('釜盖法兰'), 'rv-1': row('滨化'), 'tree-review': review() });
      await t.click(row('釜盖法兰'));
      await t.until(() => side('.dv-review-a') && t.q('.rv-doc .docx'), '审核面板和原文', 15000);
      const panel = () => ({ doc: t.q('.rv-doc'), list: t.q('.rv-list'), who: side('.dv-name'), scope: side('.dv-scopebox'), reason: side('.dv-reason'),
        reject: side('.dv-review-a button', '驳回'), pass: side('.dv-review-a button', '通过并入库'), pos: side('.dv-side-h b') });
      await t.shot('review', panel());
      await t.click(side('.dv-review-a button', '通过并入库'));
      await t.until(() => side('.dv-side-h b') && side('.dv-side-h b').textContent.includes('/ 4') && !t.has('.rv-it', '釜盖法兰') && t.has('.rv-doc .docx', '滨化'), '跳到下一份、原文也换好', 15000);
      await t.sleep(600);
      await t.shot('review2', panel());
    } },

    // ── 张伟开在 RTQEN 桌面客户端里：把文件夹同步到电脑 ──
    { user: 'client', path: '/files', file: 'syncFrames.ts', async play(t) {
      const { tree, row } = make(t);
      const part = (name, sel) => { const r = row(name); return r ? r.querySelector(sel) : null; };
      const mgr = () => t.q('.dv-sy-mgr');
      await t.until(() => mgr() && part('技术协议', '.dv-sy-mark') && part('图纸', '.dv-sy-tog.go'), '带同步标记的文件夹');
      const mine = () => ({ 'sy-mgr': mgr(), 'fold-xieyi': part('技术协议', '.dv-fold'), 'fold-jisuan': part('计算书', '.dv-fold'), 'fold-baojia': part('报价', '.dv-fold'),
        'go-tuzhi': part('图纸', '.dv-sy-tog'), 'sub-tuzhi': part('图纸', '.dv-sub'), 'off-xieyi': part('技术协议', '.dv-sy-tog'), 'tree-sync': tree('本地同步') });
      await t.shot('sy-mine', mine());
      await t.click(part('图纸', '.dv-sy-tog.go'));
      await t.until(() => part('图纸', '.dv-sy-mark.busy'), '图纸开始同步');
      await t.shot('sy-mine2', mine());
      await t.click(mgr());
      const syRow = (name) => t.has('.dv-sy-row', name);
      const act = (name, text) => [...(syRow(name) ? syRow(name).querySelectorAll('.dv-sy-row-a button') : [])].find((b) => b.textContent.includes(text)) || null;
      const tab = (text) => t.has('.dv-sy-tabs button', text);
      await t.until(() => syRow('技术协议') && tab('同步记录'), '同步管理');
      await t.shot('sy-folders', { 'open-xieyi': act('技术协议', '打开本地文件夹'), 'unsync-xieyi': act('技术协议', '取消同步'), 'tab-log': tab('同步记录'), 'tab-settings': tab('设置'),
        pause: t.has('.dv-sy-top-a button', '暂停同步'), cur: t.q('.dv-sy-cur'), 'tree-sync': tree('本地同步') });
      await t.click(tab('同步记录'));
      await t.until(() => t.has('.dv-sy-card', '没同步上的'), '同步记录');
      await t.shot('sy-log', { skipped: t.has('.dv-sy-card', '没同步上的'), pause: t.has('.dv-sy-top-a button', '暂停同步'), 'tab-log': tab('同步记录') });
    } },
  ];
})();

// 使用教程：只讲资料夹。画面是从真界面上取的 1440 × 900 静态画面（driveFrames.ts；「同步到电脑」那一章在 syncFrames.ts，名字以 sy- 开头，
// 只在 RTQEN 桌面客户端里有），按时间线一张张换。画面由 web/scripts/guide-frames.py 生成：界面改了重新跑一遍，这里的步骤跟着核一遍。
// 光标走到画面里标了 data-g 的东西上点一下，点完换成下一张画面；镜头（cam）推近到要看的那一块，字幕讲这一下在干什么。
// 光标的坐标不写死：播放时按 data-g 在画面里量出来（名字在 web/scripts/guide-frames/scenes.js 里定）。

/** 镜头：中心 x、y（画面坐标）和放大倍数，1 = 整屏。 */
export type Cam = [number, number, number];
export interface Beat {
  at: number;
  /** 从这一秒起换成哪张画面 */
  frame?: string;
  /** 光标走到画面里 data-g 是这个名字的东西中间 */
  to?: string;
  /** 或者直接给坐标（画面坐标） */
  cur?: [number, number];
  click?: boolean;
  say?: string;
  cam?: Cam;
}
export type Group = 'enter' | 'drive' | 'review';
export interface Step {
  id: string; group: Group; title: string; dur: number; beats: Beat[];
  /** 只在 RTQEN 桌面客户端里有的功能：浏览器里不列这一章（那里没有这些按钮） */
  clientOnly?: boolean;
  /** 「在真的界面上试试」：按顺序找这些元素，第一个找到的框起来；找不到就先去 path 那一页 */
  tryIt: { sel: string[]; path: 'drive' | 'approvals'; tip: string };
}

export const STAGE_W = 1440;
export const STAGE_H = 900;
export const FULL: Cam = [720, 450, 1];

/** 光标走到 to，停一下点它；给了 frame 就在点完换成那张画面。 */
const tap = (at: number, to: string, frame?: string, more: Partial<Beat> = {}): Beat[] => [
  { at, to, ...more },
  { at: at + 0.85, click: true },
  ...(frame ? [{ at: at + 1.1, frame }] : []),
];

// 画面里几块常看的地方（左边栏 0–220，文件夹那一栏 220–490，右边是列表；选中一份文件后详情在最右边 1142 起）
const NAV: Cam = [200, 330, 1.9];
const TREE: Cam = [420, 360, 1.7];
const TREE_LOW: Cam = [420, 700, 1.7];
const LIST: Cam = [960, 380, 1.3];
const DETAIL: Cam = [1250, 470, 1.5];
const DETAIL_LOW: Cam = [1250, 660, 1.5];
const TOAST: Cam = [1150, 720, 1.6];
const DIALOG: Cam = [720, 450, 1.4];
// 主管审核那一屏：左边一份份、中间原文、右边审核面板，三块一起看
const REVIEW: Cam = [960, 440, 1.45];
// 「同步到电脑」那一章
const SY_LIST: Cam = [800, 330, 1.45];
const SY_PAGE: Cam = [860, 350, 1.25];

export const STEPS: Step[] = [
  {
    id: 'd-enter', group: 'enter', title: '从左边栏进资料夹', dur: 21,
    beats: [
      { at: 0, frame: 'chat', cam: FULL, cur: [760, 560], say: '资料夹在左边栏里，「项目库」下面。' },
      { at: 0.6, cam: NAV },
      ...tap(1.4, 'nav-files', 'root'),
      { at: 3.0, cam: TREE, to: 'tree-me', say: '中间这一栏是文件夹。「我的创建」下面是你自己的资料夹，可以分子文件夹，比如「技术协议」。' },
      { at: 4.4, to: 'tree-xieyi' },
      { at: 7.0, to: 'tree-shared', say: '「分享给我的」是同事分享出来、主管审过的资料，只能看和下载。' },
      { at: 9.8, cam: TREE_LOW, to: 'tree-trash', say: '删掉的进「最近删除」，30 天内能找回。' },
      { at: 12.4, to: 'hint', say: '最下面写着你传的资料交给谁审、审过以后谁能查到。' },
      { at: 15.2, cam: FULL, say: '右边是这个文件夹里的东西。点「技术协议」进去。' },
      ...tap(15.6, 'row-xieyi', 'xieyi'),
      { at: 17.4, cam: LIST, to: 'col-status', say: '每份文件一行：什么时候传的、审核到哪了、谁能查到，一眼看到。' },
    ],
    tryIt: { sel: ['.fs-nav a[href="/files"]', '.app-nv[href="/files"]', '[data-guide="upload"]'], path: 'drive', tip: '点左边的「资料夹」进来。' },
  },
  {
    id: 'd-upload', group: 'drive', title: '上传资料、选谁能查到', dur: 24,
    beats: [
      { at: 0, frame: 'xieyi', cam: FULL, cur: [760, 640], say: '传资料：点右上角「上传文件」，或者直接把文件、整个文件夹拖进来。' },
      { at: 0.5, cam: [1150, 250, 1.6] },
      ...tap(1.6, 'upload', 'up0'),
      { at: 3.0, cam: DIALOG, say: '选好文件，先定传上去后谁能查到。默认「本人和主管」：只有你和部门主管。' },
      { at: 3.8, to: 'opt-owner' },
      ...tap(7.2, 'opt-dept', 'up1', { say: '这批要给部门同事用，就选「本部门」。' }),
      { at: 10.0, to: 'who', say: '左下角写着传完交给谁审：部门主管王建国。范围以后在文件详情里随时能改。' },
      ...tap(13.6, 'do-upload', 'uping'),
      { at: 15.0, cam: TOAST, to: 'toast', say: '右下角看上传进度，传的时候可以接着干别的。' },
      { at: 18.0, frame: 'updone', say: '传完了，三份都交给王建国审核。' },
      { at: 20.4, cam: LIST, to: 'r-falan', say: '列表最上面多了这三份，状态是「待审核」。' },
    ],
    tryIt: { sel: ['[data-guide="upload"]'], path: 'drive', tip: '点这里上传，或把文件拖进下面的列表。' },
  },
  {
    id: 'd-progress', group: 'drive', title: '看审核进度', dur: 24,
    beats: [
      { at: 0, frame: 'list', cam: FULL, cur: [760, 760], say: '「状态」一列写着每份文件走到哪一步了；点一份，右边看详细经过。' },
      { at: 0.8, to: 'col-status' },
      ...tap(3.4, 'r-binhua', 'binhua'),
      { at: 4.8, cam: DETAIL, to: 'step-review', say: '这份传上去了，在等王建国审核。' },
      { at: 7.4, to: 'step-parse', say: '审过以后自动解析入库，然后在助手里就能查到。' },
      { at: 10.4, cam: FULL, say: '没成功的会写清楚为什么。' },
      ...tap(10.8, 'r-nilong', 'nilong'),
      { at: 12.2, cam: DETAIL, to: 'step-fail', say: '这份是扫描件，字没读出来：换一份能选中文字的 PDF 或 Word 再传。' },
      { at: 16.4, frame: 'nilong-b', cam: DETAIL_LOW, to: 'newver', say: '详情往下拉，点「换新版本」把新的那份传上来，不用删了重传。' },
      { at: 20.4, to: 'scope-edit', say: '谁能查到随时能改：点「改」，改了立刻生效。' },
    ],
    tryIt: { sel: ['.dv-list'], path: 'drive', tip: '「状态」一列看审核到哪了；点一份，右边看详情。' },
  },
  {
    id: 'd-version', group: 'drive', title: '换新版本、删除', dur: 25,
    beats: [
      { at: 0, frame: 'list', cam: FULL, cur: [760, 760], say: '文件改了不用删了重传：选中它，在右边点「换新版本」。' },
      ...tap(0.9, 'r-wanhua', 'wanhua'),
      { at: 2.3, cam: DETAIL, to: 'name' },
      { at: 3.6, frame: 'wanhua-b', cam: DETAIL_LOW },
      ...tap(4.2, 'newver', 'wanhua2'),
      { at: 5.6, cam: DETAIL, to: 'note', say: '选好新的那份就传上去了，变成第 4 版，一样交主管审；审过之前旧版照常能查到。' },
      { at: 10.2, cam: FULL, say: '不要的文件：选中，在右边最下面点「删除」。' },
      ...tap(10.6, 'r-nilong', 'nilong2'),
      { at: 12.0, cam: DETAIL_LOW },
      ...tap(12.6, 'delete', 'del-ask'),
      { at: 14.0, cam: [720, 450, 1.6], to: 'dlg', say: '会先问一句：删了库里同时下架，助手里也查不到了。' },
      ...tap(16.8, 'do-delete', 'deleted'),
      { at: 18.2, cam: TREE_LOW, say: '删掉的在「最近删除」里留 30 天。' },
      ...tap(18.8, 'tree-trash', 'trash'),
      { at: 20.4, cam: [960, 260, 1.4], to: 'restore', say: '点「找回」放回原来的文件夹；找回的要重新交主管审核。' },
    ],
    tryIt: { sel: ['[data-guide="acts"]', '.dv-list'], path: 'drive', tip: '选中一份文件，右边这一排能换新版本、删除。' },
  },
  {
    id: 'd-shared', group: 'drive', title: '看同事分享的资料', dur: 20,
    beats: [
      { at: 0, frame: 'list2', cam: FULL, cur: [760, 640], say: '同事分享出来的资料，在中间那一栏的「分享给我的」下面。' },
      { at: 0.5, cam: TREE },
      { at: 1.0, to: 'tree-shared' },
      ...tap(2.6, 'tree-all', 'shared', { say: '点「全部」；红点上的数字是你上次看过之后新分享的。' }),
      { at: 5.6, cam: LIST, to: 'sh-0', say: '谁分享的、分享给谁、什么类型、什么时候，都列着。' },
      { at: 9.0, cam: TREE, to: 'tree-company', say: '也可以只看分享给全公司的，或者只看分享给你们部门的。' },
      { at: 10.6, to: 'tree-dept' },
      { at: 12.4, cam: FULL },
      ...tap(12.6, 'sh-0', 'shared1'),
      { at: 14.0, cam: DETAIL, to: 'why', say: '右边看你为什么能看到、谁审核通过的。' },
      { at: 17.0, to: 'foot', say: '别人分享的只能看和下载；有问题直接找分享的人。' },
    ],
    tryIt: { sel: ['[data-guide="shared"]'], path: 'drive', tip: '同事分享给你的都在这里。' },
  },
  {
    id: 'd-sync', group: 'drive', title: '把文件夹同步到电脑', dur: 32, clientOnly: true,
    beats: [
      { at: 0, frame: 'sy-mine', cam: FULL, cur: [760, 640], say: '在 RTQEN 客户端里，「我的资料夹」最外层的文件夹能同步到这台电脑：电脑上多一份，两边互相跟着变。' },
      { at: 0.6, cam: SY_LIST },
      { at: 4.0, to: 'fold-xieyi', say: '图标右下角带标记的就是同步着的：对勾是同步好了，转圈是正在同步，橙色是有文件没同步上。' },
      { at: 5.6, to: 'fold-jisuan' },
      { at: 6.8, to: 'fold-baojia' },
      ...tap(8.8, 'go-tuzhi', 'sy-mine2', { say: '没同步的后面有「同步到电脑」，点一下就开始。第一次用会先让你看清放在电脑的哪里。' }),
      { at: 11.2, to: 'sub-tuzhi', say: '开始了，名字下面写着「正在同步」。文件多的话要等一会儿，可以接着干别的。' },
      ...tap(14.0, 'sy-mgr', 'sy-folders', { say: '同步得怎么样，点工具条上的「同步管理」看；中间那一栏的「本地同步」是同一个地方。' }),
      { at: 15.6, cam: SY_PAGE },
      { at: 17.0, to: 'open-xieyi', say: '「打开本地文件夹」直接到电脑上那一份：往里放文件、用 Word 改了存，都会自己传上来，和网页上传一样交主管审。' },
      { at: 22.0, to: 'unsync-xieyi', say: '不想同步了点「取消同步」，两边的文件都不会动。' },
      ...tap(25.0, 'tab-log', 'sy-log', { say: '「同步记录」里，没同步上的排在最上面，写着原因。' }),
      { at: 26.8, to: 'skipped' },
      { at: 29.0, to: 'pause', say: '右上角能暂停同步，再点一下接着同步。' },
    ],
    tryIt: { sel: ['.dv-sy-mgr', '[data-guide="sync"]'], path: 'drive', tip: '点这里看哪些文件夹在和这台电脑同步。' },
  },
  {
    id: 'd-review', group: 'review', title: '主管：审核', dur: 30,
    beats: [
      { at: 0, frame: 'rv-home', cam: FULL, cur: [760, 640], say: '部门主管：同事交上来的资料等你审，一进资料夹最上面就有提醒。' },
      { at: 0.6, cam: [960, 230, 1.4], to: 'banner' },
      { at: 3.6, cam: TREE, to: 'tree-review', say: '中间那一栏「审核」下面的「资料」也能进，红点是还有几份没审。' },
      ...tap(6.6, 'tree-review', 'rv-list'),
      { at: 8.0, cam: LIST, to: 'rv-1', say: '等你审的都在这里：谁交的、想分享给谁、什么类型。点一份开始审。' },
      ...tap(11.4, 'rv-0', 'review', { cam: FULL }),
      { at: 12.8, cam: REVIEW, to: 'doc', say: '中间直接看原文，左边一份份切，右边是谁交的、资料类型、分享范围。' },
      { at: 16.8, cam: [1200, 470, 1.45], to: 'scope', say: '范围是交的人自己定的，不用你审；你只看内容对不对、该不该入库。' },
      { at: 20.6, cam: [1200, 680, 1.45], to: 'reason', say: '不对就写一句原因，点「驳回」，交的人会看到。' },
      { at: 22.4, to: 'reject' },
      ...tap(24.4, 'pass', 'review2', { say: '没问题点「通过并入库」，自动跳到下一份。' }),
      { at: 26.8, cam: REVIEW, to: 'pos', say: '通过的自动解析，解析好了大家就能在助手里查到。' },
    ],
    tryIt: { sel: ['[data-guide="review"]'], path: 'drive', tip: '同事交上来等你审的资料在这里。' },
  },
];

export const GROUP_LABEL: Record<Group, string> = { enter: '资料夹', drive: '资料夹', review: '主管' };

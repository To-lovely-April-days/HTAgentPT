// 使用教程：只讲资料夹。画面是设计稿原样生成的 1440 × 900 静态画面（driveFrames.ts），按时间线一张张换；
// 「同步到电脑」那一章是后加的，画面照真界面生成（syncFrames.ts，名字以 sy- 开头），只在 RTQEN 桌面客户端里有。
// 光标走到画面里标了 data-g 的按钮上点一下，点完换成下一张画面；镜头（cam）推近到要看的那一块，字幕讲这一下在干什么。
// 光标的坐标不写死：播放时按 data-g 在画面里量出来，所以设计稿改了重新生成画面，光标照样点得准。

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

// 画面里几块常看的地方
const NAV: Cam = [330, 160, 2];
const TREE: Cam = [250, 330, 1.7];
const DETAIL: Cam = [1250, 480, 1.5];
const TOAST: Cam = [720, 760, 1.5];
// 「同步到电脑」那一章（真界面的画面，位置和上面几块不一样）
const SY_LIST: Cam = [800, 330, 1.45];
const SY_PAGE: Cam = [860, 350, 1.25];

export const STEPS: Step[] = [
  {
    id: 'd-enter', group: 'enter', title: '从顶部菜单进资料夹', dur: 15,
    beats: [
      { at: 0, frame: 'chat', cam: FULL, cur: [760, 560], say: '资料夹在最上面那一排菜单里，「对话」右边。' },
      { at: 0.6, cam: NAV },
      ...tap(1.4, 'nav-资料夹', 'mine'),
      { at: 2.9, cam: TREE, say: '左边是文件夹。「我的资料夹」放你自己传的，下面还能分子文件夹，比如「技术协议」。' },
      { at: 3.4, to: 'tree-xieyi' },
      { at: 6.2, to: 'tree-shared', say: '「分享给我的」是同事分享出来、主管审过的资料，只能看和下载。' },
      { at: 9.2, to: 'tree-trash', say: '删掉的进「最近删除」，30 天内能找回。' },
      { at: 12, cam: FULL, to: 'r-wanhua', say: '右边是这个文件夹里的文件：谁能查到、审核到哪了、第几版，一眼看到。' },
    ],
    tryIt: { sel: ['.fs-nav a[href="/files"]', '.app-nv[href="/files"]', '[data-guide="upload"]'], path: 'drive', tip: '点左边的「资料夹」进来。' },
  },
  {
    id: 'd-upload', group: 'drive', title: '上传资料、选谁能查到', dur: 20,
    beats: [
      { at: 0, frame: 'mine', cam: FULL, cur: [700, 640], say: '传资料：点右上角「上传」，或者直接把文件拖进列表。' },
      { at: 0.5, cam: [1000, 240, 1.7] },
      ...tap(1.3, 'upload', 'up0'),
      { at: 2.7, cam: [720, 470, 1.45], say: '选好文件，先定传上去后谁能查到。默认「本人和主管」。' },
      { at: 3.4, to: 'opt-0' },
      ...tap(6.4, 'opt-1', 'up1', { say: '这批要给部门同事用，就选「本部门」。' }),
      { at: 8.8, say: '下面写着传完交给谁审：部门主管王建国。范围以后在文件详情里随时能改。' },
      ...tap(11.2, 'do-upload', 'uping'),
      { at: 12.6, cam: [900, 720, 1.6], say: '右下角看上传进度，传的时候可以接着干别的。' },
      { at: 15.2, frame: 'updone', say: '传好了，三份都交给王建国审核。' },
      { at: 17.2, cam: [620, 330, 1.4], cur: [480, 300], say: '列表最上面多了这三份，状态是「待审核」。' },
    ],
    tryIt: { sel: ['[data-guide="upload"]'], path: 'drive', tip: '点这里上传，或把文件拖进下面的列表。' },
  },
  {
    id: 'd-progress', group: 'drive', title: '看审核进度', dur: 16,
    beats: [
      { at: 0, frame: 'updone', cam: FULL, cur: [700, 760], say: '点一份文件，右边看它走到哪一步了。' },
      ...tap(0.8, 'r-binhua', 'binhua'),
      { at: 2.2, cam: DETAIL, say: '「经过」一栏：上传了，在等王建国审核，审过以后自动解析入库。' },
      { at: 6.4, cam: FULL, say: '没成功的会写清楚为什么。' },
      ...tap(7.0, 'r-nilong', 'nilong'),
      { at: 8.4, cam: DETAIL, say: '这份是扫描件，字没读出来。换一份能选中文字的 PDF 或 Word，点「换新版本」传上来。' },
      { at: 9.2, to: 'newver' },
      { at: 12.4, to: 'scope-edit', say: '谁能查到随时能改：点「改」，改了立刻生效。' },
    ],
    tryIt: { sel: ['.dv-list'], path: 'drive', tip: '「状态」一列看审核到哪了；点一份，右边看详情。' },
  },
  {
    id: 'd-version', group: 'drive', title: '换新版本、删除', dur: 16,
    beats: [
      { at: 0, frame: 'mine', cam: FULL, cur: [700, 700], say: '文件改了不用删了重传：选中它，点「换新版本」。' },
      ...tap(0.8, 'r-wanhua', 'wanhua'),
      { at: 2.0, cam: DETAIL },
      ...tap(2.7, 'newver', 'wanhua2'),
      { at: 4.0, say: '新版本一样交主管审，审过之前旧版照常能查到。' },
      { at: 7.0, cam: FULL, say: '不要的文件：选中，点「删除」。' },
      ...tap(7.6, 'r-nilong', 'nilong2'),
      { at: 9.0, cam: DETAIL },
      ...tap(9.6, 'delete', 'deleted'),
      { at: 11.0, cam: TOAST, say: '删了库里同时下架，助手里也查不到；点「撤销」马上找回。' },
      { at: 13.6, cam: TREE, to: 'tree-trash', say: '过后想找回，在「最近删除」里，留 30 天。' },
    ],
    tryIt: { sel: ['[data-guide="acts"]', '.dv-list'], path: 'drive', tip: '选中一份文件，右边这一排能换新版本、删除。' },
  },
  {
    id: 'd-shared', group: 'drive', title: '看同事分享的资料', dur: 11,
    beats: [
      { at: 0, frame: 'mine', cam: FULL, cur: [700, 640], say: '同事分享出来的资料，在左边「分享给我的」。' },
      { at: 0.5, cam: TREE },
      ...tap(1.2, 'tree-shared', 'shared'),
      { at: 2.6, cam: FULL, to: 'sh-0', say: '谁分享的、分享给谁、什么时候，都列着；红点是你上次看过之后新分享的。' },
      { at: 6.2, cam: [1250, 420, 1.6], say: '右边看你为什么能看到、谁审核通过的。别人的资料只能看和下载，想改联系分享人。' },
    ],
    tryIt: { sel: ['[data-guide="shared"]'], path: 'drive', tip: '同事分享给你的都在这里。' },
  },
  {
    id: 'd-sync', group: 'drive', title: '把文件夹同步到电脑', dur: 32, clientOnly: true,
    beats: [
      { at: 0, frame: 'sy-mine', cam: FULL, cur: [760, 640], say: '在 RTQEN 客户端里，「我的资料夹」最外层的文件夹能同步到这台电脑：电脑上多一份，两边互相跟着变。' },
      { at: 0.6, cam: SY_LIST },
      { at: 4.0, to: 'fold-xieyi', say: '图标右下角带标记的就是同步着的：对勾是同步好了，转圈是正在同步，橙色是有文件没同步上。' },
      { at: 5.6, to: 'fold-baojia' },
      { at: 6.8, to: 'fold-hetong' },
      ...tap(8.8, 'go-guifan', 'sy-mine2', { say: '没同步的后面有「同步到电脑」，点一下就开始。第一次用会先让你看清放在电脑的哪里。' }),
      { at: 11.2, to: 'sub-guifan', say: '开始了，名字下面写着「正在同步」。文件多的话要等一会儿，可以接着干别的。' },
      ...tap(14.0, 'sy-mgr', 'sy-folders', { say: '同步得怎么样，点工具条上的「同步管理」看；左边栏的「本地同步」是同一个地方。' }),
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
    id: 'd-review', group: 'review', title: '主管：审核', dur: 15,
    beats: [
      { at: 0, frame: 'review', cam: FULL, cur: [700, 640], say: '部门主管：同事交上来的资料在「待我审核」。' },
      { at: 0.6, cam: TREE, to: 'tree-review' },
      { at: 2.8, cam: FULL, to: 'rv-0', say: '一份一份看：中间是文件内容，右边是谁交的、资料类型、谁能查到。' },
      { at: 6.0, cam: [1100, 420, 1.4], to: 'reject', say: '范围是交的人自己定的，你只看内容对不对。不对就驳回，写一句原因，交的人会看到。' },
      ...tap(10.2, 'pass', 'review2', { say: '没问题点「通过并入库」，自动跳到下一份。' }),
      { at: 12.0, cam: TOAST, say: '通过的解析好，大家就能在助手里查到。' },
    ],
    tryIt: { sel: ['.fs-me-btn', '.app-nv[href="/approvals"]', '[data-guide="review"]'], path: 'approvals', tip: '部门主管点左下角自己的名字，菜单里有「审批」。' },
  },
];

export const GROUP_LABEL: Record<Group, string> = { enter: '资料夹', drive: '资料夹', review: '主管' };

// Made from public/theme-guide.md by scripts/works-guide.mjs. Change it there.
export const THEME_GUIDE = `# 主题指南

你要写的是一份 CSS。它会盖在一个已经做好的聊天网页上，只改样子，不改内容和功能。写它的人（你）看不到这个网页，所以下面把结构和可用的类名都列出来了，照着写就行。

## 交回什么

- 一份完整的 CSS，放进一个代码块，不省略、不分段。能发文件就发一个 \`.css\` 文件。以后要改，也给改好的整份。
- 第一行写名称：\`/* 名称：雨夜书房 */\`。
- 总大小 128 KB 以内，一般 200 行就够。

## 规则

- 这份 CSS 排在网页自己的样式后面，按平常的优先级生效。选择器写得和下面列的一样具体，就能盖过原来的。
- \`!important\` 会被去掉，不用写。
- 不能从外面加载任何东西：\`@import\`、\`@font-face\`、\`https://\` 的图片都会被忽略。要图案就用渐变，或者把很小的 SVG 写进 \`url("data:image/svg+xml,…")\`，里面的 \`#\` 要写成 \`%23\`。字体只能用设备上自带的，写进 \`--font\`、\`--serif\`、\`--mono\`，最后留一个 \`sans-serif\` 或 \`serif\` 兜底。
- 规则里不要用反斜杠转义（字符串里可以），也不要用 \`attr()\`，带这些的那一条会被去掉。
- 不能加 HTML 和脚本。装饰用 \`::before\`、\`::after\`，并且加上 \`pointer-events: none\`。

## 先改变量

整个网页的颜色都来自变量。只改变量就能换掉八成的样子，先把它们配好，再去写具体的部位。

变量分两组：\`:root\` 是深色模式，\`:root[data-theme="light"]\` 是浅色模式。用户会来回切换，**两组都要写**。只想做一种样子，就给两组写一样的值。每组里的 \`color-scheme\` 跟着实际的深浅写：两组都是浅色，就都写 \`light\`。

| 变量 | 用在哪 |
| --- | --- |
| \`--bg\` | 最底下的背景，也是手机状态栏的颜色；写成六位的 \`#rrggbb\` |
| \`--nebula-a\` \`--nebula-b\` \`--nebula-c\` | 背景上的三团光晕，不要就写 \`transparent\` |
| \`--star-1\` \`--star-2\` \`--star-3\` \`--stars-opacity\` | 背景上的小星点，不要就把 \`--stars-opacity\` 写成 \`0\` |
| \`--panel\` \`--panel-strong\` | 气泡、卡片、列表的底色；\`-strong\` 用在输入框和小菜单，要更实 |
| \`--glass\` | 顶栏和输入区的底色，后面有模糊 |
| \`--sheet-bg\` \`--scrim\` | 从底部弹出的面板，和它后面的遮罩 |
| \`--input-bg\` | 设置里的输入框 |
| \`--mine\` \`--mine-line\` | 用户自己的气泡：底色和边线 |
| \`--line\` \`--line-soft\` \`--line-dash\` | 边线、更淡的边线（也用作按下和悬停的底色）、虚线 |
| \`--text-1\` 到 \`--text-4\` | 文字，从正文到最次要的时间和占位字 |
| \`--accent\` \`--on-accent\` | 主按钮、开关的底色，和写在上面的字 |
| \`--accent-text\` \`--accent-soft\` | 直接当文字用的强调色（链接、选中），和很淡的强调底色 |
| \`--violet\` \`--violet-text\` | 第二种强调色：语音播放键、「正在输入」 |
| \`--moon\` | 小图标的点缀色 |
| \`--ok\` \`--ok-text\` \`--ok-soft\` \`--err\` \`--err-text\` | 成功和出错 |
| \`--shadow\` | 气泡的阴影 |
| \`--avatar-bg\` \`--avatar-ring\` | 没有头像时的底色，和头像外面那一圈 |
| \`--font\` \`--serif\` \`--mono\` | 正文、名字和标题、代码的字体 |

默认的两组值附在最后，可以当起点。

## 再改部位

**背景**
- \`.sky\`：铺满全屏的背景层，在所有内容后面。\`.sky::before\` 是光晕，\`.sky::after\` 是星点，两个都已经铺满（\`position: absolute; inset: 0\`），可以整个改掉，换成纸纹、网格、远山、海浪，位置和高度随你定。\`.sky::after\` 的透明度跟着 \`--stars-opacity\`，用它画别的就写上 \`opacity: 1\`。
- 用户可以另外放一张壁纸。有壁纸时它盖住 \`.sky\`，气泡和卡片会自动变成不透明的 \`--sheet-bg\`，你不用管。

**顶栏**
- \`.top\`：聊天页的顶栏。里面是 \`.avatar\`（头像）、\`.who .name\`（名字）、\`.who .status\`（名字下面的小字）、\`.icon-btn\`（图标按钮）。
- \`.top.plain\`：其他页面的顶栏，标题是 \`.title\`。

**聊天**
- \`.stream\`：滚动的消息列表。
- \`.row.ai\`、\`.row.me\`：对方和用户自己的一条消息，分别靠左、靠右。
- \`.row.ai .bubble\`、\`.row.me .bubble\`：气泡。对方的一条长回复会拆成连着的几个气泡，第一个是 \`.row.ai .bubble.first\`，最后一个是 \`.row.ai .bubble.last\`，中间的两个类都没有，只有一个气泡时是 \`.first.last\`。改圆角要把这几种都写上。默认贴着自己那一侧的角是方的：对方在左边，用户在右下角。
- \`.bubble .meta\`：气泡右下角的时间。\`.quote\`：引用。
- \`.md\` 里是正文的排版：\`.md code\`、\`.md pre\`、\`.md blockquote\`、\`.md a\`、\`.md table\`。
- \`.typing span\`：「正在输入」的三个点。
- \`.divider\`：居中的日期和提示。\`.window-divider\`：一段聊天结束的分隔线。\`.nudge\`：可以点的提示。
- \`.busy\`：回复上面那一行「思考过程 · 使用工具 2 次」，点开是 \`.busy-list\`。换说法、换成别的样子，看下面「思考和工具那一行」。
- \`.voice\`：语音条，\`.voice .play\` 是播放键，\`.wave i\` 是波形。
- \`.ccard\`：聊天里的卡片（闹钟、线程）。有请求等用户批准的时候，页面只留下你的变量，别的规则先收起来，批完再回来。\`.letter-card\`：交接信。\`.page-card\`：网页和文件。\`.pics button\`：图片。

**思考和工具那一行**

收着的时候是 \`.busy > button\`，正在进行时多一个 \`.live\`。里面从左到右三样：

- \`.mark\`：小图标。换成自己的：\`.busy > button .mark { display: none; }\`，再给 \`.busy > button::before\` 画一个。
- \`.say\`：那几个词。
- \`.chev\`：箭头，展开时转 90 度。

词用变量换，写在 \`:root\` 里，**引号不能少**。没写的照旧。次数写成 \`counter(n)\`：

| 变量 | 什么时候 | 原来 |
| --- | --- | --- |
| \`--word-thinking\` | 正在想 | \`"正在思考…"\` |
| \`--word-thought\` | 想完了 | \`"思考过程"\` |
| \`--word-aside\` | 心声 | \`"心声"\` |
| \`--word-tools\` | 用了几次工具 | \`"使用工具 " counter(n) " 次"\` |
| \`--word-live\` | 还在用工具 | \`"进行中"\` |

点开以后，\`.busy-list\` 里按先后一条一条排，每条是 \`.busy-item\`，想的是 \`.busy-item.thought\`，心声是 \`.busy-item.aside\`，工具是 \`.busy-item.tool\`；前两种的字在 \`p\` 里，工具那行里是 \`.what\`、\`.detail\`、\`.state\`。想做成时间线，就用 \`.busy-item::before\` 画图标、\`.busy-item::after\` 画竖线，最后的「完成」用 \`.busy-list::after\`。

**输入区**
- \`.compose\`：底部整条。\`.field\`：输入框外框，字在 \`.field textarea\`。
- \`.round\`：圆按钮，\`.round.go\` 是发送。\`.tile .sq\`：点加号后出来的那排图标。

**弹出的东西**
- \`.sheet\`：从底部弹出的面板，后面是 \`.scrim\`。面板里的一行是 \`.option\`，当前的是 \`.option.current\`。\`.menu-pop\`：长按消息的菜单。\`.toast\`：一闪而过的提示。

**设置和其他页面**
- \`.page\`：页面。\`.hero\`：最上面的头像和名字。\`.card\`：卡片。\`.list\` 和 \`.li\`：一组列表和里面的一行，\`.li .val\` 是右边的小字。\`.set\`：一行设置。
- \`.btn\`、\`.btn.small\`、\`.btn.primary\`、\`.btn.danger\`：按钮，大多数是 \`.small\`，圆角要和 \`.btn\` 一起改。\`.icon-btn.sm\`：小图标按钮。\`.search\`、\`.inline input\`、\`.card textarea\`：输入框。\`.status-line\`：页面顶上的提示。\`.switch\`：开关。\`.seg\`：几选一的切换，选中的是 \`.seg button[aria-pressed="true"]\`。\`.slide\`：滑杆。\`.pill\`：小标签。

**电脑上**（专门给电脑写的规则都放进 \`@media (min-width: 920px)\`，手机上也有这些类名）
- 左边多一条侧栏：\`.rail\`（手机上是从左边拉出来的抽屉）。最上面的大卡片是 \`.rail-current\`，正在看它时是 \`.rail-current.on\`，名字是 \`.rail-current .name\`；其他的是 \`.rail-item\`。
- 这时聊天的顶栏没有底色，名字在中间的 \`.shell.has-rail .ident\` 里；输入区合成一个框 \`.shell.has-rail > .compose .bar\`，里面的 \`.field\` 没有边线和底色。给 \`.field\` 加了阴影或边线的话，在这里去掉，写到 \`.bar\` 上。
- \`.game\`：边聊边玩时的游戏窗口，\`.game-bar\` 是它的标题栏。里面的游戏会跟着用你的颜色变量，别的样式进不去。
- \`.call-stage\`：通话界面。

## 别弄坏

- 字要看得清：正文和它背后的颜色对比度至少 4.5:1，时间这种小字至少 3:1。深色、浅色都要算。气泡和卡片的底色尽量实，别让背景的花纹穿过字。
- 不要改 \`.shell\`、\`.stream\`、\`.compose\`、\`.page\` 的 \`display\`、\`position\`、\`width\`、\`height\`、\`overflow\`，也不要隐藏任何按钮。布局是网页在管，手机、折叠屏、电脑都靠它。
- 按钮和输入框不要改小，手机上要按得到。输入框的字号不要小于 16px，不然手机会自动放大页面。
- 圆角、边线、阴影、间距、字距、行高、字体、底纹都可以放开改。间距别差太多，窄屏只有 360px 宽。
- 动画只给小装饰用，只动 \`transform\` 和 \`opacity\`，并且放进 \`@media (prefers-reduced-motion: no-preference)\`。

## 交之前看一遍

- 两种模式的变量都写了，\`color-scheme\` 对。
- \`--text-1\` 在 \`--panel\`、\`--mine\`、\`--bg\` 上都看得清，\`--on-accent\` 在 \`--accent\` 上看得清。
- 没有外部链接，没有 \`!important\`，括号都闭合了。

## 默认的变量

\`\`\`css
:root {
  color-scheme: dark;
  --bg: #070a16;
  --nebula-a: rgba(124, 93, 250, .14);
  --nebula-b: rgba(56, 189, 248, .09);
  --nebula-c: transparent;
  --star-1: rgba(255, 255, 255, .85);
  --star-2: rgba(190, 205, 255, .7);
  --star-3: rgba(244, 160, 124, .55);
  --stars-opacity: .9;
  --glass: rgba(7, 10, 22, .6);
  --panel: rgba(21, 27, 54, .62);
  --panel-strong: rgba(23, 29, 58, .94);
  --line: rgba(148, 163, 255, .16);
  --line-soft: rgba(148, 163, 255, .10);
  --line-dash: rgba(148, 163, 255, .32);
  --mine: rgba(244, 160, 124, .16);
  --mine-line: rgba(244, 160, 124, .35);
  --text-1: #eef0ff;
  --text-2: #c9cdea;
  --text-3: #9aa0c8;
  --text-4: #7f85b0;
  --accent: #F4A07C;
  --accent-text: #F4A07C;
  --accent-soft: rgba(244, 160, 124, .12);
  --on-accent: #251304;
  --violet: #8b7cf6;
  --violet-text: #b3a8ff;
  --moon: #F6DDAE;
  --ok: #7BD3A0;
  --ok-text: #a7e6c2;
  --ok-soft: rgba(123, 211, 160, .1);
  --err: #f87171;
  --err-text: #fca5a5;
  --shadow: 0 1px 0 rgba(180, 190, 255, .07) inset, 0 10px 30px rgba(2, 5, 18, .5);
  --avatar-bg: radial-gradient(circle at 35% 30%, #2d2b66, #11142e 72%);
  --avatar-ring: rgba(246, 221, 174, .35);
  --input-bg: #0b0f22;
  --sheet-bg: rgba(17, 21, 44, .98);
  --scrim: rgba(4, 6, 16, .62);
  --font: system-ui, -apple-system, BlinkMacSystemFont, "PingFang SC", "Noto Sans SC", "Microsoft YaHei", "Segoe UI", sans-serif;
  --serif: "Noto Serif SC", "Source Han Serif SC", "Songti SC", "STSong", serif;
  --mono: ui-monospace, SFMono-Regular, Menlo, monospace;
}
:root[data-theme="light"] {
  color-scheme: light;
  --bg: #F8F5EF;
  --nebula-a: rgba(244, 160, 124, .22);
  --nebula-b: rgba(139, 124, 246, .15);
  --nebula-c: rgba(120, 190, 190, .13);
  --star-1: rgba(201, 150, 46, .6);
  --star-2: rgba(139, 124, 246, .45);
  --star-3: rgba(201, 150, 46, .5);
  --stars-opacity: .7;
  --glass: rgba(248, 245, 239, .74);
  --panel: rgba(255, 255, 255, .82);
  --panel-strong: rgba(255, 255, 255, .97);
  --line: rgba(109, 92, 210, .16);
  --line-soft: rgba(109, 92, 210, .10);
  --line-dash: rgba(109, 92, 210, .3);
  --mine: rgba(244, 160, 124, .24);
  --mine-line: rgba(214, 120, 84, .35);
  --text-1: #232437;
  --text-2: #3c3e5c;
  --text-3: #5a5d82;
  --text-4: #666a90;
  --accent: #F4A07C;
  --accent-text: #B0532F;
  --accent-soft: rgba(244, 160, 124, .16);
  --on-accent: #2a1608;
  --violet: #5B4BC4;
  --violet-text: #5B4BC4;
  --moon: #C9962E;
  --ok: #3E9A6A;
  --ok-text: #2c7a52;
  --ok-soft: rgba(62, 154, 106, .1);
  --err: #B23B31;
  --err-text: #B23B31;
  --shadow: 0 1px 0 rgba(255, 255, 255, .7) inset, 0 8px 22px rgba(88, 76, 160, .10);
  --avatar-bg: radial-gradient(circle at 35% 30%, #fff6dc, #e9e2fb 75%);
  --avatar-ring: rgba(201, 150, 46, .45);
  --input-bg: #fff;
  --sheet-bg: rgba(252, 250, 246, .98);
  --scrim: rgba(40, 36, 60, .35);
}
\`\`\`
`;

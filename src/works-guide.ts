// Made from docs/playground-guide.md by scripts/works-guide.mjs. Change it there.
export const WORKS_GUIDE = `# 单文件 HTML 玩法作者指南

给写玩法的 AI 看的。照这一页写出来的 HTML，放进住户的「游乐园」就能玩：用户一边跟住户聊天，一边在旁边的窗口里玩；轮到住户时，住户用自己的人格来下这一步。

## 一、最低要求

一个 \`.html\` 文件，UTF-8，不超过 1 MB，CSS、JavaScript、图和声音都写在里面。普通网页怎么写就怎么写，不用框架，不用引任何库。\`<title>\` 就是它在游乐园里的名字，\`<meta name="description">\` 是名字下面那一行。

它跑在一个隔开的窗口里，所以：

- **没有网络。** 外面的脚本、字体、图片、接口都连不上。需要什么就写进文件里：图用内联 SVG、Canvas、emoji 或 \`data:\`，字体用系统字体，声音用 Web Audio。
- 用不了：弹新窗口、自己跳到别的网页、下载、摄像头麦克风、IndexedDB、Cookie、Service Worker。表单只有 \`submit\` 事件，不会真的提交；点了外面的链接，窗口会先问用户要不要打开。
- Canvas、SVG、WebGL、WebAssembly、Web Audio、\`blob:\` Worker、触摸、键盘、手柄都能用。
- \`alert\` 会变成一条不拦人的提示，\`confirm\`、\`prompt\` 靠重放那次点击来模拟。能用，但最好自己画。
- \`localStorage\` 照常用，会自动存成这个玩法的存档。

## 二、窗口

近两三年的 Chrome、Safari、Firefox 都有人用。窗口的大小随时会变：手机上它在聊天上方，常见是 360×360 到 430×500；电脑和折叠屏上它在聊天旁边，可能又高又窄；也可能铺满。用户会拖分隔线、转屏幕。手机上弹出键盘时窗口大小不变，正在填的输入框会被滚到键盘上面，不用自己处理。

- 用流式布局：\`html, body { height: 100%; margin: 0 }\`，棋盘这类方的用 \`min(100vw, 100vh - 工具条高度)\`，内容多就让页面自己上下滚。
- 监听 \`resize\` 时只重画，不要重开一局。
- 内容多的玩法（卡片、账本、好几个按钮）：中间一块自己滚动，主要的操作按钮固定在底部，窄窗口也够得着。
- 按钮至少 44px 高，点击用 \`click\` 或 \`pointer\` 事件，别只做悬停。画布上要拖动就给它加 \`touch-action: none\`。
- 窗口里已经有标题栏了，页面里不用再写大标题。

可选的声明（不写也能用）：

\`\`\`html
<meta name="resident-window" content="ratio=1/1; min=320x360; open=split; icon=⚫">
\`\`\`

- \`ratio\`：页面最舒服的宽高比（不算窗口的标题栏），用来决定一开始给它多大地方。
- \`min\`：最少要多大。窗口比它小时整页等比缩小，页面里读到的 \`innerWidth\`、\`innerHeight\` 不会小于它。固定尺寸的画布写它的尺寸，比如 \`min=960x540\`。
- \`open\`：\`split\` 跟聊天并排（默认），\`fill\` 一打开就铺满。
- \`icon\`：一个 emoji。

颜色可以跟着住户的界面走。下面这些变量在 \`:root\` 上，换白天黑夜时会变，用 CSS 的地方自己跟着变；画在 Canvas 上的，听 \`window\` 的 \`residenttheme\` 事件重画。写成带默认值的变量，单独打开时也好看：

\`\`\`css
body { background: var(--resident-bg, #0b0f1e); color: var(--resident-text, #eceaf6); }
.card { background: var(--resident-panel, #171c31); border: 1px solid var(--resident-line, #2c3350); }
.go { background: var(--resident-accent, #e8c27a); color: var(--resident-on-accent, #1b1630); }
.dim { color: var(--resident-dim, #a5a3bd); }
\`\`\`

白天的底色大约是 \`#F8F5EF\`，文字 \`#232437\`，夜里是 \`#070a16\` 和 \`#eef0ff\`，两套都要看得清。别的颜色可以用 \`color-mix()\` 从这几个变量里调出来。

## 三、\`window.resident\`（可选）

在住户里打开时，第一段脚本运行前它就在了；单独打开时没有。所以这样写，两边都能跑：

\`\`\`js
const R = window.resident;            // 可能是 undefined
\`\`\`

除了 \`version\`，都是返回 Promise 的方法。失败会 reject 一个带 \`code\` 的 Error。

| 用法 | 做什么 |
| --- | --- |
| \`R.version\` | 协议版本，现在是 \`1\` |
| \`await R.storage.get(key)\` | 读存档，没有就是 \`null\`。值是任意 JSON，读不会失败 |
| \`await R.storage.set(key, value)\` | 存。存好了才返回，存得太勤会等一会儿；超了限额 \`code\` 是 \`full\` |
| \`await R.storage.delete(key)\`、\`await R.storage.keys()\` | 删、列 |
| \`await R.profile()\` | \`{ name, avatar, theme, canPlay }\`：住户的名字、头像（\`data:\` 图或空串）、\`dark\` / \`light\`、能不能请它陪玩（用户关掉了陪玩时是 \`false\`） |
| \`R.event({ text, state, moment })\` | 告诉住户发生了什么，不调用模型，也不会失败 |
| \`await R.play({ … }, { signal })\` | 请住户决定一步，会调用一次模型 |
| \`await R.guests()\` | \`[{ id, name, avatar }]\`：家里还能请来一起玩的其他住户，没有就是 \`[]\`，不会失败。旧版住户没有这个方法，先看它在不在 |

存档每个值最多 256 KB，一共 512 KB、200 个键。\`localStorage\` 和 \`R.storage\` 算在一起，但键各归各的；\`localStorage\` 满了抛 \`QuotaExceededError\`。有变化才存，走一步存一次就够；一直在变的（挂机、养宠物）半分钟存一次，离开多久用时间戳算，别每秒存。只存字符串就用 \`localStorage\`，要知道存好了没有再用 \`R.storage\`。玩法更新时存档会留着，所以给存档写上版本号，新版要读得懂旧的；认不出来的当作没有，重新开始：

\`\`\`js
const save = { v: 1, moves };
\`\`\`

### \`event\`：让住户知道局面

\`\`\`js
R?.event({ text: '第 3 局结束，白棋赢了', state: { round: 3, black: 1, white: 2 }, moment: true });
\`\`\`

- \`text\`：一句话的旁白（最多 300 字），住户会读到，用户挑纪念时也会看到，所以别写“你”“我”，写“用户”和住户的名字。只在有意义的时候发：开局、回合结束、大事、终局。关掉窗口后，住户照这些写一小段这一局的记录，所以怎么结束的一定要发一条。一分钟最多 30 条，一小时最多 300 条，不要每一帧、每次点击都发。
- \`state\`：现在的局面，写给住户看的简短摘要，任意 JSON，超过 2000 字符会截断。只留最新一份，用户在聊天里说到这一局时，住户看得到它。悔棋、改局之后可以只发 \`state\`。
- 用户关掉窗口、或半小时没动静，住户会照着这些经过写一小段记进聊天，之后接着聊就靠它（只打开看了一两分钟的不写）。所以终局、胜负、打的赌要发，不然它回去说不清谁赢了。
- \`moment: true\`：这件事值得纪念。用户以后可以挑着把它留进住户的长期记忆。

### \`play\`：请住户来下这一步

\`\`\`js
const answer = await R.play({
  instruction: '你执白，选一个空位落子',     // 要它决定什么，一两句话
  state: { size: 15, moves: ['H8', 'G7'] },   // 它需要知道的局面
  reply: { move: 'I8' },                      // 想要的回答长什么样：给一个例子
  choices: ['I8', 'H9', 'J10'],               // 可选：几个说得过去的选项，它多半会原样挑一个
  feedback: undefined                         // 可选：上一次的答案为什么不行，一句话
});
// answer 就是照着 reply 的一个对象，外加住户说的一句话：{ move: 'I8', say: '想偷偷连五个？' }
\`\`\`

- 只有 \`instruction\` 必填（最多 2000 字符），整个请求变成 JSON 后不超过 12000 字符。不写 \`reply\` 就只要它说一句话，比如终局时。
- \`reply\` 里写了的键，答案里都会有，所以可有可无的也写上，给它一个“不要”的值（比如 \`offer: '不报价'\`）。住户知道那是例子。\`choices\` 对应哪个键、要选几个，在 \`instruction\` 里说清楚。
- 默认就能请，不用先征得同意。用户可以在窗口的菜单里关掉陪玩，关掉后直接是 \`denied\`。
- 跟用户聊天的和陪玩的是同一个住户：它带着自己的人格和正在聊的那段对话来玩（允许访问外站的页面除外，那种只带人格）。关于这一局，它看到的只有这次请求和最近 8 条经过（\`event\` 的 \`text\`、它自己走的和说的）。它**看不到**画面和源码，所以局面要写清楚：坐标怎么数、谁先手、现在轮到谁、规则要点。
- \`say\` 总是一个字符串，可能是空的。不用你显示，窗口会用住户的头像冒一个气泡；你马上带着 \`feedback\` 再问，上一句就不会冒出来。想自己画就在请求里加 \`quiet: true\`，\`say\` 照样给你。
- 等的时候，窗口的标题栏会写「某某思考中…」。多人局里，如果“正在问谁”本身就泄露消息（比如有人打出一张牌，你只去问要得起的那几家），就在请求里加 \`unnamed: true\`，这一次窗口只写「思考中…」，你自己的页面也别点名。它是保留字段，写布尔值，不会给住户看到；写成别的类型不会报错，真值当 \`true\`。气泡会露出是谁，所以带了它窗口也不替你显示 \`say\`（等于同时写了 \`quiet: true\`），要显示就自己画。
- **自己检查答案。** 窗口只保证它是一个对象、有 \`reply\` 里的那些键；值对不对、在不在 \`choices\` 里都要你查。规则、判定、骰子、发牌、算分全部由你的代码做。答案不合法就带上原因再问，一共问两次，还不行就用你自己的算法走一步：

\`\`\`js
async function askMove() {
  let feedback;
  for (let i = 0; i < 2; i++) {
    const a = await R.play({ instruction, state: board(), reply: { move: 'I8' }, feedback });
    if (legal(a.move)) return a.move;
    feedback = \`\${a.move} 不能下：已经有子了或在棋盘外\`;
  }
  return simpleMove();                        // 本地兜底
}
\`\`\`

- 要请别的住户，看下面「多人局」。
- 每调一次都花用户的钱。只在轮到它做决定、或真想听它说一句的时候才调，一回合一次，不要放进定时器、动画循环，也不要拿它算能用代码算出来的东西。
- 可以取消：传一个 \`AbortSignal\`。用户重开一局、悔棋时记得取消，取消后马上可以再问。
- 一次只能有一个 \`play\` 在进行。它多半几秒就回，最长等两分钟；等的时候把“它在想”画出来，别的按钮照常能用。重新打开时如果正轮到住户，再问一次就行。

\`play\` 失败时看 \`error.code\`，每一种都要能继续玩，都不要自动重试：

| \`code\` | 意思 | 该怎么办 |
| --- | --- | --- |
| \`denied\` | 用户关掉了陪玩，或 \`who\` 指的住户请不来 | 用本地对手，或改成两个人轮流 |
| \`limit\` | 被请的那位今天的次数用完了 | 同上 |
| \`busy\` | 上一次还没回来，问得太快，或这一局已在别的窗口接着玩 | 给一个「再问一次」按钮，或本地走一步 |
| \`timeout\`、\`failed\`、\`format\` | 太久、出错、答得不像样 | 同上 |
| \`cancelled\` | 你自己用 \`signal\` 取消的 | 什么都不用做 |

### 多人局：请别的住户入座

\`play\` 里加上 \`who\`（\`R.guests()\` 给的 \`id\`），这一步就由那位住户来下：用它自己的人格、模型和次数。请求、回答和错误码都跟平时一样，不写 \`who\` 就是这个窗口的住户。\`who\` 是请求里的保留字段，只能是字符串，不会给住户看到；别拿它放游戏自己的数据，写成别的类型会 \`failed\`。

\`\`\`js
const me = R ? await R.profile() : null;                       // 单独打开时没有 R：两座都是本地对手
const guests = R?.guests ? await R.guests() : [];
const seats = [
  { name: '用户', human: true, hand: [] },
  { name: me?.name ?? '电脑甲', bot: !me?.canPlay, hand: [] },                          // 没有 who：窗口的住户
  { name: guests[0]?.name ?? '电脑乙', who: guests[0]?.id, bot: !guests[0], hand: [] }  // 请不到人就用本地对手
];
async function turn(seat) {
  if (seat.human) return waitForUser(seat);
  if (seat.bot) return simpleMove(seat);
  try {
    const a = await R.play({
      who: seat.who,
      instruction: \`你是\${seat.name}，轮到你出牌，不要就回 "过"\`,
      state: { hand: seat.hand, table: lastPlayed, left: seats.map((s) => [s.name, s.hand.length]) },
      reply: { cards: '过' }
    });
    return legal(seat, a.cards) ? a.cards : simpleMove(seat);
  } catch { return simpleMove(seat); }
}
for (let i = 0; !over(); i = (i + 1) % seats.length) { apply(seats[i], await turn(seats[i])); save(); }
\`\`\`

- **每一座只给它该知道的。** 每位是分开问的，\`state\` 里只放它自己的手牌和桌面上公开的东西，别人的手牌只给张数。
- **每次都把这一座要用的整个局面写进 \`state\`。** 住户不记得上一次问过什么，经过也只看得到最近 8 条（\`event\` 和每位走的都算，一条最多 200 字，超出的截掉），不能靠它记牌。
- 每位走的那一步（整个回答）和说的话会进经过，接下来问到的住户看得到，\`event\` 也一样。所以要保密的选择别放进 \`reply\`，也别用 \`event\` 发暗牌。
- 还是一次只能问一位，一位答完再问下一位。每位住户每天的次数各算各的，请来的那位走的算在它自己头上；一位 \`denied\` 或 \`limit\` 了，只把那一座换成本地对手，别的照旧。
- 谁说的话，气泡就用谁的头像。
- 存档里记住每座的 \`id\`，重新打开时再对一遍 \`R.guests()\`：那位可能已经不在了。

没有 \`resident\` 时（单独打开），游戏也要能玩：放一个简单的本地对手，或让两个人轮流。

## 四、收起来的时候

用户会把窗口收成一个小胶囊。那时页面收到标准的 \`visibilitychange\`，\`document.hidden\` 是 \`true\`，动画帧和 \`setInterval\` 会停住，声音会静掉，\`setTimeout\` 照走；回来时接着走。正在等的 \`play\` 不会断。随时可能被关掉，所以每走一步就存一次。

## 五、一个完整的例子

\`\`\`html
<!doctype html>
<html lang="zh-CN">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>猜数字</title>
<meta name="description" content="它想一个数，你来猜">
<meta name="resident-window" content="ratio=4/3; min=300x240; icon=🎯">
<style>
  html, body { height: 100%; margin: 0 }
  body { display: grid; place-content: center; gap: 16px; justify-items: center; font: 16px system-ui;
    background: var(--resident-bg, #0b0f1e); color: var(--resident-text, #eceaf6) }
  form { display: flex; gap: 8px }
  input, button { min-height: 44px; border-radius: 12px; font: inherit; font-size: 16px }
  input { width: 6em; padding: 0 14px; color: inherit; border: 1px solid var(--resident-line, #2c3350); background: var(--resident-panel, #171c31) }
  button { padding: 0 20px; border: 0;
    background: var(--resident-accent, #e8c27a); color: var(--resident-on-accent, #1b1630) }
</style>
</head>
<body>
<p id="say">我想了一个 1 到 100 的数</p>
<form id="ask"><input id="n" inputmode="numeric" autocomplete="off" aria-label="你猜"><button>猜</button></form>
<script>
  const R = window.resident;
  const say = document.getElementById('say');
  let game = JSON.parse(localStorage.getItem('game') || 'null');
  if (!game || game.v !== 1) game = { v: 1, secret: 1 + Math.floor(Math.random() * 100), tries: 0 };
  const save = () => localStorage.setItem('game', JSON.stringify(game));
  save();
  document.getElementById('ask').addEventListener('submit', (event) => {
    event.preventDefault();
    const n = Number(document.getElementById('n').value);
    if (!Number.isInteger(n) || n < 1 || n > 100) { say.textContent = '要 1 到 100 的整数'; return; }
    game.tries += 1;
    const hit = n === game.secret;
    say.textContent = hit ? \`就是 \${n}！猜了 \${game.tries} 次\` : n < game.secret ? '小了' : '大了';
    if (hit) {
      const tries = game.tries;
      game = { v: 1, secret: 1 + Math.floor(Math.random() * 100), tries: 0 };
      R?.event({ text: \`猜中了，用了 \${tries} 次\`, state: { lastTries: tries }, moment: tries <= 5 });
      R?.play({ instruction: \`对方用了 \${tries} 次猜中你想的数，说一句话\`, state: { tries } }).catch(() => {});
    }
    save();
  });
</script>
</body>
</html>
\`\`\`

## 交出去之前对一遍

1. 一个文件，没有外链，浏览器单独打开也能玩。
2. 窗口缩到 320×360、拉到 1200×800，都看得清、点得到。
3. 关掉再打开，局面还在。
4. 住户答错、答慢、不答，游戏都能继续。
5. \`play\` 只在轮到住户、或终局这种值得它说一句的时候调用，没有别的地方会自动调它。
`;

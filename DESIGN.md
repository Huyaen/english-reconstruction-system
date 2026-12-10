---
version: alpha
name: 墨序 · Ink & Type Studio
description: 词间的编辑式语言学习工作台
colors:
  primary: '#203E34'
  canvas: '#F4F0E8'
  paper: '#FDF9F0'
  text: '#242824'
  navigation: '#203E34'
  navigationText: '#FFF9ED'
  action: '#285747'
  brass: '#765725'
  success: '#246346'
  warning: '#79551F'
  error: '#9A4135'
  aiEvidence: '#335B69'
  canvasDark: '#151E19'
  paperDark: '#1B271F'
  textDark: '#F4F0E5'
  navigationDark: '#17291F'
  brassDark: '#DDB977'
  successDark: '#A4D8B5'
  warningDark: '#F0C97A'
  errorDark: '#FFB3A5'
  aiEvidenceDark: '#9DCBDA'
typography:
  title:
    fontFamily: 'Noto Serif CJK SC, Songti SC, STSong, SimSun, serif'
    fontWeight: 400
  reading:
    fontFamily: 'Charter, Iowan Old Style, Palatino Linotype, Georgia, serif'
    fontSize: 1.3125rem
    lineHeight: 1.8
spacing:
  xs: 4px
  sm: 8px
  md: 12px
  lg: 16px
  xl: 22px
  section: 28px
  chapter: 48px
---

# 墨序 · Ink & Type Studio

## 视觉原则

词间是一间用于回忆、阅读和写作的学习工作台。用字号、留白、细线和内容之间的顺序组织信息。每页先回答用户现在可以做什么。今日的当前任务、回忆的单词、阅读的正文和写作的草稿分别承担页面的视觉重心。低密度分区用于长页面，浮层才使用明显的投影。

本文件描述当前视觉规范。旧版契约保存在 [v1.5.1 DESIGN](docs/DESIGN_V1.5.1.md)。页面路径和保留的业务契约见 [全站设计蓝图](docs/INK_STUDIO.md)。

## 主题与语义色

实际取值以 `src/tokens.css` 的 `:root` 和深色主题选择器为准。暖纸色用于外围工作面，`--paper` 用于连续读写。森林绿导航固定产品定位，黄铜用于当前项的刻线和少量英文展示字。深色有独立的纸面、文本、分隔线和状态色。成功、待处理、错误用文字与颜色共同表达。冷青的 `--ai-evidence` 只用于模型生成或推断提示，客观作答和无证据的状态沿用中性色和明确标签。

## 排版和空间

中文页标题使用 `--font-title`，优先使用系统宋体类字形。控件和密集中文信息使用本机无衬线栈。英语单词、书写和正文使用 `--font-reading`，首选 Charter，其后为 Iowan Old Style、Palatino 和 Georgia。阅读正文默认 1.3125rem、1.8 倍行高，正文栏限制长行。时间、用量、进度优先使用等宽数字字形。所有字体均可离线回退。共用间距从 4px 开始，8/12/16px 用于控件和相关文字，22/28/36px 用于区块，48/64/88px 用于页面边距和章节。

## 导航与响应式

桌面是约 192–224px 的导航和最多 1280px 的工作区。低于 961px，主入口在品牌栏下面，次级菜单通过原生展开控件访问。回忆页面工作区宽度上限为 880px，选项随空间从两列变为单列。阅读正文以 68ch 为上限，导航可收起，旁注以浮层打开。写作的初稿与反馈可并排，窄屏按阅读顺序排列。长表格在自身容器滚动，页面外壳不可横向溢出。当前入口用 `aria-current`、文本颜色和刻线共同表示。常用导航与主要按钮至少 44px，键盘使用可见焦点，原生对话框有可读名称和可键盘关闭的操作。

## 交互和动效

今日任务真实变更时，Expressive 在标题上执行 245ms 的短位移和淡入；Focus 完成计数变化时只做 140ms 的淡入。Reduced Motion 由系统偏好接管，计划、判定与状态文本仍即时更新。正文和持续输入期间保持静止。禁止持续的装饰动画、截屏转场、WebGL、动态背景模糊和干扰答题的动效。保留已有暂停、键盘作答、焦点恢复、离线和本地存储降级路径。启停备份、保存草稿和调用 AI 的状态必须和真实生命周期一致。

## 学习状态

今天首屏使用当前任务、实际进度和可用的薄弱词证据。选项判定以“你的选择”“正确答案”“记忆判定”和实际复习日期表述。写作的批注来源分为 AI 判断、表达建议、本地格式检查及需人工核对的本地启发式提示。草稿和初稿完全相同、引文与范围相符时才允许定位。提示消息在窄屏进入页面流，避免覆盖训练控件。

## 数据边界

UI 不推断额外的分数和掌握率，不改变作答、调度、证据、成本和备份状态的数据来源。DB9、词条 ID、DeepSeek 和备份服务均沿用原流程。正式环境发布前验证真实备份，浏览器测试使用隔离地址和数据库。

## GitHub 产品展示

封面沿用森林绿、暖纸白、墨黑和黄铜刻线。中英文采用各自的系统衬线回退，书脊与两栏活页建立视觉层次。浅色与深色使用独立 SVG。截图统一以实际正式构建、隔离数据和同一桌面视口呈现。素材在 [docs/assets](docs/assets)，页面样张见 [产品展示](docs/showcase.md)。

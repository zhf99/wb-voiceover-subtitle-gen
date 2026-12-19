/* ============================================================
 * 人味引擎 HumanVoice Engine v1.0
 * 纯本地、零依赖、零接口。所有分析在浏览器内完成。
 * 模块：文本切分 / 统计 / 人味指纹 / 口播转写 / AI味诊断 / 画面处方
 * ============================================================ */
(function (root) {
  'use strict';

  var E = {};

  /* ---------------- 基础工具 ---------------- */

  var CJK_RE = /[\u4e00-\u9fa5]/;
  var DIGIT_RE = /[0-9０-９]/;

  function isCJK(ch) { return !!ch && CJK_RE.test(ch); }

  // 只数汉字与数字（中文口播按字计时）
  function charCount(s) {
    if (!s) return 0;
    var m = s.match(/[\u4e00-\u9fa5]|[0-9０-９]/g);
    return m ? m.length : 0;
  }

  function visibleLen(s) { return (s || '').replace(/\s/g, '').length; }

  function clamp(n, a, b) { return Math.max(a, Math.min(b, n)); }

  function round(n, d) { var p = Math.pow(10, d || 0); return Math.round(n * p) / p; }

  function mean(arr) { if (!arr.length) return 0; var s = 0; for (var i = 0; i < arr.length; i++) s += arr[i]; return s / arr.length; }

  function median(arr) {
    if (!arr.length) return 0;
    var a = arr.slice().sort(function (x, y) { return x - y; });
    var m = Math.floor(a.length / 2);
    return a.length % 2 ? a[m] : (a[m - 1] + a[m]) / 2;
  }

  function stdev(arr) {
    if (arr.length < 2) return 0;
    var m = mean(arr), s = 0;
    for (var i = 0; i < arr.length; i++) s += (arr[i] - m) * (arr[i] - m);
    return Math.sqrt(s / arr.length);
  }

  function countMatches(str, re) {
    var m = str.match(re);
    return m ? m.length : 0;
  }

  function roundList(arr, d) {
    return arr.map(function (x) { return round(x, d || 1); });
  }

  // 中文数字 + 量词（真人写东西常常用「三千块」「十一年」而不是 3000）
  var CN_NUM_RE = /[零一二三四五六七八九十百千万亿两]{1,6}(?:多|来|几)?(?:个|岁|块|元|毛|人|家|单|条|次|天|年|月|日|号|点|斤|米|公里|倍|秒|小时|分钟|位|张|份|层|种|杯|台|本|名|辆|套|件|遍|轮|页|桌)/g;

  // 这些不算"具体信息"，是口语里的虚指
  var CN_NUM_SKIP = ['一个', '一些', '一点', '一下', '一起', '一样', '一直', '一定', '一般', '一种', '一切', '一部分', '一次', '一层', '一层层', '一点儿'];

  function countConcrete(text) {
    var s = String(text || '');
    var d = countMatches(s, /[0-9０-９]/g);
    var cn = 0;
    var m;
    CN_NUM_RE.lastIndex = 0;
    while ((m = CN_NUM_RE.exec(s)) !== null) {
      if (CN_NUM_SKIP.indexOf(m[0]) < 0) cn++;
    }
    var time = countMatches(s, /(去年|今年|明年|上个?月|这周|上周|昨天|今天|前天|早上|中午|晚上|月初|年底|季度)/g);
    return { digits: d, cnNum: cn, time: time, total: d + cn + time };
  }

  // 语种判断：英文稿子走中文规则只会给出错的结论，必须让引擎自己知道
  function langOf(text) {
    var s = String(text || '');
    var cjk = countMatches(s, /[\u4e00-\u9fa5]/g);
    var latin = countMatches(s, /[A-Za-z]/g);
    if (latin > 40 && latin > cjk * 4) return 'en';
    return 'zh';
  }

  /* ---------------- 文本切分 ---------------- */

  var SENT_END = '。！？!?…';

  function splitParagraphs(text) {
    return String(text || '')
      .replace(/\r\n/g, '\n')
      .split(/\n+/)
      .map(function (p) { return p.trim(); })
      .filter(function (p) { return p.length > 0; });
  }

  function splitSentences(text) {
    var out = [], buf = '';
    var s = String(text || '');
    for (var i = 0; i < s.length; i++) {
      var c = s[i];
      buf += c;
      if (SENT_END.indexOf(c) >= 0) {
        // 吞掉连续标点与收尾引号
        while (i + 1 < s.length && (SENT_END.indexOf(s[i + 1]) >= 0 || '”"』」）)】'.indexOf(s[i + 1]) >= 0)) {
          buf += s[++i];
        }
        if (buf.trim()) out.push(buf.trim());
        buf = '';
      } else if (c === '\n') {
        if (buf.trim()) out.push(buf.trim());
        buf = '';
      }
    }
    if (buf.trim()) out.push(buf.trim());
    return out;
  }

  // 按逗号级切成分句（用于节奏分析）
  function splitClauses(sentence) {
    return String(sentence || '')
      .split(/[，,、；;：:]/)
      .map(function (s) { return s.replace(/[。！？!?…”"』」）)】\s]/g, '').trim(); })
      .filter(Boolean);
  }

  /* ---------------- 词库 ---------------- */

  /* 口语化替换分三类：
   * A. PHRASE_RULES —— 结构级重写，先跑，质量最高
   * B. SAFE_MAP     —— 整词替换，几乎不会改坏语义
   * C. TONE_MAP     —— 改语气的整词替换（level 2 起）
   * D. JARGON_MAP   —— 行业黑话降温（level 3）
   * 单字替换一律不做：中文里单字换错率太高。
   */

  var PHRASE_RULES = [
    // 覆盖「随着X的（不断/快速…）发展/进步/提升」：副词可选、谓语扩展。
    // 必须与 opener 兜底正则 /^随着…(的|不断)/ 对齐——否则删掉「在当今…」后残留的「随着…」会被复查判成新命中，越改越像 AI。
    { re: /随着([^，。；！？]{2,16})的(?:不断|快速|飞速|持续|迅猛|进一步)?(发展|进步|提升|变化|深化)/g,
      to: function (m, subject, verb) { return '这几年' + subject + verb + '得很快'; }, lv: 1, label: '「随着……的发展/进步」' },
    { re: /在当今[^，。；！？]{0,10}[下中里]?[，,]?/g, to: '', lv: 1, label: '「在当今……下」' },
    { re: /正?以(前所未有|惊人|极快|飞快|迅猛)的?速度/g, to: '正在快速', lv: 1, label: '「以……的速度」' },
    { re: /(成为|成为了|是)(推动|促进|实现)高质量发展的重要(引擎|抓手|支撑|动力)/g, to: '成了主要推手', lv: 1, label: '「高质量发展的重要引擎」' },
    { re: /改变着/g, to: '改变', lv: 1, label: '「改变着」进行体' },
    { re: /在一定程度上[，,]?/g, to: '', lv: 2, label: '「在一定程度上」' },
    { re: /发挥着?越来越重要的作用/g, to: '作用越来越大', lv: 1, label: '「发挥越来越重要的作用」' },
    { re: /越来越重要的作用/g, to: '作用越来越大', lv: 1, label: '「越来越重要的作用」' },
    { re: /交由/g, to: '交给', lv: 1, label: '「交由」' },
    // 保留「的」：前所未有机遇→少见的机遇（不是「少见机遇」）；句尾则去掉「的」
    { re: /前所未有(的)?/g, to: function (m, de, off, s) {
        var next = s.charAt(off + m.length);
        return (de || /[\u4e00-\u9fa5]/.test(next)) ? '少见的' : '少见';
      }, lv: 2, label: '「前所未有」' },
    { re: /在这个[^，。；！？]{0,12}的时代[，,]?/g, to: '', lv: 1, label: '「在这个……的时代」' },
    { re: /众所周知[，,]?/g, to: '', lv: 1, label: '「众所周知」' },
    { re: /(进行|作出|加以)(分析|研究|讨论|评估|测试|梳理|排查|处理|沟通|汇报|说明|确认|对比|统计|检查|调整|决定|判断|回应|安排)/g, to: '$2', lv: 1, label: '「进行＋动词」' },
    { re: /进行(数据|用户|市场|成本|竞品|流量|销售)?(分析|统计)/g, to: '分析一遍$1', lv: 2, label: '「进行＋定语＋分析」' },
    { re: /(形成|打造|建立|构建)了?([^，。；！？]{0,8})的?闭环/g, to: function (m0, verb, mid) {
        var x = String(mid || '').replace(/^(完整|整个|全部|全)?的?/, '');
        x = x.replace(/的$/, '');
        return x ? '把' + x + '串成一条线' : '把整条线串起来';
      }, lv: 2, label: '「形成……闭环」' },
    { re: /对于([^，。；！？]{2,14})而言/g, to: '对$1来说', lv: 1, label: '「对于……而言」' },
    { re: /起到([^，。；！？]{0,10})的作用/g, to: '$1', lv: 1, label: '「起到……的作用」' },
    { re: /具有一定的?/g, to: '有点', lv: 1, label: '「具有一定的」' },
    { re: /在([^，。；！？]{2,10})方面/g, to: '$1上', lv: 2, label: '「在……方面」' },
    { re: /^\s*一定程度上[，,]?/gm, to: '', lv: 2, label: '「一定程度上」句首' },
    { re: /发挥着?([^，。；！？]{0,6})的?重要作用/g, to: '在$1上挺有用', lv: 3, label: '「发挥……作用」' },
    { re: /发挥着?重要作用/g, to: '挺有用', lv: 3, label: '「发挥作用」' },
    { re: /基于([^，。；！？]{2,12})的?/g, to: '根据$1', lv: 2, label: '「基于……」' },
    { re: /针对([^，。；！？]{2,12})/g, to: '对$1', lv: 2, label: '「针对……」' },
    { re: /从而/g, to: '这样才能', lv: 2, label: '「从而」' },
    { re: /进而/g, to: '然后再', lv: 2, label: '「进而」' },
    { re: /(不断|持续)(提高|增长|扩大|提升|增加|上升|下降|减少|变化)/g, to: '一直在$2', lv: 2, label: '「不断/持续＋动词」' },
    { re: /(不断|持续)(深化|推进|加强|优化|改进|完善|推动)/g, to: '接着$2', lv: 2, label: '「不断/持续＋动词」' },
    { re: /进一步(?=[\u4e00-\u9fa5]{2})/g, to: '', lv: 2, label: '「进一步」' },
    { re: /之所以([^，。；！？]{2,20})的原因/g, to: '之所以$1', lv: 1, label: '「之所以……的原因」' },
    { re: /在[^，。；！？]{0,6}过程中/g, to: '的时候', lv: 2, label: '「在……过程中」' },
    { re: /值得(?:深入|进一步)?(?:思考|关注|探讨|重视)的?(?:问题|课题)/g, to: '值得好好想想的问题', lv: 2, label: '「值得深入思考的问题」' },
    { re: /并非一蹴而就/g, to: '不是一下子就能成', lv: 1, label: '「并非一蹴而就」' },
    { re: /一蹴而就/g, to: '一下子做成', lv: 2, label: '「一蹴而就」' },
    { re: /方能/g, to: '才能', lv: 1, label: '「方能」' },
    { re: /为([^，。；！？]{2,10})提供(了)?/g, to: '给$1提供$2', lv: 2, label: '「为……提供」' },
    { re: /综上所述[，,]?/g, to: '', lv: 2, label: '「综上所述」' },
    { re: /总而言之[，,]?/g, to: '', lv: 2, label: '「总而言之」' },
    { re: /毋庸置疑[，,]?/g, to: '', lv: 1, label: '「毋庸置疑」' },
    { re: /不可否认[，,]?/g, to: '', lv: 1, label: '「不可否认」' },
    { re: /在一定程度上/g, to: '', lv: 3, label: '「在一定程度上」' },
    // opener 对齐兜底：上面没覆盖到的句首「随着……的/不断……」，统一换成「这几年……」。
    // 放在词库最后，只处理句首，避免动到句中的正常「随着」。
    { re: /^随着([^，。；！？]{2,14})(?:的|不断|持续)/gm, to: '这几年$1', lv: 1, label: '句首「随着……」' }
  ];

  var SAFE_MAP = [
    ['截至目前', '到现在', 1],
    ['在此基础上', '在这个基础上', 1],
    ['除此之外', '别的', 1],
    ['此外', '还有', 1],
    ['然而', '但', 1],
    ['因此', '所以', 1],
    ['以及', '和', 1],
    ['并且', '而且', 1],
    ['由于', '因为', 1],
    ['极为', '特别', 1],
    ['十分', '很', 1],
    ['较为', '比较', 1],
    ['颇为', '挺', 1],
    ['具备', '有', 1],
    ['拥有', '有', 1],
    ['具有', '有', 1],
    ['存在着', '有', 1],
    ['实现了', '做到了', 1],
    ['成为了', '变成了', 1],
    ['不仅仅', '不只是', 1],
    ['使得', '让', 1],
    ['并非', '不是', 1],
    ['以免', '免得', 1],
    ['否则', '不然', 1],
    ['目前', '现在', 1],
    ['此前', '之前', 1],
    ['随后', '然后', 1],
    ['立即', '马上', 1],
    ['大约', '差不多', 1],
    ['例如', '比如', 1],
    ['诸如', '比如', 1],
    ['旨在', '就是想', 2],
    ['致力于', '一直在', 2],
    ['若干', '几个', 1],
    ['众多', '很多', 1],
    ['大量', '很多', 1],
    ['显著', '明显', 1],
    ['迅速', '快速', 1],
    ['后续', '后面', 1],
    ['前期', '之前', 1],
    ['需要注意的是', '要注意', 1],
    ['根据相关规定', '按规定', 1],
    ['甚至于', '甚至', 1],
    ['假如', '要是', 1],
    ['务必', '一定要', 1],
    ['切勿', '别', 1],
    ['尽快', '早点', 1],
    ['共计', '一共', 1],
    ['约为', '大概', 1]
  ];

  // 替换禁区：某些词在特定搭配里不能动，动了就是病句
  var GUARD = {
    '十分': { before: '一二三四五六七八九十几两半', after: '钟之秒分点' },
    '赋能': { after: '人一员团队客商伙伴道户渠线' },
    '打造': { after: '者造' },
    '在于': { before: '关键所' },
    '具有': { before: '拥占' },
    '后续': { after: '期' },
    '大量': { before: '重大' },
    '显著': { after: '著' },
    '使得': { after: '用' },
    '落地': { after: '页窗牌' },
    '布局': { after: '图' },
    '深耕': { after: '细' },
    '构建': { after: '者' },
    '维度': { before: '三多两' },
    '抓手': { after: '子' }
  };

  var TONE_MAP = [
    ['综上所述', '说白了', 2],
    ['与此同时', '同时', 2],
    ['值得注意的是', '注意', 2],
    ['由此可见', '能看出来', 2],
    ['不难发现', '能看出来', 2],
    ['换言之', '换句话说', 2],
    ['倘若', '要是', 2],
    ['暂未', '还没', 2]
  ];

  var JARGON_MAP = [
    ['具有重要意义', '很重要', 3],
    ['发挥着重要作用', '挺有用', 3],
    ['发挥重要作用', '挺有用', 3],
    ['充分体现', '能看出来', 3],
    ['全面提升', '整体提高', 3],
    ['有效促进', '帮着', 3],
    ['助力', '帮着', 3],
    ['抓手', '切入点', 3],
    ['链路', '流程', 3],
    ['维度', '角度', 3],
    ['打通', '连起来', 3],
    ['颗粒度', '细到什么程度', 3],
    ['打造', '做', 3],
    ['构建', '搭', 3],
    ['彰显', '显出', 3],
    ['深耕', '一直在做', 3],
    ['布局', '铺开', 3],
    ['落地', '真正用起来', 3],
    ['迭代', '改版', 3],
    ['范式', '套路', 3],
    ['加持', '帮衬', 3],
    ['底层逻辑', '真正的原因', 3],
    ['多维度', '从几个角度', 3],
    ['全方位', '各个方面', 3],
    ['深层次', '根子上', 3],
    ['保驾护航', '兜底', 3]
  ];

  // 空泛拔高（诊断用，附建议）
  var INFLATE = [
    ['具有重要意义', '很重要'],
    ['发挥着重要作用', '确实有用'],
    ['发挥重要作用', '确实有用'],
    ['至关重要', '很要紧'],
    ['不可或缺', '少不了'],
    ['深远影响', '影响不小'],
    ['全面提升', '整体提高'],
    ['有效促进', '帮着'],
    ['充分体现', '能看出来'],
    ['彰显', '显出'],
    ['赋能', '帮着'],
    ['助力', '帮'],
    ['新高度', '更高的水平'],
    ['新篇章', '新的一页'],
    ['里程碑', '一个节点'],
    ['全方位', '各个方面'],
    ['多维度', '从几个角度'],
    ['深层次', '根子上'],
    ['核心要素', '关键的那几样'],
    ['底层逻辑', '真正的原因'],
    ['范式', '套路'],
    ['加持', '帮衬'],
    ['保驾护航', '兜底'],
    ['注入新动能', '添了把劲'],
    ['注入活力', '带来活力'],
    ['打造标杆', '做成样板'],
    ['树立典范', '做成样板'],
    ['迈向新台阶', '往上走一步'],
    ['砥砺前行', '接着干'],
    ['行稳致远', '走得稳一点'],
    ['久久为功', '慢慢磨'],
    ['踔厉奋发', '使劲干'],
    ['守正创新', '守本分再改'],
    ['高度重视', '很当回事'],
    ['顶层设计', '总体的打算'],
    ['形成合力', '一起使劲'],
    ['精准施策', '对症下药'],
    ['一体推进', '一起做'],
    ['持续赋能', '一直帮着']
  ];

  // 官腔四字词的口语版：lv2 就换掉，不必等到最狠档
  var GOV_CLICHE = [
    ['砥砺前行', '接着干'],
    ['行稳致远', '走得稳一点'],
    ['久久为功', '慢慢磨'],
    ['踔厉奋发', '使劲干'],
    ['守正创新', '守本分再改'],
    ['顶层设计', '总体的打算'],
    ['形成合力', '一起使劲'],
    ['精准施策', '对症下药'],
    ['一体推进', '一起做'],
    ['高度重视', '很当回事'],
    ['扎实推进', '一点点做'],
    ['深入推进', '往深里做'],
    ['全面贯彻', '照着做']
  ];

  // 官腔四字词、报告体，单独成一条诊断规则（比"拔高词"更特指）
  var GOVSPEAK = ['砥砺前行', '行稳致远', '久久为功', '踔厉奋发', '守正创新', '顶层设计', '形成合力', '精准施策', '一体推进', '高质量发展', '高度重视', '扎实推动', '深入推进', '全面贯彻'];

  // 营销/电商套话（带货文案的高发区）：[AI 套话, 口语替换]。长的排前面，替换后才不会留下病句。
  var MARKET_CLICHE = [
    ['能够为用户带来更好的体验', '用起来更顺手'],
    ['为用户带来更好的体验', '用起来更顺手'],
    ['带来更好的体验', '用起来更顺手'],
    ['采用了先进的技术', '用了些技术'],
    ['采用先进的技术', '用了些技术'],
    ['具有高效、便捷、安全等特点', '快、方便，也还安全'],
    ['高效、便捷、安全', '快、方便、也还安全'],
    ['是您的最佳选择', '可以看看这款'],
    ['是最佳选择', '可以看看'],
    ['最佳选择', '更适合的选择'],
    ['不容错过', '可以试试'],
    ['值得信赖', '还算靠谱'],
    ['品质保证', '质量还行'],
    ['品质保障', '质量还行'],
    ['极致体验', '用着挺顺'],
    ['颠覆性的', '挺不一样的'],
    ['革命性的', '变化挺大的'],
    ['遥遥领先', '走得靠前'],
    ['行业领先', '做得比较早'],
    ['国际领先', '在国际上还行'],
    ['全网第一', '网上卖得比较好'],
    ['销量冠军', '卖得比较好'],
    ['一站式', '一次就能'],
    ['匠心', '用心'],
    ['爆款', '卖得好的'],
    ['必买', '可以看看'],
    ['完美', '挺好']
  ];

  // 抽象名词：出现这些又没有具体信息的句子，才判「信息空转」
  var ABSTRACT = ['价值', '意义', '效率', '能力', '水平', '方式', '模式', '机制', '体系', '生态', '趋势', '格局', '维度', '层面', '领域', '边界', '动能', '红利', '抓手', '路径', '理念', '格局', '优势', '策略', '思维'];

  var CLICHE_OPEN = [
    '在当今社会', '在当今时代', '随着科技的飞速发展', '随着科技的不断发展',
    '随着社会的不断发展', '随着互联网的普及', '众所周知', '毋庸置疑', '不可否认',
    '在这个信息爆炸的时代', '在这个快速变化的时代', '近年来，随着', '当今世界'
  ];

  var CONNECTIVES = [
    '此外', '然而', '因此', '同时', '综上', '值得注意的是', '总的来说', '与此同时',
    '首先', '其次', '再次', '最后', '另外', '总之', '换言之', '也就是说',
    '由此可见', '不难发现', '事实上', '与此同时', '在此基础上', '相较之下'
  ];

  var FILLERS = ['啊', '呢', '吧', '嘛', '呀', '哦', '噢', '哈', '哎', '唉', '嗯', '呗', '啦', '咯', '哟', '哇', '额'];

  var PRONOUN_FIRST = ['我', '我们', '咱们', '俺', '咱'];

  // 翻译腔 / 名词化过重
  var TRANSLATIONESE = [
    { re: /对于[^。！？，]{0,12}而言/g, name: '「对于……而言」句式', fix: '把它改成「对谁来说」或者直接说主语' },
    { re: /被[^。！？，]{0,8}所[^。！？，]{0,6}/g, name: '「被……所……」句式', fix: '直接说主动语态，谁做的就说谁' },
    { re: /基于[^。！？，]{0,10}的/g, name: '「基于……的」定语前置', fix: '拆成两句话，先说依据，再说结论' },
    { re: /在[^。！？，]{0,8}方面/g, name: '「在……方面」', fix: '直接说事，去掉这个壳' },
    { re: /起到[^。！？，]{0,10}的作用/g, name: '「起到……的作用」', fix: '用一个动词顶替：帮了、挡住了、省了' },
    { re: /具有一定的/g, name: '「具有一定的」', fix: '说「有点」或者直接给程度' },
    { re: /起到了[^。！？，]{0,10}效果/g, name: '「起到了……效果」', fix: '直接说结果' },
    { re: /进行[^。！？，]{0,2}(分析|研究|讨论|评估|测试|调整|优化|梳理|排查|处理|沟通|汇报|说明|确认|对比|统计|检查|部署|落地)/g, name: '「进行＋动词」', fix: '把「进行」删掉，直接用后面的动词' },
    { re: /作出[^。！？，]{0,2}(决定|判断|回应|安排|调整)/g, name: '「作出＋名词」', fix: '换成动词：定了、回了、安排了' },
    { re: /之所以[^。！？]{0,20}的原因/g, name: '「之所以……的原因」', fix: '二选一，别重复' },
    { re: /对[^。！？，]{0,10}提出了?[^。！？，]{0,4}(更高|新的)?(要求|挑战|考验)/g, name: '「对……提出更高要求」句式', fix: '说具体：谁得多做什么、多花多少时间' }
  ];

  // 判断句结尾虚化词（口播重音判定用）
  var JUDGE_TAIL = ['重要', '关键', '根本', '本质', '假的', '真的', '不值得', '不划算', '划算', '亏', '赚', '浪费', '没必要', '必须'];

  /* ---------------- 1. 统计 ---------------- */

  function basicStats(text) {
    var paras = splitParagraphs(text);
    var sentences = [];
    paras.forEach(function (p) { sentences = sentences.concat(splitSentences(p)); });
    var lens = sentences.map(function (s) { return charCount(s); }).filter(function (n) { return n > 0; });
    var total = charCount(text);
    return {
      paragraphs: paras.length,
      sentences: sentences.length,
      chars: total,
      avgLen: round(mean(lens), 1),
      medianLen: round(median(lens), 1),
      sd: round(stdev(lens), 1),
      cv: lens.length > 1 ? round(stdev(lens) / (mean(lens) || 1), 2) : 0,
      shortRatio: lens.length ? round(lens.filter(function (n) { return n <= 12; }).length / lens.length, 2) : 0,
      longRatio: lens.length ? round(lens.filter(function (n) { return n >= 40; }).length / lens.length, 2) : 0,
      paraLens: paras.map(function (p) { return charCount(p); }),
      sentenceList: sentences,
      paragraphList: paras
    };
  }

  E.splitSentences = splitSentences;
  E.splitParagraphs = splitParagraphs;
  E.splitClauses = splitClauses;
  E.charCount = charCount;
  E.basicStats = basicStats;

  /* ---------------- 2. 人味指纹 ---------------- */

  function countPhrase(text, phrase) {
    if (!phrase) return 0;
    var n = 0, idx = 0;
    while ((idx = text.indexOf(phrase, idx)) >= 0) { n++; idx += phrase.length; }
    return n;
  }

  function fingerprint(text) {
    var raw = String(text || '');
    if (langOf(raw) === 'en') {
      return { ok: false, msg: '这是英文稿。指纹按中文的句长和语气词统计，英文样本测不准，中文稿子再贴进来。' };
    }
    if (charCount(raw) < 120) {
      return { ok: false, msg: '样本太少。至少要 120 字，最好三五百字以上，风格才抓得准。' };
    }
    var st = basicStats(raw);
    var sents = st.sentenceList;
    var lens = sents.map(function (s) { return charCount(s); }).filter(function (n) { return n > 0; });
    var chars = st.chars || 1;

    // 标点习惯
    var punct = {
      comma: countMatches(raw, /，/g),
      period: countMatches(raw, /。/g),
      question: countMatches(raw, /[？?]/g),
      exclaim: countMatches(raw, /[！!]/g),
      pause: countMatches(raw, /、/g),
      colon: countMatches(raw, /[：:]/g),
      semicolon: countMatches(raw, /[；;]/g),
      dash: countMatches(raw, /[—–]/g),
      ellipsis: countMatches(raw, /…/g),
      quote: countMatches(raw, /[“”"]/g)
    };
    var per100 = {};
    Object.keys(punct).forEach(function (k) { per100[k] = round(punct[k] / chars * 100, 1); });

    // 语气词
    var fillerCount = 0, fillerHit = {};
    FILLERS.forEach(function (f) {
      var n = countPhrase(raw, f);
      if (n) { fillerHit[f] = n; fillerCount += n; }
    });

    // 第一人称
    var firstPerson = 0;
    PRONOUN_FIRST.forEach(function (p) { firstPerson += countPhrase(raw, p); });

    // 连接词
    var connHit = {}, connTotal = 0;
    CONNECTIVES.forEach(function (c) {
      var n = countPhrase(raw, c);
      if (n) { connHit[c] = n; connTotal += n; }
    });

    // 起句习惯：每句前两个字
    var openHit = {};
    sents.forEach(function (s) {
      var head = s.replace(/[“"『「\s]/g, '').slice(0, 2);
      if (head.length === 2) openHit[head] = (openHit[head] || 0) + 1;
    });
    var topOpen = Object.keys(openHit)
      .filter(function (k) { return openHit[k] >= 2; })
      .sort(function (a, b) { return openHit[b] - openHit[a]; })
      .slice(0, 6)
      .map(function (k) { return { w: k, n: openHit[k] }; });

    // 具体度：数字（含中文数字）、时间、单位
    var digits = countConcrete(raw).total;
    var concreteRatio = round(digits / chars * 100, 2);

    // 疑问句比例
    var q = sents.filter(function (s) { return /[？?]/.test(s); }).length;

    // 感叹句比例
    var ex = sents.filter(function (s) { return /[！!]/.test(s); }).length;

    // 段落节奏
    var paraLens = st.paraLens;
    var paraCv = paraLens.length > 1 ? round(stdev(paraLens) / (mean(paraLens) || 1), 2) : 0;

    var m = {
      chars: st.chars,
      sentences: st.sentences,
      paragraphs: st.paragraphs,
      avgLen: st.avgLen,
      medianLen: st.medianLen,
      sd: st.sd,
      cv: st.cv,
      shortRatio: st.shortRatio,
      longRatio: st.longRatio,
      paraCv: paraCv,
      punctPer100: per100,
      fillerPer100: round(fillerCount / chars * 100, 2),
      fillerTop: Object.keys(fillerHit).sort(function (a, b) { return fillerHit[b] - fillerHit[a]; }).slice(0, 5),
      firstPersonPer100: round(firstPerson / chars * 100, 2),
      connPer100: round(connTotal / chars * 100, 2),
      connTop: Object.keys(connHit).sort(function (a, b) { return connHit[b] - connHit[a]; }).slice(0, 6),
      openTop: topOpen,
      concretePer100: concreteRatio,
      questionRatio: st.sentences ? round(q / st.sentences, 2) : 0,
      exclaimRatio: st.sentences ? round(ex / st.sentences, 2) : 0
    };

    // 风格标签
    var tags = [];
    if (m.avgLen <= 14) tags.push('短句为主');
    else if (m.avgLen >= 26) tags.push('长句为主');
    else tags.push('中长句混杂');
    if (m.cv >= 0.6) tags.push('节奏起伏大');
    else if (m.cv <= 0.32) tags.push('节奏均匀');
    if (m.fillerPer100 >= 1.2) tags.push('语气词多');
    else if (m.fillerPer100 <= 0.3) tags.push('几乎不用语气词');
    if (m.firstPersonPer100 >= 1.5) tags.push('强第一人称');
    if (m.concretePer100 >= 2) tags.push('数字/时间密集');
    else if (m.concretePer100 <= 0.6) tags.push('少用具体数字');
    if (m.punctPer100.exclaim >= 0.8) tags.push('感叹多');
    if (m.punctPer100.dash >= 0.5) tags.push('爱用破折号');
    if (m.questionRatio >= 0.15) tags.push('常设问');
    if (m.connPer100 <= 1.2) tags.push('连接词用得省');

    // 可读描述
    var desc = [];
    desc.push('你一句话平均 ' + m.avgLen + ' 字，中位数 ' + m.medianLen + ' 字，标准差 ' + m.sd + '。' +
      (m.cv >= 0.6 ? '长短句跳得开，这是最像真人的特征。' :
        m.cv <= 0.32 ? '句长太齐整，读起来会有"念稿"感，可以故意插几个短句。' :
          '节奏还算自然，可以再放几个极短句做重音。'));
    desc.push('每百字语气词 ' + m.fillerPer100 + ' 个' +
      (m.fillerPer100 >= 1.2 ? '，说话带个人口癖，别刻意删。' :
        m.fillerPer100 <= 0.3 ? '，基本不用。适当留一两个"说白了""其实"，会软一点。' : '，控制得刚好。'));
    desc.push('每百字具体信息（数字/时间）' + m.concretePer100 + ' 处' +
      (m.concretePer100 <= 0.6 ? '，偏少。这是最容易被判 AI 的地方——真人说话总会带时间、金额、次数。' : '，够用。'));
    desc.push('你常用的连接词是：' + (m.connTop.length ? m.connTop.join('、') : '几乎不用') + '。');
    if (m.openTop.length) {
      desc.push('句子开头偏爱的字眼：' + m.openTop.map(function (o) { return o.w + '（' + o.n + '次）'; }).join('、') + '，可以当个人标记保留。');
    }

    var profile = {
      metrics: m,
      tags: tags,
      desc: desc
    };
    profile.styleCard = buildStyleCard(profile);
    profile.prompt = buildStylePrompt(profile);
    profile.ok = true;
    return profile;
  }

  function buildStyleCard(p) {
    var m = p.metrics;
    var lines = [];
    lines.push('【个人风格卡】');
    lines.push('句长：平均 ' + m.avgLen + ' 字（中位 ' + m.medianLen + '），起伏 ' + (m.cv >= 0.6 ? '大' : m.cv <= 0.32 ? '小' : '中等') + '，短句占 ' + Math.round(m.shortRatio * 100) + '%，40 字以上长句占 ' + Math.round(m.longRatio * 100) + '%');
    lines.push('语气词：每百字 ' + m.fillerPer100 + ' 个' + (m.fillerTop.length ? '，常用「' + m.fillerTop.join('」「') + '」' : ''));
    lines.push('第一人称：每百字 ' + m.firstPersonPer100 + ' 次');
    lines.push('连接词：每百字 ' + m.connPer100 + ' 个' + (m.connTop.length ? '，常用「' + m.connTop.join('」「') + '」' : ''));
    lines.push('具体度：每百字数字/时间 ' + m.concretePer100 + ' 处');
    lines.push('标点：每百字句号 ' + m.punctPer100.period + '、逗号 ' + m.punctPer100.comma + '、问号 ' + m.punctPer100.question + '、叹号 ' + m.punctPer100.exclaim);
    lines.push('设问率：' + Math.round(m.questionRatio * 100) + '%，段落长度起伏 ' + m.paraCv);
    lines.push('标签：' + p.tags.join(' / '));
    return lines.join('\n');
  }

  function buildStylePrompt(p) {
    var m = p.metrics;
    var avoid = [];
    if (m.fillerPer100 < 0.3) avoid.push('不要为了口语硬加"啊""呢"');
    if (m.punctPer100.exclaim < 0.3) avoid.push('不要用感叹号');
    if (m.connPer100 < 1.2) avoid.push('少用"此外/然而/因此/综上"这类连接词');
    avoid.push('不要编造原文没有的经历、数字、引语');
    avoid.push('不要写"首先/其次/最后"三段式');
    avoid.push('不要用排比句凑气势');

    return [
      '你现在只做一件事：按下面的个人风格改写我给的文字。不许改变事实、数字、结论。',
      '',
      '【风格约束】',
      '1. 句长：平均 ' + m.avgLen + ' 字左右，中位数 ' + m.medianLen + ' 字。长短要跳：每段至少有一个 10 字以内的短句，最长的句子不超过 ' + Math.max(30, Math.round(m.medianLen * 2.2)) + ' 字。',
      '2. 语气词密度：每百字 ' + m.fillerPer100 + ' 个' + (m.fillerTop.length ? '，优先用「' + m.fillerTop.join('」「') + '」' : '') + '。',
      '3. 第一人称密度：每百字 ' + m.firstPersonPer100 + ' 次，允许出现"我""咱们"。',
      '4. 连接词密度：每百字 ' + m.connPer100 + ' 个' + (m.connTop.length ? '，只用「' + m.connTop.join('」「') + '」这类，其它连接词一律不许出现' : '，尽量不用书面连接词') + '。',
      '5. 具体度：每百字至少 ' + Math.max(1, Math.ceil(m.concretePer100)) + ' 处具体数字、时间、金额或次数。原文没有的不要编，用"[待你补：时间/金额]"占位。',
      '6. 标点：句号每百字 ' + m.punctPer100.period + ' 个左右，问号 ' + m.punctPer100.question + ' 个，感叹号 ' + m.punctPer100.exclaim + ' 个。',
      '7. 段落长短：' + (m.paraCv <= 0.1
        ? '原文各段几乎一样长（起伏 ' + m.paraCv + '），改写时故意拉开——留一个只有一句话的短段。'
        : '原文段落起伏 ' + m.paraCv + '，保持这种长短差，别改成每段一样长。'),
      '',
      '【硬性禁止】',
      avoid.map(function (a, i) { return (i + 1) + '. ' + a; }).join('\n'),
      '',
      '【输出】',
      '只输出改写后的正文，不要解释、不要加标题、不要总结段。',
      '',
      '待改写的文字：',
      '"""',
      '（把要改的内容粘在这里）',
      '"""'
    ].join('\n');
  }

  E.fingerprint = fingerprint;

  /* ---------------- 3. 口播转写 ---------------- */

  // 口语重写：分级替换
  function spokenRewrite(text, level) {
    var out = String(text || '');
    var applied = [];

    // 带禁区判断的替换：不许把「落地页」拆成「真正用起来页」
    function replaceAll(from, to, lv, label) {
      if (lv > level) return;
      if (!from || from === to) return;
      var g = GUARD[from];
      var pos = out.indexOf(from);
      if (pos < 0) return;
      var n = 0, last = 0, buf = '';
      while (pos >= 0) {
        var prev = pos > 0 ? out[pos - 1] : '';
        var next = out[pos + from.length] || '';
        var skip = false;
        if (g) {
          if (g.before && prev && g.before.indexOf(prev) >= 0) skip = true;
          if (g.after && next && g.after.indexOf(next) >= 0) skip = true;
        }
        if (!skip) {
          buf += out.slice(last, pos) + to;
          last = pos + from.length;
          n++;
        }
        pos = out.indexOf(from, pos + from.length);
      }
      if (!n) return;
      out = buf + out.slice(last);
      applied.push({ from: from, to: to, n: n, label: label || from });
    }

    // A. 结构级
    PHRASE_RULES.forEach(function (r) {
      if (r.lv > level) return;
      var before = out;
      out = out.replace(r.re, r.to);
      if (out !== before) applied.push({ from: r.label, to: '', n: 1, label: r.label, rule: true });
    });

    // A2. 三段式报幕：轻改作「第一个/第二个」，狠改直接删
    if (level >= 2) {
      var ORD = { '首先': '第一个', '其次': '第二个', '再次': '第三个', '第一': '第一个', '第二': '第二个', '第三': '第三个' };
      var ordHit = false;
      out = out.replace(/(^|[。！？\n])([ \t]*)(首先|其次|再次|第一|第二|第三)([，,])[ \t]*/g, function (m0, lead, sp, word) {
        ordHit = true;
        applied.push({ from: '报幕「' + word + '，」', to: level >= 3 ? '删掉' : ORD[word] + '，', n: 1, label: '三段式报幕' });
        return level >= 3 ? lead + sp : lead + sp + ORD[word] + '，';
      });
      // 「最后」也归进报幕：前面已经有报幕词才算三段式骨架，否则可能是正常的"最后"
      if (ordHit) {
        out = out.replace(/(^|[。！？\n])([ \t]*)(最后| Lastly| lastly)([，,])[ \t]*/g, function (m0, lead, sp) {
          applied.push({ from: '报幕「最后，」', to: level >= 3 ? '删掉' : '第三个，', n: 1, label: '三段式报幕' });
          return level >= 3 ? lead + sp : lead + sp + '第三个，';
        });
      }
    }

    // A1. 营销套话：诊断规则与改写规则必须对齐——诊断认定的套话，改写要真的换掉，否则 pipeline 越改越像 AI
    MARKET_CLICHE.forEach(function (row) {
      replaceAll(row[0], row[1], 1, row[0]);
    });

    // B / C / D. 整词替换，长的先换
    var maps = SAFE_MAP.concat(level >= 2 ? TONE_MAP : []).concat(level >= 2 ? GOV_CLICHE : []).concat(level >= 2 ? JARGON_MAP : []);
    maps.sort(function (a, b) { return b[0].length - a[0].length; });
    maps.forEach(function (row) { replaceAll(row[0], row[1], level, row[0]); });

    // 叠词修复：一直一直 / 还有还有 / 所以所以
    out = out.replace(/(一直|还有|所以|但|然后|真的|就是)\1+/g, '$1');

    // 清理替换残留
    out = out.replace(/，\s*，/g, '，')
      .replace(/。\s*。/g, '。')
      .replace(/^[，,、。\s]+/, '')
      .replace(/\s+([，。！？；])/g, '$1')
      .replace(/([。！？])[，,]/g, '$1')
      .replace(/，，+/g, '，');

    // 兜底：如果规则把整段删空了（比如通篇都是"在当今社会…"），退回原文，
    // 宁可不改，也不能给用户一个空白结果
    var bare = function (x) { return String(x || '').replace(/[\s，。；！？、：,.!?;:]/g, ''); };
    if (!bare(out) && bare(text)) {
      return { text: String(text), applied: [], guarded: true };
    }

    return { text: out, applied: applied };
  }
  E.spokenRewrite = spokenRewrite;

  // 硬切保护：不许把词切开（「为主/题的活动」这种），也不许让下一行以「的/了/和」开头
  var NO_START = '的地得着了过和与而并就也都还更最很';
  var WORD2 = ('主题 活动 目标 方向 内容 形式 氛围 效率 数据 能力 水平 机制 体系 效果 结果 问题 方案 ' +
    '项目 团队 平台 用户 客户 产品 服务 价值 意义 优势 策略 路径 逻辑 结构 流程 标准 质量 成本 收益 ' +
    '增长 转化 运营 管理 沟通 协作 执行 落地 实现 优化 提升 分析 判断 决策 执行 经验 机会 风险 责任 ' +
    '家庭 孩子 家长 老师 学校 朋友 时间 空间 状态 变化 感受 情绪 精力 习惯 生活 工作 学习 城市 行业').split(' ');

  function fixCut(s, p, minP) {
    var guard = 0;
    while (p < s.length - 2 && p - 1 > minP && guard < 4) {
      var next = s[p];
      if (NO_START.indexOf(next) >= 0) { p++; guard++; continue; }
      if (WORD2.indexOf(s[p - 1] + next) >= 0) { p++; guard++; continue; }
      break;
    }
    return p;
  }

  // 长句切分：把一句话按语义停顿点切成口播句
  function splitForSpeech(sentence, maxLen) {
    maxLen = maxLen || 26;
    var s = sentence.replace(/\s+/g, '');
    // 只超一点点就不切，切了反而断词
    if (charCount(s) <= Math.round(maxLen * 1.35)) return [s];

    // 候选断点：逗号、顿号、分号、部分连接词前
    var marks = [];
    for (var i = 0; i < s.length; i++) {
      var c = s[i];
      if ('，,、；;'.indexOf(c) >= 0) marks.push(i + 1);
    }
    if (!marks.length) {
      // 没有任何标点：按字数硬切，但尽量切在虚词后面
      var SAFE = '的了是和与在就也都把让给';
      var hard = [], c0 = 0;
      while (charCount(s.slice(c0)) > maxLen) {
        var cut = c0 + maxLen;
        var best = -1;
        for (var d = 6; d >= 0; d--) {
          if (cut - d > c0 + 4 && SAFE.indexOf(s[cut - d - 1]) >= 0) { best = cut - d; break; }
        }
        if (best < 0) {
          for (var f = 1; f <= 6; f++) {
            if (SAFE.indexOf(s[cut + f - 1]) >= 0) { best = cut + f; break; }
          }
        }
        if (best < 0) best = cut;
        // 不要在量词/连词中间切
        var QUANT = '套个件人次天年月日号元块万亿位条张份';
        for (var q = 0; q < 3 && best - 1 > c0 + 4; q++) {
          if (QUANT.indexOf(s[best]) >= 0 || (s[best] === '且')) best -= 1; else break;
        }
        best = fixCut(s, best, c0 + 4);
        hard.push(s.slice(c0, best));
        c0 = best;
      }
      hard.push(s.slice(c0));
      return hard.filter(function (x) { return x.trim(); });
    }

    var parts = [];
    var start = 0;
    var cursor = 0;
    while (cursor < s.length) {
      var remain = charCount(s.slice(cursor));
      if (remain <= maxLen) { parts.push(s.slice(cursor)); break; }
      // 找 <= cursor+maxLen 的最后一个断点
      var limit = cursor + maxLen;
      var pick = -1;
      for (var k = marks.length - 1; k >= 0; k--) {
        if (marks[k] <= limit && marks[k] > cursor + 6) { pick = marks[k]; break; }
      }
      if (pick < 0) {
        // 没有断点，硬切在 maxLen 附近，但要避开词内和虚词开头
        pick = fixCut(s, cursor + maxLen, cursor + 6);
      }
      var seg = s.slice(cursor, pick).replace(/^[，,、；;]+/, '').replace(/[，,、；;]+$/, '');
      if (seg) parts.push(seg);
      cursor = pick;
    }
    return parts.map(function (p) { return p.replace(/^[，,、；;]+/, '').trim(); }).filter(function (p) { return p.length > 0; });
  }
  E.splitForSpeech = splitForSpeech;

  // 重音标注：数字、否定、判断句尾实词
  // 单字触发词必须做边界校验，否则「最后」会被标成「最」后
  var SINGLE_BLOCK_NEXT = {
    '最': '后初终近多少大小好高低差新早晚先',
    '只': '是 要 能 好 得 剩 有 是',
    '别': '的 人 处 区 特 分 个 类 样',
    '没': '有 事 人 什 办 法 关 系 想 到'
  };

  function markStress(sentence) {
    var s = sentence;
    var marks = [];
    // 量词必须长的排在前面：否则「3个月」会被「个」抢先匹配成「3个」+ 裸露的「月」
    var numRe = /[0-9０-９]+(?:\.[0-9]+)?(?:%|％|块钱|公里|分钟|小时|个月|元|万|亿|人|天|年|个|倍|次)?/g;
    var m;
    numRe.lastIndex = 0;
    while ((m = numRe.exec(s)) !== null) {
      marks.push([m.index, m.index + m[0].length]);
    }
    // 中文数字带量级
    var cnRe = /[一二三四五六七八九十百千万亿两]{1,6}(?:万|亿|百|千|倍)/g;
    cnRe.lastIndex = 0;
    while ((m = cnRe.exec(s)) !== null) {
      marks.push([m.index, m.index + m[0].length]);
    }

    function addWord(w, whole) {
      var idx = 0;
      while ((idx = s.indexOf(w, idx)) >= 0) {
        var prev = idx > 0 ? s[idx - 1] : '';
        var next = s[idx + w.length] || '';
        var ok = true;
        if (w === '一定' && next === '程') ok = false;
        if (w === '必须' && next === '须') ok = false;
        if (w.length === 1) {
          var block = SINGLE_BLOCK_NEXT[w] || '';
          if (block.indexOf(next) >= 0) ok = false;
          if ('区别特分类个'.indexOf(prev) >= 0) ok = false;
        }
        if (ok) {
          // 不重复标注已覆盖区域
          var covered = marks.some(function (r) { return idx < r[1] && idx + w.length > r[0]; });
          if (!covered) marks.push([idx, idx + w.length]);
        }
        idx += w.length;
      }
    }

    ['不是', '必须', '一定', '千万', '根本', '压根', '绝对', '记住', '别再'].forEach(function (w) { addWord(w); });
    ['最', '只', '别', '没'].forEach(function (w) { addWord(w); });

    JUDGE_TAIL.forEach(function (w) {
      var idx = s.lastIndexOf(w);
      if (idx < 0) return;
      // 只在句尾判断词上标重音：后面最多剩个标点，且不能是「重要阵地」这种定语
      var rest = s.slice(idx + w.length);
      if (rest.length > 2) return;
      if (/^[的地得性人货物事处点]/.test(rest)) return;
      var covered = marks.some(function (r) { return idx < r[1] && idx + w.length > r[0]; });
      if (!covered) marks.push([idx, idx + w.length]);
    });

    if (!marks.length) return s;
    marks.sort(function (a, b) { return a[0] - b[0]; });
    var merged = [];
    marks.forEach(function (r) {
      var last = merged[merged.length - 1];
      if (last && r[0] <= last[1]) last[1] = Math.max(last[1], r[1]);
      else merged.push([r[0], r[1]]);
    });
    // 一句最多标 3 处，多了就不叫重音了
    if (merged.length > 3) merged = merged.slice(0, 3);

    var out = '', prev = 0;
    merged.forEach(function (r) {
      out += s.slice(prev, r[0]) + '「' + s.slice(r[0], r[1]) + '」';
      prev = r[1];
    });
    out += s.slice(prev);
    return out;
  }
  E.markStress = markStress;

  // 完整口播稿生成
  function speakScript(text, opts) {
    opts = opts || {};
    var level = opts.level == null ? 2 : opts.level;       // 1 轻 2 标准 3 狠
    var wpm = opts.wpm || 240;                              // 中文每分钟字数
    var maxLen = opts.maxLen || (level >= 3 ? 18 : level === 2 ? 24 : 30);
    var addStress = opts.stress !== false;
    var lang = langOf(text);
    var rows = [];
    var applied = [];
    var rewrittenText = null;

    if (lang === 'en') {
      // 英文稿：按词计时，按英文句读断句，不套中文规则
      splitParagraphs(text).forEach(function (para, pi) {
        var sents = String(para).split(/(?<=[.!?])\s+/).filter(function (x) { return x.trim(); });
        sents.forEach(function (sent) {
          var chunks = (sent.match(/[^,;]+/g) || [sent]).map(function (x) { return x.trim(); }).filter(Boolean);
          var acc = [];
          chunks.forEach(function (c) {
            var cur = acc.length ? acc[acc.length - 1] : '';
            if (cur && (cur + ' ' + c).split(/\s+/).length > 18) { acc.push(c); }
            else if (cur) { acc[acc.length - 1] = cur + ', ' + c; }
            else acc.push(c);
          });
          acc.forEach(function (ch, ci) {
            var words = ch.split(/\s+/).filter(Boolean).length;
            var isLast = ci === acc.length - 1;
            var pause = isLast ? (level >= 3 ? 0.62 : 0.55) : 0.26;
            var sec = words / (wpm * 0.62) * 60 + (isLast ? 0 : 0.26);
            rows.push({ text: ch, chars: words, dur: round(sec, 2), pause: pause, stressText: ch, para: pi, words: words });
          });
        });
      });
    } else {
      var rewritten = spokenRewrite(text, level);
      applied = rewritten.applied;
      rewrittenText = rewritten.text;
      splitParagraphs(rewritten.text).forEach(function (para, pi) {
        splitSentences(para).forEach(function (sent) {
          var chunks = splitForSpeech(sent, maxLen);
          chunks.forEach(function (ch, ci) {
            var c = charCount(ch);
            var sec = c / wpm * 60;
            var isLast = ci === chunks.length - 1;
            var pause = isLast ? (level >= 3 ? 0.62 : 0.55) : 0.26;
            if (!isLast) sec += 0.26;
            rows.push({
              text: ch,
              chars: c,
              dur: round(sec, 2),
              pause: pause,
              stressText: addStress ? markStress(ch) : ch,
              para: pi
            });
          });
        });
      });
    }

    // 时间轴
    var t = 0.3;
    rows.forEach(function (r) {
      r.start = round(t, 2);
      t += r.dur;
      r.end = round(t, 2);
      t += r.pause;
    });

    var scriptLines = [];
    var curPara = -1;
    rows.forEach(function (r) {
      if (r.para !== curPara) {
        if (curPara >= 0) scriptLines.push('');
        curPara = r.para;
      }
      var tail = r.pause >= 0.5 ? ' ‖' : ' ／';
      scriptLines.push(r.stressText + tail);
    });
    var script = scriptLines.join('\n');

    // 纯文本：原文标点原样保留（从行拼回来会丢掉标点，肉眼看不出但复制出去是残句）
    var plain = rewrittenText != null
      ? rewrittenText.replace(/[ \t]+\n/g, '\n').trim()
      : rows.map(function (r) { return r.text; }).join(' ');

    // SRT
    function ts(x) {
      var h = Math.floor(x / 3600), m2 = Math.floor((x % 3600) / 60), s2 = x % 60;
      var ss = Math.floor(s2), ms = Math.round((s2 - ss) * 1000);
      if (ms === 1000) { ms = 999; }
      return pad(h) + ':' + pad(m2) + ':' + pad(ss) + ',' + ('00' + ms).slice(-3);
    }
    function pad(n) { return ('0' + n).slice(-2); }
    var srt = rows.map(function (r, i) {
      return (i + 1) + '\n' + ts(r.start) + ' --> ' + ts(r.end) + '\n' + r.text + '\n';
    }).join('\n');

    var totalChars = rows.reduce(function (a, r) { return a + r.chars; }, 0);
    var totalSec = rows.length ? rows[rows.length - 1].end : 0;

    return {
      rows: rows,
      script: script,
      plain: plain,
      srt: srt,
      applied: applied,
      lang: lang,
      stats: {
        chars: totalChars,
        seconds: round(totalSec, 1),
        wpm: wpm,
        lines: rows.length,
        avgLineChars: rows.length ? round(totalChars / rows.length, 1) : 0
      }
    };
  }
  E.speakScript = speakScript;

  /* ---------------- 4. AI味诊断 ---------------- */

  var RULES = [
    {
      code: 'opener', name: '套话开场', weight: 1.6,
      why: 'AI 最爱用「在当今社会」「随着……的发展」起头，真人开口第一句通常是具体的事。',
      test: function (s, ctx) {
        for (var i = 0; i < CLICHE_OPEN.length; i++) {
          if (s.indexOf(CLICHE_OPEN[i]) === 0) return { hit: CLICHE_OPEN[i] };
        }
        if (/^随着[^，。]{2,12}(的|不断)/.test(s)) return { hit: '随着……' };
        return null;
      }
    },
    {
      code: 'inflate', name: '空泛拔高', weight: 1.1,
      why: '把小事说成「具有重要意义」，是典型的填充——删掉不影响任何信息。',
      test: function (s) {
        for (var i = 0; i < INFLATE.length; i++) {
          if (s.indexOf(INFLATE[i][0]) >= 0) return { hit: INFLATE[i][0], fix: INFLATE[i][1] };
        }
        return null;
      }
    },
    {
      code: 'three', name: '三段式骨架', weight: 1.5,
      why: '「首先/其次/最后」是模型的骨架习惯，真人很少这么整齐地报幕。',
      test: function (s) {
        var m = s.match(/^\s*(首先|其次|再次|最后|第一|第二|第三|其一|其二|其三)[，,、：:]/);
        return m ? { hit: m[1] + '……' } : null;
      }
    },
    {
      code: 'conn', name: '连接词堆砌', weight: 0.9,
      why: '书面连接词密度过高，读起来像论文摘要，不像人在说话。',
      test: function (s, ctx) {
        var n = 0, hit = null;
        CONNECTIVES.forEach(function (c) {
          if (s.indexOf(c) >= 0) { n++; hit = hit || c; }
        });
        return n >= 2 ? { hit: hit + ' 等 ' + n + ' 个' } : null;
      }
    },
    {
      code: 'notbut', name: '「不是…而是…」', weight: 1.3,
      why: '这个对仗句式被模型用滥了，出现一次是修辞，一段里出现两次就是模板。',
      test: function (s) {
        return /不是[^，。]{2,20}[，,]?\s*而是/.test(s) ? { hit: '不是…而是…' } : null;
      }
    },
    {
      code: 'parallel', name: '排比凑气势', weight: 1.0,
      why: '三个以上结构相同的短语连排，是 AI 制造"有力感"的常用手法，信息量往往为零。',
      test: function (s) {
        var cl = splitClauses(s);
        if (cl.length >= 4) {
          var lens = cl.map(function (c) { return c.length; });
          var mx = Math.max.apply(null, lens), mn = Math.min.apply(null, lens);
          if (mx - mn <= 3) return { hit: cl.length + ' 个等长分句' };
        }
        return null;
      }
    },
    {
      code: 'deadjob', name: '信息空转', weight: 0.6,
      why: '整句没有一个数字、时间、具体对象，只有「价值/效率/水平/机制」这类抽象词，换成任何主题都成立——这是最典型的"没有信息"。',
      test: function (s) {
        if (charCount(s) < 12) return null;
        if (DIGIT_RE.test(s)) return null;
        if (countConcrete(s).cnNum > 0) return null;
        if (/(去年|今年|上个?月|昨天|今天|上周|这周|早上|晚上)/.test(s)) return null;
        if (/[「」“”《》]/.test(s)) return null;
        if (/[A-Za-z]{2,}/.test(s)) return null;
        // 有具体的人称、动作、场景就不算空转
        if (/(我|你|他|她|咱们|我们)/.test(s)) return null;
        var hitAb = null;
        for (var i = 0; i < ABSTRACT.length; i++) {
          if (s.indexOf(ABSTRACT[i]) >= 0) { hitAb = ABSTRACT[i]; break; }
        }
        return hitAb ? { hit: '抽象词「' + hitAb + '」' } : null;
      }
    },
    {
      code: 'translate', name: '翻译腔', weight: 1.2,
      why: '「对于……而言」「起到……的作用」是从英文句式直译过来的，中文口语不长这样。',
      test: function (s) {
        for (var i = 0; i < TRANSLATIONESE.length; i++) {
          TRANSLATIONESE[i].re.lastIndex = 0;
          if (TRANSLATIONESE[i].re.test(s)) return { hit: TRANSLATIONESE[i].name, fix: TRANSLATIONESE[i].fix };
        }
        return null;
      }
    },
    {
      code: 'nominal', name: '名词化过重', weight: 0.9,
      why: '「进行优化」「作出调整」——动词被包成名词，句子就没了动作。',
      test: function (s) {
        return /(进行|作出|加以|予以)[^，。]{0,2}(优化|调整|分析|研究|讨论|评估|测试|梳理|排查|处理|沟通|汇报|说明|确认|对比|统计|检查|决定|判断|回应|安排)/.test(s) ? { hit: '进行/作出＋名词' } : null;
      }
    },
    {
      code: 'longsent', name: '长句不喘气', weight: 0.7,
      why: '一口气超过 45 字，中间没有断句，念出来会憋，写出来会糊。',
      test: function (s) {
        return charCount(s) > 45 ? { hit: charCount(s) + ' 字一句' } : null;
      }
    },
    {
      code: 'dash', name: '破折号/冒号滥用', weight: 0.6,
      why: '模型喜欢用破折号做补充说明，连用三次以上就成了排版习惯而非表达需要。',
      test: function (s) {
        var n = countMatches(s, /[—–]/g);
        return n >= 2 ? { hit: n + ' 个破折号' } : null;
      }
    },
    {
      code: 'summary', name: '结尾强行升华', weight: 1.2,
      why: '「总之」「让我们一起」这类收尾是模型的安全着陆动作，真人常常说完就完了。',
      test: function (s) {
        return /^(总之|综上|总的来说|总结一下|让我们一起|希望本文|相信在不久的将来)/.test(s) ? { hit: '升华收尾' } : null;
      }
    },
    {
      code: 'twoside', name: '一方面…另一方面', weight: 1.1,
      why: '模型最爱用这套"双面论述"把话说得滴水不漏，代价是没有立场。真人会直接说哪边更重。',
      test: function (s) {
        return /一方面[^。！？]{0,30}另一方面/.test(s) ? { hit: '一方面…另一方面' } : null;
      }
    },
    {
      code: 'govspeak', name: '公文腔/官话', weight: 1.1,
      why: '「砥砺前行」「形成合力」「顶层设计」这类报告体词汇，是通稿和 AI 范文的共同特征，个人表达里几乎不出现。',
      test: function (s) {
        for (var i = 0; i < GOVSPEAK.length; i++) {
          if (s.indexOf(GOVSPEAK[i]) >= 0) return { hit: GOVSPEAK[i], fix: '换成你嘴里会说的那句话：谁、做了什么、结果怎样' };
        }
        return null;
      }
    },
    {
      code: 'market', name: '营销套话', weight: 1.3,
      why: '「最佳选择」「不容错过」「采用先进技术」是带货 AI 文案的固定搭配：删掉不影响任何信息，真人推荐東西会直接说哪里好、多少钱、自己用过没有。',
      test: function (s) {
        var n = 0, hit = null;
        for (var i = 0; i < MARKET_CLICHE.length; i++) {
          if (s.indexOf(MARKET_CLICHE[i][0]) >= 0) { n++; hit = hit || MARKET_CLICHE[i][0]; }
        }
        // 单个词（如「完美」「匠心」）真人也会用，必须 2 处以上才算营销套话，避免误伤
        return n >= 2 ? { hit: hit + ' 等 ' + n + ' 处' } : null;
      }
    },
  ];

  function diagnose(text) {
    var raw = String(text || '');
    var chars = charCount(raw);
    if (chars < 20) {
      if (langOf(raw) === 'en') return { ok: false, msg: '这是英文稿。诊断只按中文的 AI 味特征做，英文稿子先别用它。' };
      return { ok: false, msg: '至少给 20 个字才诊断得出来。' };
    }

    var paras = splitParagraphs(raw);
    var sents = [];
    // 用 forEach 的下标，不能用 paras.indexOf(p)：重复段落会全部指到第一段
    paras.forEach(function (p, paraIdx) {
      splitSentences(p).forEach(function (s) {
        sents.push({ text: s, para: paraIdx });
      });
    });

    var ctx = { paras: paras, sents: sents, chars: chars };
    var hits = [];
    var perSent = [];

    sents.forEach(function (s, i) {
      var tags = [];
      RULES.forEach(function (r) {
        var res = r.test(s.text, ctx);
        if (res) {
          tags.push({ code: r.code, name: r.name, weight: r.weight, why: r.why, hit: res.hit, fix: res.fix || null });
          hits.push({ code: r.code, name: r.name, weight: r.weight, sent: i });
        }
      });
      perSent.push({ text: s.text, tags: tags, intensity: tags.reduce(function (a, t) { return a + t.weight; }, 0) });
    });

    // 全局特征
    var lens = sents.map(function (s) { return charCount(s.text); }).filter(function (n) { return n > 0; });
    var cv = lens.length > 1 ? stdev(lens) / (mean(lens) || 1) : 0;
    var global = [];

    if (lens.length >= 6 && cv <= 0.32 && mean(lens) >= 16) {
      global.push({
        code: 'uniform', name: '句长过于均匀', weight: 1.2,
        why: '整篇句子长度都差不多（起伏系数 ' + round(cv, 2) + '，低于 0.32）。真人的句子是"跳"的：三个字，然后一长句，然后又一个短句。',
        fix: '挑 3 处，把其中一个长句砍成两半，再在某段开头加一个不超过 8 字的短句。'
      });
    }

    // 连接词密度（整篇）：单句里可能只出现一个，但整篇堆满就是论文腔
    var connAll = 0;
    CONNECTIVES.forEach(function (c) { connAll += countPhrase(raw, c); });
    var connDensity = round(connAll / chars * 100, 2);
    if (connDensity >= 1.6 && chars > 60) {
      global.push({
        code: 'conndense', name: '连接词密度高', weight: 1.3,
        why: '每百字 ' + connDensity + ' 个「此外/因此/然而/同时」这类书面连接词。真人说话靠意思接，不靠连接词接。',
        fix: '把一半连接词直接删掉，读一遍——多半还是通的。'
      });
    }
    // 双面论述常跨句出现（一方面…。另一方面…），单句规则会漏
    var hasTwoside = hits.some(function (h) { return h.code === 'twoside'; });
    if (!hasTwoside && /一方面[\s\S]{0,40}另一方面/.test(raw)) {
      global.push({
        code: 'twoside', name: '两方面都说到，等于没说', weight: 1.2,
        why: '「一方面…另一方面」把话说得滴水不漏，但没有立场。模型爱这么写，真人通常会选边。',
        fix: '删掉一边，只留你真正认同的那一句。'
      });
    }

    // 段落首句同构
    if (paras.length >= 3) {
      var heads = {};
      splitSentences(paras[0]).length;
      paras.forEach(function (p) {
        var first = splitSentences(p)[0] || '';
        var h = first.slice(0, 2);
        if (h.length === 2) heads[h] = (heads[h] || 0) + 1;
      });
      var maxHead = Object.keys(heads).sort(function (a, b) { return heads[b] - heads[a]; })[0];
      if (maxHead && heads[maxHead] >= 3) {
        global.push({
          code: 'parahead', name: '段落开头同构', weight: 1.0,
          why: '有 ' + heads[maxHead] + ' 段都以「' + maxHead + '」开头，这是模板化分段留下的痕迹。',
          fix: '把其中两段的开头换掉，直接进细节。'
        });
      }
    }
    // 零情绪：整篇没有一个态度词
    var emotionHit = /(我觉得|我看|说实话|老实说|其实|坦白讲|说白了|说真的|挺|怪|真有点|有点意思|挺意外|不太信|我不|我倒)/.test(raw);
    if (!emotionHit && chars > 200) {
      global.push({
        code: 'noemotion', name: '零情绪零立场', weight: 0.9,
        why: '200 字以上通篇没有一个"我觉得/说实话/其实/挺"，全是陈述句。人写东西总会漏出态度。',
        fix: '挑一处你觉得最明显的判断，加一句"我个人觉得……"或者"说实话我没想到"。'
      });
    }

    // 无第一人称
    var fp = 0;
    PRONOUN_FIRST.forEach(function (p) { fp += countPhrase(raw, p); });
    if (fp === 0 && chars > 200) {
      global.push({
        code: 'nofirst', name: '通篇无「我」', weight: 1.0,
        why: '200 字以上一个「我」都没有，读起来像机构通稿。个人表达里，"我"是最便宜的真人证据。',
        fix: '至少加一句带"我"的判断，比如"我看下来，最别扭的是……"。'
      });
    }
    // 具体度
    var conc = countConcrete(raw);
    if (conc.total === 0 && chars > 150) {
      global.push({
        code: 'nodigit', name: '零数字', weight: 1.1,
        why: '全篇没有任何数字、金额、次数（中文的「三千块」「十一年」也算）。真人说话默认会带这些。',
        fix: '补 2 个你确定真实的数字（多少次、多少钱、几点），不确定的宁可不写。'
      });
    }
    // 感叹号为零但通篇在夸
    var inflateCount = 0;
    INFLATE.forEach(function (w) { if (raw.indexOf(w[0]) >= 0) inflateCount++; });
    if (inflateCount >= 4) {
      global.push({
        code: 'inflatedense', name: '拔高词密集', weight: 1.3,
        why: '这篇里出现了 ' + inflateCount + ' 种"具有重要意义/赋能/助力"式的拔高词。这是 AI 味最刺鼻的部分。',
        fix: '全部删掉，看句子还成不成立。成立说明它本来就是废话。'
      });
    }

    // 打分
    var sentIntensity = perSent.map(function (s) { return s.intensity; });
    var avgIntensity = mean(sentIntensity);
    // 锚定稳定性：只看「按句平均」时，把同一段话的标点改一改（长句拆成三句），
    // 分母就从 1 变 3，分数会跳 10 分。掺入「按字数归一」的强度（每 20 字算一句的等效量），
    // 让分数锚在内容本身，而不是作者怎么断句。
    var totalIntensity = sentIntensity.reduce(function (a, b) { return a + b; }, 0);
    var densityIntensity = totalIntensity / Math.max(1, chars / 20);
    var anchor = 0.6 * avgIntensity + 0.4 * densityIntensity;
    var globalWeight = global.reduce(function (a, g) { return a + g.weight; }, 0);
    // 严重规则命中越多样，分数越不该被"句子短"稀释
    var SEVERE = ['opener', 'three', 'summary', 'inflate', 'twoside', 'govspeak', 'translate', 'notbut', 'market'];
    var severeKinds = {};
    hits.forEach(function (h) { if (SEVERE.indexOf(h.code) >= 0) severeKinds[h.code] = 1; });
    var severeBonus = Math.min(12, Object.keys(severeKinds).length * 3);
    var rawScore = Math.round(anchor * 50 + globalWeight * 10 + severeBonus);
    // 高分端压一下：满分留给"每个字都是套话"的极端稿，别让 82 分和 100 分看着一样
    var score = clamp(rawScore > 75 ? Math.round(75 + (rawScore - 75) * 0.45) : rawScore, 0, 100);

    // 分档
    var level, levelText;
    if (score >= 70) { level = 'heavy'; levelText = '很重的 AI 味'; }
    else if (score >= 50) { level = 'clear'; levelText = '能看出来是 AI 写的'; }
    else if (score >= 30) { level = 'mild'; levelText = '有点机器腔'; }
    else { level = 'clean'; levelText = '基本像人写的'; }

    // 统计
    var tagCount = {};
    hits.forEach(function (h) { tagCount[h.name] = (tagCount[h.name] || 0) + 1; });
    var topTags = Object.keys(tagCount)
      .map(function (k) { return { name: k, n: tagCount[k] }; })
      .sort(function (a, b) { return b.n - a.n; })
      .slice(0, 8);

    return {
      ok: true,
      score: score,
      level: level,
      levelText: levelText,
      sentences: perSent,
      globals: global,
      topTags: topTags,
      stats: { chars: chars, sentences: sents.length, paragraphs: paras.length, avgLen: round(mean(lens), 1), cv: round(cv, 2) }
    };
  }
  E.diagnose = diagnose;

  // 修复指令（给免费大模型用的精确指令）
  function buildFixPrompt(result, original, profile) {
    var problems = [];
    result.globals.forEach(function (g) { problems.push('【整篇】' + g.name + '：' + g.why.split('。')[0] + '。改法：' + g.fix); });
    var seen = {};
    result.sentences.forEach(function (s) {
      s.tags.forEach(function (t) {
        if (seen[t.code]) return;
        seen[t.code] = 1;
        problems.push('【句子级】' + t.name + '：' + t.why.split('。')[0] + '。' + (t.fix ? '改法：' + t.fix : ''));
      });
    });

    var styleBlock = '';
    if (profile && profile.metrics) {
      var m = profile.metrics;
      styleBlock = [
        '',
        '【按这个人的说话习惯改（重要，优先级高于"通用口语"）】',
        '1. 句子平均 ' + m.avgLen + ' 字，中位数 ' + m.medianLen + ' 字；长短必须跳，每段至少一个 10 字以内的短句。',
        '2. 语气词每百字 ' + m.fillerPer100 + ' 个' + (m.fillerTop.length ? '，常用「' + m.fillerTop.join('」「') + '」，别用他没说过的语气词' : '，他基本不用语气词，不要硬加'),
        '3. 第一人称每百字 ' + m.firstPersonPer100 + ' 次，允许"我""咱们"。',
        '4. 连接词每百字 ' + m.connPer100 + ' 个' + (m.connTop.length ? '，只用「' + m.connTop.join('」「') + '」这类' : '，尽量不用书面连接词') + '。',
        '5. 具体度每百字至少 ' + Math.max(1, Math.ceil(m.concretePer100)) + ' 处真实数字/时间/金额，原文没有的用"[待补]"占位，不许编。',
        m.punctPer100.exclaim < 0.3 ? '6. 不要用感叹号。' : '6. 感叹号可以少量用。',
        ''
      ].join('\n');
    }

    return [
      '下面这段文字被检测出 ' + result.score + ' 分的 AI 味。请你做一次"人味改写"。',
      '',
      '【必须遵守】',
      '1. 不许增加原文没有的事实、数字、人名、经历、引语。需要具体信息的地方，用"[待补：xxx]"占位。',
      '2. 不许改变结论和立场。',
      '3. 不许写成"首先/其次/最后"的三段式，不许用排比句。',
      '4. 句子长度必须跳：每段至少一个 10 字以内短句，最长句不超过 40 字。',
      '5. 至少出现 2 处第一人称的主观判断（我觉得/我看/说实话/说白了）。',
      '6. 删掉所有拔高词（具有重要意义、赋能、助力、全方位、深入……）。',
      '7. 段落长短不要一样，允许某段只有一句话。',
      styleBlock,
      '【这篇的具体毛病，逐条改掉】',
      problems.map(function (p, i) { return (i + 1) + '. ' + p; }).join('\n'),
      '',
      '【原文】',
      '"""',
      String(original || '').trim(),
      '"""',
      '',
      '只输出改好的正文，不要解释。'
    ].join('\n');
  }
  E.buildFixPrompt = buildFixPrompt;

  // 安全自动修复（只做不会改错事的替换）
  function autoFix(text, level) {
    var t = String(text || '');
    var log = [];
    level = level == null ? 2 : level;
    // 1. 拔高词替换
    INFLATE.forEach(function (row) {
      if (t.indexOf(row[0]) >= 0) {
        var n = countPhrase(t, row[0]);
        t = t.split(row[0]).join(row[1]);
        log.push('「' + row[0] + '」→「' + row[1] + '」×' + n);
      }
    });
    // 1b. 营销套话替换（与 market 诊断规则对齐）
    MARKET_CLICHE.forEach(function (row) {
      if (t.indexOf(row[0]) >= 0) {
        var n2 = countPhrase(t, row[0]);
        t = t.split(row[0]).join(row[1]);
        log.push('「' + row[0] + '」→「' + row[1] + '」×' + n2);
      }
    });
    // 2. 套话开场
    CLICHE_OPEN.forEach(function (c) {
      if (t.indexOf(c) === 0) {
        t = t.slice(c.length).replace(/^[，,、。\s]+/, '');
        log.push('删除开场套话「' + c + '」');
      }
    });
    // 3. 结构和词级：直接复用口播重写那一套规则（这是效果最好的部分）
    var rw = spokenRewrite(t, level);
    rw.applied.forEach(function (a) {
      log.push(a.from + (a.rule ? '：改写了这句' : a.to ? '→「' + a.to + '」' : '（删掉）'));
    });
    t = rw.text;
    // 4. 翻译腔补漏（口播规则之外的写法）
    t = t.replace(/起到([^。！？，]{0,10})的作用/g, function (m0, x) { log.push('「起到' + x + '的作用」→「' + x + '」'); return x; });
    t = t.replace(/具有一定的/g, function () { log.push('「具有一定的」→「有点」'); return '有点'; });
    // 5. 结论升华
    t = t.replace(/^(总之|综上|总的来说|总结一下)[，,]\s*/gm, function () { log.push('删除结尾「总之」类连接'); return ''; });
    // 6. 断长句
    var paras = splitParagraphs(t);
    var outParas = [];
    paras.forEach(function (p) {
      var sents = splitSentences(p);
      var newS = sents.map(function (s) {
        if (charCount(s) <= 45) return s;
        var parts = splitForSpeech(s.replace(/[。！？!?…]+$/, ''), 26);
        if (parts.length <= 1) return s;
        log.push('长句切成 ' + parts.length + ' 句');
        return parts.join('。') + '。';
      });
      outParas.push(newS.join(''));
    });
    return { text: outParas.join('\n\n'), log: log.slice(0, 40) };
  }
  E.autoFix = autoFix;

  /* ---------------- 5. 画面真实感处方 ---------------- */

  var VIDEO_LIB = {
    issues: [
      { id: 'smooth', name: '画面太干净、太滑', weight: 3, fix: '加轻噪点 + 轻微色差，皮肤不要磨到没有纹理' },
      { id: 'float', name: '运镜像无人机飘', weight: 3, fix: '一个镜头只留一个运动方向，或者干脆改成固定机位' },
      { id: 'light', name: '光没有来处', weight: 3, fix: '给画面一个明确主光方向，允许一半脸暗下去' },
      { id: 'hand', name: '手/物件动作穿模', weight: 2, fix: '切短镜头，每个动作 4–8 秒，避开手部特写' },
      { id: 'talk', name: '口型和声音对不上', weight: 2, fix: '改成旁白/背影/侧脸，或者干脆画外音' },
      { id: 'text', name: '画面里的文字是糊的', weight: 1, fix: '不要指望生成文字，后期贴字' },
      { id: 'skin', name: '人脸塑料感', weight: 2, fix: '降锐化，加一点点噪点，别用磨皮' },
      { id: 'sound', name: '只有配乐，没有环境声', weight: 3, fix: '铺一层房间底噪/街道底噪，音量 -34dB 左右' },
      { id: 'fps', name: '帧率不对，像快进', weight: 1, fix: '统一转 30fps，避免 24fps 直接发短视频' },
      { id: 'loop', name: '一镜到底太长', weight: 2, fix: '每 5–10 秒切一次，加一个插入镜头' }
    ],
    ffmpeg: {
      grain: {
        title: '加轻颗粒（模拟手机高感）',
        why: '真实素材在低光下必然有噪点，零噪点是"生成"的强信号。alls 控制在 4–6，再高就成雪花屏了。',
        cmd: 'ffmpeg -i in.mp4 -vf "noise=alls=5:allf=t+u" -c:v libx264 -crf 20 -c:a copy out.mp4'
      },
      hand: {
        title: '轻微手持感',
        why: '固定机位过于完美；真实手持有 0.1–0.3 度的不规则晃动。先放大 4% 再微旋转，边缘不会露黑边。',
        cmd: 'ffmpeg -i in.mp4 -vf "scale=trunc(iw*1.04/2)*2:trunc(ih*1.04/2)*2,rotate=0.0025*sin(2*PI*t*0.8):ow=iw:oh=ih,scale=trunc(iw/1.04/2)*2:trunc(ih/1.04/2)*2" -c:v libx264 -crf 20 -c:a copy out.mp4'
      },
      fps: {
        title: '统一到 30fps',
        why: '短视频平台按 30/60fps 播放，24fps 素材会有轻微顿感，看着"不对"。',
        cmd: 'ffmpeg -i in.mp4 -r 30 -c:v libx264 -crf 20 -c:a copy out.mp4'
      },
      roomtone: {
        title: '铺环境底噪',
        why: '纯静音+配乐是 AI 视频的典型听感，真人拍摄一定有房间声。音量压到 -34dB 上下，听得见但注意不到。',
        cmd: 'ffmpeg -i in.mp4 -f lavfi -i "anoisesrc=c=pink:r=48000:a=0.008" -filter_complex "[0:a]aformat=channel_layouts=stereo[a0];[a0][1:a]amix=inputs=2:duration=first:weights=1 0.5[a]" -map 0:v -map "[a]" -c:v copy -c:a aac -b:a 160k out.mp4'
      },
      silentaudio: {
        title: '视频没有音轨？先补一条空音轨',
        why: '上面几条命令里有音频滤镜，原片是纯画面（很多人用 AI 生成的就是无声的）会直接报错，先跑这条。',
        cmd: 'ffmpeg -i in.mp4 -f lavfi -i anullsrc=r=48000:cl=stereo -shortest -c:v copy -c:a aac -b:a 128k in2.mp4'
      },
      grade: {
        title: '压一点饱和、加一点对比',
        why: '生成画面普遍偏艳偏亮，压下来更像普通手机拍的。',
        cmd: 'ffmpeg -i in.mp4 -vf "eq=saturation=0.94:contrast=1.03:brightness=-0.01" -c:v libx264 -crf 20 -c:a copy out.mp4'
      },
      combo: {
        title: '一整套做完（适合最后一步）',
        why: '按顺序叠加：帧率→调色→手持→颗粒，最接近"手机随手拍"的观感。环境声要单独跑 roomtone 那条。',
        cmd: 'ffmpeg -i in.mp4 -vf "fps=30,eq=saturation=0.94:contrast=1.03,scale=trunc(iw*1.04/2)*2:trunc(ih*1.04/2)*2,rotate=0.0025*sin(2*PI*t*0.8):ow=iw:oh=ih,scale=trunc(iw/1.04/2)*2:trunc(ih/1.04/2)*2,noise=alls=5:allf=t+u" -c:v libx264 -crf 21 -c:a copy out.mp4'
      }
    }
  };

  function videoPrescribe(opts) {
    opts = opts || {};
    var picked = (opts.issues || []).map(function (id) {
      var f = VIDEO_LIB.issues.filter(function (x) { return x.id === id; })[0];
      return f;
    }).filter(Boolean).sort(function (a, b) { return b.weight - a.weight; });

    var recs = [];
    picked.forEach(function (p) { recs.push({ name: p.name, fix: p.fix, weight: p.weight }); });

    // 固定必做项
    var musts = [
      { name: '先拍一条真的当锚点', fix: '同一个场景，用手机实拍 5 秒（手、桌面、窗外都行），插在生成镜头中间。一条真镜头能拉高整条片子的可信度。' },
      { name: '镜头长度压到 4–8 秒', fix: '生成镜头越长，破绽越多。宁可多切，不要一镜到底。' },
      { name: '加一个"没用"的细节', fix: '桌上一杯水、窗外一辆车、衣服上一点褶。生成画面普遍缺这种无关信息，而真实场景里到处都是。' }
    ];

    var cmds = [];
    var issueIds = (opts.issues || []);
    if (issueIds.indexOf('sound') >= 0) cmds.push(VIDEO_LIB.ffmpeg.silentaudio);
    if (issueIds.indexOf('smooth') >= 0 || issueIds.indexOf('skin') >= 0) cmds.push(VIDEO_LIB.ffmpeg.grain);
    if (issueIds.indexOf('float') >= 0) cmds.push(VIDEO_LIB.ffmpeg.hand);
    if (issueIds.indexOf('sound') >= 0) cmds.push(VIDEO_LIB.ffmpeg.roomtone);
    if (issueIds.indexOf('fps') >= 0) cmds.push(VIDEO_LIB.ffmpeg.fps);
    if (issueIds.length >= 3) cmds.push(VIDEO_LIB.ffmpeg.grade);
    if (cmds.length >= 2) cmds.push(VIDEO_LIB.ffmpeg.combo);

    return { picked: recs, musts: musts, cmds: cmds };
  }
  E.videoLib = VIDEO_LIB;
  E.videoPrescribe = videoPrescribe;

  /* ---------------- 6. 一条流水线（智能体主入口） ---------------- */

  // 输入一段文字（可选：这条要出片 + 画面问题），一次跑完：
  // 诊断 → 自动选力度 → 口语重写 → 断句标重音 → 复查 → 字幕 → 出片处方
  function pipeline(text, opts) {
    opts = opts || {};
    var src = String(text || '').trim();
    var lang = langOf(src);
    if (!src) return { ok: false, msg: '先把稿子粘进来。' };
    if (lang === 'en') {
      return { ok: false, msg: '这是英文稿。四个工具的逻辑都是按中文写的（句长、语气词、连接词习惯），英文稿不适用。' };
    }
    var d1 = diagnose(src);
    if (!d1.ok) return { ok: false, msg: d1.msg || '内容太短，至少给一两句话再看。' };

    var score1 = d1.score;
    // 自动定力度：分数高说明骨架也坏了，才用最狠的一档
    var level = score1 >= 55 ? 3 : (score1 >= 30 ? 2 : 1);
    var levelText = level === 3 ? '狠（连骨架一起拆）' : (level === 2 ? '标准（换词＋软语气＋拆骨架）' : '轻（只换书面词）');

    var sp = speakScript(src, {
      level: level,
      wpm: opts.wpm || 240,
      maxLen: opts.maxLen || 24,
      stress: opts.stress !== false
    });
    if (!sp.rows.length) return { ok: false, msg: '没切出句子来，检查一下有没有标点。' };

    var d2 = diagnose(sp.plain);
    var score2 = d2.ok ? d2.score : 0;

    // 改动清单去重，同类只留一条
    var seen = {}, changes = [];
    (sp.applied || []).forEach(function (a) {
      var k = a.from;
      if (seen[k]) { seen[k].n += (a.n || 1); return; }
      seen[k] = { from: a.from, to: a.to, n: a.n || 1, label: a.label, rule: !!a.rule };
      changes.push(seen[k]);
    });

    var video = null;
    if (opts.video) {
      video = videoPrescribe({ issues: opts.issues || [] });
      video.issues = (opts.issues || []).map(function (id) {
        var f = VIDEO_LIB.issues.filter(function (x) { return x.id === id; })[0];
        return f ? f.name : id;
      });
    }

    return {
      ok: true,
      lang: lang,
      level: level,
      levelText: levelText,
      score1: score1,
      score2: score2,
      levelText1: d1.levelText,
      levelText2: d2.ok ? d2.levelText : '',
      top1: (d1.topTags || []).slice(0, 3),
      top2: (d2.topTags || []).slice(0, 3),
      lines: sp.rows.length,
      chars: sp.stats.chars,
      seconds: sp.stats.seconds,
      rows: sp.rows,
      plain: sp.plain,
      script: sp.script,
      srt: sp.srt,
      changes: changes,
      video: video,
      // 结构化建议：成品还剩多少味、下一步该干什么
      advice: score2 >= 55
        ? '词和骨架都改过了，分数还高，说明这段本身没有具体信息（没人、没数、没场景）。这种东西改不出来，只能补素材。'
        : (score2 >= 30
          ? '骨架清干净了，还剩一点书面感。要更自然，往里面塞一件真事：一个数字、一个下午、一个人的名字。'
          : '可以拿去念了。再想更像人，就把第一句换成你当时看到的具体场景。')
    };
  }
  E.pipeline = pipeline;

  /* ---------------- 导出 ---------------- */

  E.version = '2.1.0';

  root.HumanVoice = E;
  if (typeof module !== 'undefined' && module.exports) module.exports = E;
})(typeof window !== 'undefined' ? window : globalThis);














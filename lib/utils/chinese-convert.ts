/**
 * Chinese Traditional ↔ Simplified conversion using opencc-js,
 * plus Taiwan/HK ↔ Mainland movie/series/anime title normalization for search.
 */

import * as OpenCC from 'opencc-js';

let t2sConverter: ((text: string) => string) | null = null;
let s2tConverter: ((text: string) => string) | null = null;

/**
 * High-frequency Taiwan / Hong Kong film, drama & anime title aliases
 * that differ in wording (not just Traditional/Simplified characters)
 * from Mainland China CMS source titles.
 * Keys are stored in Simplified characters (after OpenCC t2s) for fast lookup.
 */
const REGIONAL_TITLE_ALIASES: Record<string, string> = {
  // Movies
  '黑客任务': '黑客帝国',
  '骇客任务': '黑客帝国',
  '神隐少女': '千与千寻',
  '刺激1995': '肖申克的救赎',
  '星际效应': '星际穿越',
  '全面启动': '盗梦空间',
  '玩命关头': '速度与激情',
  '不可能的任务': '碟中谍',
  '魔戒': '指环王',
  '哈比人': '霍比特人',
  '星际大战': '星球大战',
  '神鬼奇航': '加勒比海盗',
  '捍卫任务': '疾速追杀',
  '捍卫战士': '壮志凌云',
  '铁达尼号': '泰坦尼克号',
  '脑筋急转弯': '头脑特工队',
  '动物方城市': '疯狂动物城',
  '可可夜总会': '寻梦环游记',
  '天外奇迹': '飞屋环游记',
  '瓦力': '机器人总动员',
  '料理鼠王': '美食总动员',
  '怪兽电力公司': '怪兽公司',
  '冰雪奇缘': '冰雪奇缘',
  '蜘蛛人': '蜘蛛侠',
  '钢铁人': '钢铁侠',
  '雷神索尔': '雷神',
  '美国队长': '美国队长',
  '黑豹': '黑豹',
  '奇异博士': '奇异博士',
  '星际异攻队': '银河护卫队',
  '死侍': '死侍',
  '金刚狼': '金刚狼',
  '罗根': '金刚狼3',
  '黑暗骑士': '蝙蝠侠：黑暗骑士',
  '小丑': '小丑',
  '尸速列车': '釜山行',
  '寄生上流': '寄生虫',
  '与神同行': '与神同行',
  '我的野蛮女友': '我的野蛮女友',
  '当男人恋爱时': '当男人恋爱时',
  '周处除三害': '周处除三害',
  '你的名字': '你的名字',
  '铃芽之旅': '铃芽之旅',
  '天气之子': '天气之子',
  '霍尔的移动城堡': '哈尔的移动城堡',
  '魔法公主': '幽灵公主',
  '天空之城': '天空之城',
  '龙猫': '龙猫',
  '风之谷': '风之谷',
  '魔女宅急便': '魔女宅急便',
  '神鬼传奇': '木乃伊',
  '神鬼战士': '角斗士',
  '明天过后': '后天',
  '世界末日': '绝世天劫',
  '绝地任务': '勇闯夺命岛',
  '空中监狱': '空中监狱',
  '变脸': '变脸',
  '终极警探': '虎胆龙威',
  '魔鬼终结者': '终结者',
  '异形': '异形',
  '侏罗纪世界': '侏罗纪世界',
  '哥吉拉': '哥斯拉',
  '沙丘': '沙丘',
  '奥本海默': '奥本海默',
  '阿凡达': '阿凡达',

  // TV Series & K-Dramas
  '冰与火之歌': '权力的游戏',
  '权力游戏': '权力的游戏',
  '纸房子': '纸钞屋',
  '阴尸路': '行尸走肉',
  '六人行': '老友记',
  '宅男行不行': '生活大爆炸',
  '新世纪福尔摩斯': '神探夏洛克',
  '黑镜': '黑镜',
  '怪奇物语': '怪奇物语',
  '绝命毒师': '绝命毒师',
  '绝命律师': '风骚律师',
  '越狱风云': '越狱',
  '泪之女王': '眼泪女王',
  '异能': '超异能族',
  '社内相亲': '社内相亲',
  '爱的迫降': '爱的迫降',
  '鬼怪': '孤单又灿烂的神：鬼怪',
  '非常律师禹英禑': '非常律师禹英禑',
  '黑暗荣耀': '黑暗荣耀',
  '鱿鱼游戏': '鱿鱼游戏',

  // Anime
  '间谍家家酒': '间谍过家家',
  '航海王': '海贼王',
  '七龙珠': '龙珠',
  '鬼灭之刃': '鬼灭之刃',
  '进击的巨人': '进击的巨人',
  '咒术回战': '咒术回战',
  '葬送的芙莉莲': '葬送的芙莉莲',
  '哆啦a梦': '哆啦A梦',
  '蜡笔小新': '蜡笔小新',
  '名侦探柯南': '名侦探柯南',
  '灌篮高手': '灌篮高手',
  '排球少年': '排球少年',
  '钢之炼金术师': '钢之炼金术师',
  '死亡笔记本': '死亡笔记',
  '刀剑神域': '刀剑神域',
  '关于我转生变成史莱姆这档事': '关于我转生变成史莱姆这档事',
  '我独自升级': '我独自升级',
  '链锯人': '电锯人',
  '胆大党': '胆大党',
  '药师少女的独语': '药屋少女的呢喃',
};

function getT2SConverter() {
  if (!t2sConverter) {
    // Use pure character conversion ('tw' -> 'cn') so movie/anime titles containing
    // words like '文字' (e.g. '頭文字D') are never altered into IT terms ('文本').
    // Regional title differences are handled explicitly by REGIONAL_TITLE_ALIASES.
    t2sConverter = OpenCC.Converter({ from: 'tw', to: 'cn' });
  }
  return t2sConverter;
}

function getS2TConverter() {
  if (!s2tConverter) {
    s2tConverter = OpenCC.Converter({ from: 'cn', to: 'tw' });
  }
  return s2tConverter;
}

/**
 * Convert Traditional Chinese (including TW/HK phrases) to Simplified Chinese.
 * Used for search query normalization and cross-script matching.
 */
export function traditionalToSimplified(text: string): string {
  if (!text) return '';
  return getT2SConverter()(text);
}

/**
 * Convert Simplified Chinese to Traditional Chinese (Taiwan standard + phrases).
 * Used for UI locale conversion.
 */
export function simplifiedToTraditional(text: string): string {
  if (!text) return '';
  return getS2TConverter()(text);
}

/**
 * Normalize text for Traditional/Simplified-insensitive comparison.
 */
export function normalizeChineseForMatch(text: string): string {
  if (!text) return '';
  return traditionalToSimplified(text)
    .toLowerCase()
    .replace(/\u3000/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

/**
 * Resolve one or more Simplified Chinese search queries from user input.
 * - First converts Traditional Chinese (and TW phrases) to Simplified Chinese.
 * - If the query matches a known Taiwan/HK movie/drama/anime alias, places the
 *   Mainland title first and keeps the direct T2S conversion as a fallback.
 */
export function resolveSearchQueries(query: string): string[] {
  const trimmed = query.trim();
  if (!trimmed) return [];

  const simplified = traditionalToSimplified(trimmed).trim();
  const lowerSimplified = simplified.toLowerCase();
  const queries: string[] = [];

  // Exact alias match
  const exactAlias = REGIONAL_TITLE_ALIASES[lowerSimplified];
  if (exactAlias && exactAlias.toLowerCase() !== lowerSimplified) {
    queries.push(exactAlias);
  } else {
    // Prefix/substring alias match (e.g. "玩命關頭9" -> "速度与激情9", "蜘蛛人：無家日" -> "蜘蛛侠：无家日")
    for (const [twKey, cnVal] of Object.entries(REGIONAL_TITLE_ALIASES)) {
      if (twKey !== cnVal.toLowerCase() && lowerSimplified.includes(twKey)) {
        const replaced = simplified.replace(new RegExp(twKey.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), 'i'), cnVal);
        if (replaced && replaced.toLowerCase() !== lowerSimplified) {
          queries.push(replaced);
          break;
        }
      }
    }
  }

  if (simplified && !queries.some(q => q.toLowerCase() === lowerSimplified)) {
    queries.push(simplified);
  }

  return queries;
}

/**
 * Primary Simplified Chinese search query for CMS API requests.
 */
export function getPrimarySearchQuery(query: string): string {
  const queries = resolveSearchQueries(query);
  return queries[0] || query.trim();
}

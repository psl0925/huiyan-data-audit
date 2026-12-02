/* ==========================================================================
   慧眼 HUIYAN · 环境监测数据弄虚作假智能判定系统
   app.js —— 全部逻辑在此，无外部依赖，双击 index.html 即可运行
   【版本】v1.4  build 2026-12-01  R401 分层判据 + 页面构建号
   --------------------------------------------------------------------------
   目录
     1. 参数定义
     2. 工具函数：随机数、统计量
     3. 演示数据集生成（正常 / 仪器异常 / 人工编造）
     4. CSV 解析
     5. 五层检测：L1 结构 · L2 逻辑 · L3 统计 · L4 编造痕迹
     6. L5 评分与分级
     7. 图表渲染（纯 SVG 手绘）
     8. 问题清单渲染
     9. 审核意见书生成
    10. 交互绑定
   ========================================================================== */

/* ------------------------------------------------------------------ *
 * 1. 参数定义
 *    limit: 排放限值（用于判定"超标"，与"造假"无关）
 *    max:   仪器量程上限
 *    prec:  记录精度（小数位），末位数字分析依赖它
 * ------------------------------------------------------------------ */
const PARAMS = [
  {k:'cod',  name:'化学需氧量', abbr:'COD',  unit:'mg/L',  limit:100, max:2000, prec:1, color:'#1b4d7a'},
  {k:'nh3n', name:'氨氮',       abbr:'氨氮',  unit:'mg/L',  limit:15,  max:200,  prec:2, color:'#1e88a8'},
  {k:'tn',   name:'总氮',       abbr:'总氮',  unit:'mg/L',  limit:30,  max:300,  prec:2, color:'#6d4fc4'},
  {k:'tp',   name:'总磷',       abbr:'总磷',  unit:'mg/L',  limit:1.0, max:20,   prec:3, color:'#0f7b5f'},
  {k:'ss',   name:'悬浮物',     abbr:'SS',   unit:'mg/L',  limit:70,  max:2000, prec:0, color:'#b45309'},
  {k:'ph',   name:'pH 值',      abbr:'pH',   unit:'无量纲', limit:[6,9], max:14, prec:2, color:'#7e93a6'},
  {k:'flow', name:'废水流量',   abbr:'流量',  unit:'m³/h',  limit:null, max:8000, prec:0, color:'#2f6fed'}
];
const PMAP = {};
PARAMS.forEach(p => PMAP[p.k] = p);

/* 排放限值的统一表述 */
const limitText = p => p.limit === null ? '—' : (Array.isArray(p.limit) ? p.limit.join('~') : String(p.limit));

/* ------------------------------------------------------------------ *
 * 2. 工具函数
 * ------------------------------------------------------------------ */
const $  = s => document.querySelector(s);
const $$ = s => Array.from(document.querySelectorAll(s));

/* 确定性随机数：同一种子每次生成完全相同的数据，保证结果可复现 */
function rngFactory(seed) {
  let s = seed >>> 0;
  return function () {
    s = (s + 0x6D2B79F5) | 0;
    let t = Math.imul(s ^ (s >>> 15), 1 | s);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}
/* 近似标准正态（三个均匀分布相加，方差恰为 1） */
const gauss = r => (r() + r() + r() - 1.5) * 2;

const mean = a => a.reduce((x, y) => x + y, 0) / a.length;
function stdev(a) {
  const m = mean(a);
  return Math.sqrt(a.reduce((s, v) => s + (v - m) ** 2, 0) / a.length);
}
function median(a) {
  const b = a.slice().sort((x, y) => x - y);
  const n = b.length;
  return n % 2 ? b[(n - 1) / 2] : (b[n / 2 - 1] + b[n / 2]) / 2;
}
/* 绝对中位差：比标准差更耐得住极端值干扰 */
function mad(a) {
  const m = median(a);
  return median(a.map(v => Math.abs(v - m)));
}
/* 皮尔逊相关系数 */
function pearson(x, y) {
  const n = x.length, mx = mean(x), my = mean(y);
  let sxy = 0, sxx = 0, syy = 0;
  for (let i = 0; i < n; i++) {
    sxy += (x[i] - mx) * (y[i] - my);
    sxx += (x[i] - mx) ** 2;
    syy += (y[i] - my) ** 2;
  }
  return (sxx && syy) ? sxy / Math.sqrt(sxx * syy) : 0;
}
const roundTo = (v, step) => Math.round(v / step) * step;
const fix = (v, p) => Number(v.toFixed(p));

/* 按显示宽度补空格（中文字符占 2 列），用于文本报告对齐 */
const wlen = s => Array.from(String(s)).reduce((a, ch) =>
  a + (/[\u3000-\u303f\u4e00-\u9fa5\uff00-\uffef]/.test(ch) ? 2 : 1), 0);
function padW(s, n) {
  s = String(s);
  const w = wlen(s);
  return w >= n ? s : s + ' '.repeat(n - w);
}

/* ------------------------------------------------------------------ *
 * 3. 演示数据集生成
 *    三种模式共用同一套基础波动，再分别注入不同的"问题特征"
 * ------------------------------------------------------------------ */
const N = 720;                      // 30 天 × 24 小时
const START = new Date(2025, 2, 1, 0, 0, 0);
const stamp = i => {
  const d = new Date(START.getTime() + i * 3600000);
  const mm = String(d.getMonth() + 1).padStart(2, '0');
  const dd = String(d.getDate()).padStart(2, '0');
  const hh = String(d.getHours()).padStart(2, '0');
  return {d, label:`${mm}-${dd} ${hh}:00`, day:d.getDate(), hour:d.getHours()};
};

function buildBase() {
  const r = rngFactory(20250301);
  const rows = [];
  for (let i = 0; i < N; i++) {
    const st = stamp(i);
    /* 生产班次：白天负荷高，形成真实的昼夜波动 */
    const shift = (st.hour >= 8 && st.hour <= 20) ? 1 : 0;
    /* 月度生产负荷缓慢变化，使数据跨越约一个数量级（Benford 判据的前提） */
    const monthTrend = 0.92 + 0.30 * Math.sin(i / N * Math.PI * 1.6 + 0.4);

    let cod  = (44 + 10 * shift + 4.5 * Math.sin(i / 9)) * monthTrend + gauss(r) * 3.4;
    let nh3n = (1.9 + 0.45 * shift + 0.16 * Math.sin(i / 7 + 1)) * monthTrend + gauss(r) * 0.2;
    let tp   = (0.34 + 0.07 * shift) * monthTrend + gauss(r) * 0.045;
    let ss   = (19 + 5 * shift + 3 * Math.sin(i / 5)) * monthTrend + gauss(r) * 3;

    /* 三次真实超标事件（生产事故 / 检修排放），属正常波动范围 */
    if ((i >= 132 && i <= 137) || (i >= 402 && i <= 405) || (i >= 611 && i <= 615)) {
      cod *= 1.75; nh3n *= 1.9; ss *= 1.5;
    }

    nh3n = Math.max(0.08, nh3n);
    tp = Math.max(0.02, tp);

    /* 总氮 = 氨氮 + 硝态氮等，必须恒大于氨氮，否则逻辑上不成立 */
    let tn = nh3n + 2.4 + gauss(r) * 0.32;
    let ph = 7.2 + 0.12 * Math.sin(i / 17) + gauss(r) * 0.09;
    let flow = Math.max(40, (175 + 45 * shift + 20 * Math.sin(i / 11)) * monthTrend + gauss(r) * 13);

    rows.push({
      t: st.d, label: st.label, hour: st.hour, day: st.day,
      cod: fix(Math.max(1, cod), 1),
      nh3n: fix(nh3n, 2),
      tn: fix(tn, 2),
      tp: fix(tp, 3),
      ss: Math.round(Math.max(1, ss)),
      ph: fix(ph, 2),
      flow: Math.round(Math.max(0, flow))
    });
  }
  return rows;
}

/* 模式 B：仪器异常 —— 凌晨死值、序列过度平滑 */
function makeInstrument(base) {
  const rows = base.map(o => ({...o}));
  const keys = ['cod', 'nh3n', 'tn', 'tp', 'ss', 'ph', 'flow'];
  for (let day = 0; day < 30; day++) {
    /* 每天 01:00~05:00 五个小时沿用前一天 23:00 的值（传感器死值） */
    const src = day * 24 + 23;
    for (let h = 1; h <= 5; h++) {
      const idx = day * 24 + h;
      if (src < 0 || idx >= N) continue;
      keys.forEach(k => rows[idx][k] = rows[src][k]);
    }
  }
  /* 总氮分析仪故障：整天输出同一个日均值，序列几乎没有波动 */
  const gMean = rows.reduce((x, o) => x + o.tn, 0) / rows.length;
  for (let day = 0; day < 30; day++) {
    const a = day * 24, b = Math.min(N, a + 24);
    const vals = [];
    for (let i = a; i < b; i++) vals.push(rows[i].tn);
    const m = (vals.reduce((x, y) => x + y, 0) / vals.length + gMean) / 2;
    const maxNh = Math.max(...vals.slice(0, 0).concat(rows.slice(a, b).map(o => o.nh3n)));
    const val = Math.max(m, maxNh + 0.8);   // 保证不低于氨氮，避免制造假矛盾
    for (let i = a; i < b; i++) rows[i].tn = fix(val, 2);
  }

  /* 悬浮物采样泵堵塞：整月输出同一个值，序列完全无波动 */
  const ssMean = Math.round(rows.reduce((x, o) => x + o.ss, 0) / rows.length);
  rows.forEach(o => { o.ss = ssMean; });

  /* 每 8 小时做一次三点移动平均（设备端"平滑"处理），使序列异常平滑 */
  for (let i = 1; i < N - 1; i += 8) {
    for (let j = 0; j < 3; j++) {
      const idx = i + j;
      if (idx <= 0 || idx >= N - 1) continue;
      keys.forEach(k => {
        if (k === 'ph') return;
        rows[idx][k] = fix((rows[idx - 1][k] + rows[idx][k] + rows[idx + 1][k]) / 3, PMAP[k].prec);
      });
    }
  }
  return rows;
}

/* 模式 C：人工编造 —— 取整偏好、逻辑矛盾、整段复制、超标被抹平 */
function makeManual(base) {
  const r = rngFactory(777);
  const rows = base.map(o => ({...o}));

  /* ① 数值取整：约七成数据被改成 0.5 或 0.05 的整数倍，末位只剩 0 和 5 */
  rows.forEach(o => {
    if (r() < 0.72) {
      o.cod = fix(roundTo(o.cod, 0.5), 1);
      o.ss = Math.round(roundTo(o.ss, 5));
      o.tp = fix(roundTo(o.tp, 0.05), 3);
    }
    if (r() < 0.7) {
      o.nh3n = fix(roundTo(o.nh3n, 0.05), 2);
      o.tn = fix(roundTo(o.tn, 0.05), 2);
    }
    /* 填表人偏爱"好记"的数：COD 被凑成 40、45、50 这类整数，流量凑成整十 */
    if (r() < 0.58) o.cod = fix([45, 46, 48, 50, 52][Math.floor(r() * 5)], 1);
    if (r() < 0.58) o.flow = [120, 150, 180, 200, 220][Math.floor(r() * 5)];
    if (r() < 0.6) o.ss = [12, 15, 18, 20, 22][Math.floor(r() * 5)];
  });

  /* ② 逻辑矛盾：12 处总氮被填得比氨氮还小 */
  [45, 118, 190, 263, 331, 402, 468, 519, 577, 623, 668, 701].forEach(i => {
    if (rows[i]) rows[i].tn = fix(Math.max(0.1, rows[i].nh3n - (0.3 + r() * 0.5)), 2);
  });

  /* ③ 逻辑矛盾：18 处流量为 0 但浓度照填 */
  [30, 96, 152, 214, 288, 340, 392, 441, 495, 548, 596, 640, 672, 690, 705, 712, 716, 719].forEach(i => {
    if (rows[i]) rows[i].flow = 0;
  });

  /* ④ 整段复制：连续 9 小时数据完全一致（填表时复制粘贴） */
  [560, 620].forEach(start => {
    for (let i = start + 1; i < start + 9 && i < N; i++) {
      rows[i] = {...rows[start], label: rows[i].label, t: rows[i].t, hour: rows[i].hour, day: rows[i].day};
    }
  });

  /* ⑤ 超标被抹平：所有超出限值的 COD 统一压到限值以下 */
  rows.forEach(o => {
    if (o.cod > 100) o.cod = fix(88 + r() * 8, 1);
    if (o.nh3n > 15) o.nh3n = fix(12.5 + r() * 1.8, 2);
  });

  return rows;
}

const DATASETS = {
  normal:     {name:'正常运行数据',   make:() => buildBase()},
  instrument: {name:'仪器异常数据',   make:() => makeInstrument(buildBase())},
  manual:     {name:'人工编造数据',   make:() => makeManual(buildBase())}
};

/* ------------------------------------------------------------------ *
 * 4. CSV 解析
 *    只做必要的容错：列名模糊匹配、缺失值识别、逐行报错定位
 * ------------------------------------------------------------------ */
function parseCSV(text) {
  const lines = text.split(/\r?\n/).map(l => l.trim()).filter(Boolean);
  if (lines.length < 2) throw new Error('数据至少需要一行表头加一行数据');
  const head = lines[0].split(/[,\t]/).map(s => s.trim());
  const colOf = {time:-1};
  head.forEach((h, i) => {
    const H = h.toLowerCase();
    if (/时间|日期|time|date/.test(H)) colOf.time = i;
    ['cod', 'nh3n', 'tn', 'tp', 'ss', 'ph', 'flow'].forEach(k => {
      const p = PMAP[k];
      if (H === k || H.includes(p.name) || H.includes(p.abbr.toLowerCase()) || (k === 'cod' && /化学需氧量|cod/.test(H))) colOf[k] = i;
    });
  });
  if (colOf.time < 0) throw new Error('未找到"时间"列，请把表头写成"时间"或"date"');

  const rows = [];
  for (let i = 1; i < lines.length; i++) {
    const cells = lines[i].split(/[,\t]/);
    const rawT = cells[colOf.time];
    if (!rawT) continue;
    const o = {label:rawT.trim(), t:null, hour:null, day:null};
    const parsed = new Date(rawT.replace(/\//g, '-'));
    if (!isNaN(parsed)) { o.t = parsed; o.hour = parsed.getHours(); o.day = parsed.getDate(); }
    PARAMS.forEach(p => {
      const ci = colOf[p.k];
      o[p.k] = null;
      if (ci === undefined || ci < 0) return;
      const v = parseFloat(String(cells[ci] || '').replace(/[^\d.\-]/g, ''));
      if (!isNaN(v)) o[p.k] = v;
    });
    rows.push(o);
  }
  if (!rows.length) throw new Error('没有解析到有效数据行');
  return rows;
}

/* ------------------------------------------------------------------ *
 * 5. 五层检测
 *    每个检测函数返回若干个"问题条目"：
 *    {id, layer, title, why, sev(1~3), hits:[{idx,label}], extra}
 * ------------------------------------------------------------------ */
const collect = (rows, k) => rows.map(o => o[k]).filter(v => v !== null && v !== undefined && !isNaN(v));

/* ------------------------------------------------------------------ *
 * 法规依据映射
 *   对应《环境监测数据弄虚作假行为判定及处理办法》
 *   （环境保护部 环发〔2015〕175 号，2016 年 1 月 1 日起实施）
 *   第四条 = 篡改监测数据 14 种情形
 *   第五条 = 伪造监测数据  8 种情形
 *
 *   说明：并非所有异常都能定性为弄虚作假。
 *   结构性错误（如负值、量程越界）先归为数据质量问题，
 *   统计离群（R301）只作辅助线索，不单独定性——
 *   这条边界是刻意保留的，避免工具冤枉正常数据。
 * ------------------------------------------------------------------ */
const LEGAL = {
  R101: { ref:'第四条(十)',  kind:'篡改', txt:'故意不真实记录或者选择性记录原始数据', note:'缺测若集中在特定时段，可能构成选择性记录' },
  R102: { ref:'—',          kind:'质量', txt:'负值属录入错误或设备零点漂移，不直接定性', note:'' },
  R103: { ref:'第四条(十二)', kind:'篡改', txt:'对原始数据进行不合理修约、取舍', note:'超出量程的数值不可能由该设备测得' },
  R104: { ref:'第五条(四)',  kind:'伪造', txt:'伪造监测时间或者签名', note:'时间戳断档或重复即时间记录不真实' },
  R201: { ref:'第四条(十二)', kind:'篡改', txt:'对原始数据进行不合理修约、取舍', note:'化学上不可能成立的数值组合' },
  R202: { ref:'第四条(十三)', kind:'篡改', txt:'擅自修改数据', note:'' },
  R203: { ref:'第四条(十)',  kind:'篡改', txt:'故意不真实记录或者选择性记录原始数据', note:'停排时段仍填报浓度' },
  R204: { ref:'第四条(八)',  kind:'篡改', txt:'删除、修改、增加、干扰监测设备中存储、处理、传输的数据', note:'整行复制最典型的实现方式' },
  R301: { ref:'—',          kind:'线索', txt:'辅助线索，不单独定性为弄虚作假', note:'真实生产中的偶发超标同样会造成离群' },
  R302: { ref:'第五条(五)',  kind:'伪造', txt:'通过仪器数据模拟功能，或者植入模拟软件，凭空生成监测数据', note:'序列异常平滑，缺乏真实波动' },
  R303: { ref:'第四条(十三)', kind:'篡改', txt:'擅自修改数据', note:'局部改写会在相邻点留下跳变' },
  R304: { ref:'第四条(八)',  kind:'篡改', txt:'删除、修改、增加、干扰监测设备中存储、处理、传输的数据', note:'相关性坍塌说明两组数据来源不一致' },
  R401: { ref:'第四条(十二)', kind:'篡改', txt:'对原始数据进行不合理修约、取舍', note:'末位偏好 0 和 5 是修约的典型痕迹' },
  R402: { ref:'第四条(十二)', kind:'篡改', txt:'对原始数据进行不合理修约、取舍', note:'辅助判据，需与其他线索合并判断' },
  R403: { ref:'第五条(五)',  kind:'伪造', txt:'通过仪器数据模拟功能，或者植入模拟软件，凭空生成监测数据', note:'传感器故障输出的恒定死值' },
  R404: { ref:'第四条(十)',  kind:'篡改', txt:'故意不真实记录或者选择性记录原始数据', note:'选择性达标' }
};

/* 术语释义，供界面与报告引用 */
const LEGAL_DOC = '《环境监测数据弄虚作假行为判定及处理办法》（环发〔2015〕175 号）';

/* 规则短名，用于法规对照表 */
const RULE_NAME = {
  R101:'数据缺失',              R102:'出现负值',
  R103:'超出仪器量程',          R104:'时间戳断档或重复',
  R201:'总氮小于氨氮',          R202:'总磷大于总氮',
  R203:'流量为零但有浓度',      R204:'全部参数与前一小时相同',
  R301:'统计离群（3σ / 稳健 Z）', R302:'变异系数过小',
  R303:'相邻时段突变',          R304:'相关性结构异常',
  R401:'末位数字偏好 0 和 5',   R402:'首位数字偏离 Benford',
  R403:'连续同值（死值）',      R404:'达标率 100%'
};

/* ---------- L1 结构校验 ---------- */
function layer1(rows) {
  const issues = [];
  const n = rows.length;

  /* R101 缺测：任一参数为空 */
  const miss = {};
  PARAMS.forEach(p => {
    const hits = [];
    rows.forEach((o, i) => { if (o[p.k] === null || o[p.k] === undefined) hits.push({idx:i, label:o.label}); });
    if (hits.length) miss[p.k] = hits;
  });
  const missTotal = Object.values(miss).reduce((a, h) => a + h.length, 0);
  if (missTotal > 0) {
    const rate = missTotal / (n * PARAMS.length) * 100;
    const worst = Object.entries(miss).sort((a, b) => b[1].length - a[1].length)[0];
    issues.push({
      id:'R101', layer:1, sev: rate > 5 ? 2 : 1,
      title:`数据缺失 ${missTotal} 处（缺失率 ${rate.toFixed(2)}%）`,
      why:`缺失最集中的参数是「${PMAP[worst[0]].name}」，共 ${worst[1].length} 处。缺测本身不等于造假，但缺测集中的时段往往是需要重点核对的时段。`,
      hits: worst[1].slice(0, 3).concat(worst[1].length > 3 ? [{label:`等 ${worst[1].length} 处`}] : [])
    });
  }

  /* R102 负值 */
  const neg = [];
  rows.forEach((o, i) => PARAMS.forEach(p => {
    if (typeof o[p.k] === 'number' && o[p.k] < 0) neg.push({idx:i, label:`${o.label} ${p.abbr}`});
  }));
  if (neg.length) issues.push({
    id:'R102', layer:1, sev:2,
    title:`出现 ${neg.length} 处负值`,
    why:'浓度与流量在物理上不可能为负，负值通常来自录入错误或设备零点漂移。',
    hits: neg.slice(0, 3)
  });

  /* R103 超出仪器量程 */
  const over = [];
  rows.forEach((o, i) => PARAMS.forEach(p => {
    if (typeof o[p.k] === 'number' && p.limit !== null && o[p.k] > p.max) over.push({idx:i, label:`${o.label} ${p.abbr}=${o[p.k]}`});
  }));
  if (over.length) issues.push({
    id:'R103', layer:1, sev:2,
    title:`${over.length} 处数值超出仪器量程上限`,
    why:'超出量程的读数在物理上无法由该设备测得，通常是手工填写时未考虑设备能力。',
    hits: over.slice(0, 3)
  });

  /* R104 时间戳断档 */
  const gaps = [];
  for (let i = 1; i < rows.length; i++) {
    if (rows[i].t && rows[i - 1].t) {
      const dh = (rows[i].t - rows[i - 1].t) / 3600000;
      if (dh !== 1) gaps.push({idx:i, label:`${rows[i - 1].label} → ${rows[i].label}（间隔 ${dh} 小时）`});
    }
  }
  if (gaps.length) issues.push({
    id:'R104', layer:1, sev:2,
    title:`时间序列存在 ${gaps.length} 处断档或重复`,
    why:'小时均值序列应当逐小时连续。断档会让后续的突变检测失去参照，也可能掩盖超标时段。',
    hits: gaps.slice(0, 3)
  });

  return issues;
}

/* ---------- L2 逻辑规则 ---------- */
function layer2(rows) {
  const issues = [];

  /* R201 总氮 ≥ 氨氮 —— 最硬的矛盾 */
  const v201 = [];
  rows.forEach((o, i) => {
    if (o.tn !== null && o.nh3n !== null && o.tn < o.nh3n - 1e-6)
      v201.push({idx:i, label:`${o.label}  ${o.tn}<${o.nh3n}`});
  });
  if (v201.length) issues.push({
    id:'R201', layer:2, sev:3,
    title:`总氮小于氨氮，共 ${v201.length} 处`,
    why:'总氮是氨氮、硝态氮、亚硝态氮与有机氮的总和，在化学上不可能小于其中的氨氮分量。这类矛盾几乎只能来自人工填写错误，仪器随机误差无法解释。',
    hits: v201.slice(0, 3)
  });

  /* R202 总磷 ≤ 总氮 */
  const v202 = [];
  rows.forEach((o, i) => {
    if (o.tp !== null && o.tn !== null && o.tp > o.tn)
      v202.push({idx:i, label:`${o.label}  ${o.tp}>${o.tn}`});
  });
  if (v202.length) issues.push({
    id:'R202', layer:2, sev:2,
    title:`总磷大于总氮，共 ${v202.length} 处`,
    why:'污水中总磷浓度通常远低于总氮（一般相差一个数量级以上），总磷反超总氮说明两者之一存在录入错误。',
    hits: v202.slice(0, 3)
  });

  /* R203 流量为零但有浓度 */
  const v203 = [];
  rows.forEach((o, i) => {
    const hasConc = ['cod', 'nh3n', 'tn', 'tp', 'ss'].some(k => o[k] !== null && o[k] > 0);
    if (o.flow === 0 && hasConc) v203.push({idx:i, label:`${o.label}  流量0`});
  });
  if (v203.length) issues.push({
    id:'R203', layer:2, sev:3,
    title:`流量为零时仍存在污染物浓度，共 ${v203.length} 处`,
    why:'没有废水外排就不可能有排口浓度读数。若确为停产时段，浓度应记为缺测或零，而不是照抄一个浓度值。',
    hits: v203.slice(0, 3)
  });

  /* R204 整行复制：两种实现方式都要查
     (a) 与前一小时完全相同 —— 就地复制
     (b) 与 24 小时前完全相同 —— 把昨天整段抄到今天，相邻小时并不相同，故 (a) 抓不到
     七个参数物理上各自独立波动，同时与前一小时或昨日同时刻完全一致的概率趋近于零；
     为避免个别参数偶然重合造成误判，(a) 要求连续 3 条以上、(b) 要求连续 6 条以上。 */
  const v204 = [], v204d = [];
  const keys = ['cod', 'nh3n', 'tn', 'tp', 'ss', 'ph', 'flow'];
  for (let i = 1; i < rows.length; i++) {
    if (keys.every(k => rows[i][k] === rows[i - 1][k] && rows[i][k] !== null))
      v204.push({idx:i, label:`${rows[i].label}`});
    if (i >= 24 && keys.every(k => rows[i][k] === rows[i - 24][k] && rows[i][k] !== null))
      v204d.push({idx:i, label:`${rows[i].label}`});
  }
  if (v204.length >= 3 || v204d.length >= 6) {
    const byDay = v204d.length >= 6;
    issues.push({
      id:'R204', layer:2, sev: byDay || v204.length >= 12 ? 3 : 2,
      title: byDay
        ? `${v204d.length} 个时段的数据与 24 小时前完全相同，疑似整段复制`
        : `${v204.length} 个时段全部参数与前一小时完全一致`,
      why: byDay
        ? '同一排口连续多个小时的七项参数，与昨日同一时刻逐一完全相同。相邻小时之间数值各不相同，所以这类复制不会被「与前一小时相同」的检查发现；但七项独立监测参数同时重现昨日数值，在物理上不可能自然发生，只能是整段复制后改动了时间戳。'
        : '七个参数在物理上各自独立波动，同时完全相同的概率极低。这通常意味着数据被整行复制。',
      hits: (byDay ? v204d : v204).slice(0, 3),
      hitTotal: byDay ? v204d.length : v204.length
    });
  }

  return issues;
}

/* ---------- L3 统计检验 ---------- */
function layer3(rows) {
  const issues = [];
  const cvList = [];
  let outlierHits = [];
  let jumpHits = [];

  PARAMS.forEach(p => {
    const vals = collect(rows, p.k);
    if (vals.length < 20) return;
    const m = mean(vals), sd = stdev(vals), md = median(vals), dm = mad(vals);
    const cv = m > 0 ? sd / m : 0;
    if (p.k !== 'ph') cvList.push({k:p.k, cv});  // pH 是酸碱度，算相对波动没有意义

    /* 3σ 判据 + 稳健 Z 分数：两种判据任一命中即记为离群 */
    rows.forEach((o, i) => {
      const v = o[p.k];
      if (v === null || v === undefined) return;
      const by3s = sd > 0 && Math.abs(v - m) > 3 * sd;
      const robustZ = dm > 0 ? Math.abs(v - md) / (1.4826 * dm) : 0;
      if (by3s || robustZ > 3.5) outlierHits.push({idx:i, label:`${o.label} ${p.abbr}=${v}`});
    });

    /* 相邻突变：相邻两小时变化超过 6 倍标准差 */
    for (let i = 1; i < rows.length; i++) {
      const a = rows[i - 1][p.k], b = rows[i][p.k];
      if (a === null || b === null) continue;
      if (sd > 0 && Math.abs(b - a) > 6 * sd) jumpHits.push({idx:i, label:`${rows[i].label} ${p.abbr} ${a}→${b}`});
    }
  });

  /* R301 离群点 */
  if (outlierHits.length) {
    /* 去重（同一时刻多参数同时离群只算一条线索） */
    const byIdx = {};
    outlierHits.forEach(h => { (byIdx[h.idx] = byIdx[h.idx] || []).push(h.label); });
    const uniq = Object.keys(byIdx).map(i => ({idx:+i, label:byIdx[i][0]}));
    issues.push({
      id:'R301', layer:3, sev:1,
      title:`检出 ${uniq.length} 个时段的数值超出 3σ 或稳健 Z 判据`,
      why:'3σ 判据把偏离均值三倍标准差的点视为离群；稳健 Z 分数改用中位数与绝对中位差做基准，不受极端值干扰，作为 3σ 的补充。真实生产中偶发超标同样会造成离群，因此单凭本条不足以判定异常，需要结合其他线索。',
      hits: uniq.slice(0, 3), hitTotal: uniq.length
    });
  }

  /* R302 变异系数过小（数据过于平滑）
     要求至少覆盖 7 天（168 条）：单日之内工艺运行稳定，出水 COD、总氮的
     相对波动本就可能在 5%~10% 之间，属正常范围；真实波动需在更长时段
     （进水负荷变化、检修、季节影响）中才能显现。样本跨度不足时不予判定。 */
  const tooSmooth = rows.length >= 168 ? cvList.filter(o => o.cv < 0.10) : [];
  if (tooSmooth.length) issues.push({
    id:'R302', layer:3, sev:2,
    title:`${tooSmooth.length} 个参数的变异系数低于 10%，序列异常平滑`,
    why:`变异系数是标准差与均值之比，反映数据的相对波动幅度。涉及参数：${tooSmooth.map(o => PMAP[o.k].abbr).join('、')}。连续运行一个月以上的出水水质，受进水负荷、检修与季节影响，波动通常在 20%~35%；长期低于 10% 说明数据可能经过平滑处理或传感器输出被固定。本条要求数据跨度不少于 7 天，单日数据不参与判定。`,
    hits: tooSmooth.slice(0, 3).map(o => ({label:`${PMAP[o.k].abbr} CV=${(o.cv * 100).toFixed(1)}%`}))
  });

  /* R303 相邻突变 */
  if (jumpHits.length) issues.push({
    id:'R303', layer:3, sev:2,
    title:`${jumpHits.length} 处相邻时段数值突变超过 6σ`,
    why:'相邻两小时的监测值突然跳变又迅速回落，既可能是真实的间歇排放，也可能是数据被局部改写。应调取该时段的工况记录与设备日志比对。',
    hits: jumpHits.slice(0, 3)
  });

  /* R304 相关性结构异常 */
  const cod = collect(rows, 'cod'), flow = collect(rows, 'flow');
  if (cod.length === flow.length && cod.length > 50) {
    const nh = collect(rows, 'nh3n'), tnv = collect(rows, 'tn');
    const rnt = (nh.length === tnv.length && nh.length > 50) ? pearson(nh, tnv) : null;
    if (rnt !== null && rnt < 0.3) issues.push({
      id:'R304', layer:3, sev:3,
      title:'氨氮与总氮的相关性异常偏低',
      why:`氨氮与总氮的相关系数仅为 ${rnt.toFixed(2)}。正常情况下氨氮是总氮的主要组成部分，两者应高度正相关（一般 0.7 以上）。相关性坍塌说明两者的数据可能来自不同来源或被分别修改。`,
      hits: [{label:`r = ${rnt.toFixed(2)}`}]
    });
  }

  return issues;
}

/* ---------- L4 编造痕迹 ---------- */
function layer4(rows) {
  const issues = [];

  /* R401 末位数字偏好 0 和 5 */
  const lastCount = new Array(10).fill(0);
  let lastTotal = 0;
  rows.forEach(o => {
    ['cod', 'nh3n', 'tn', 'tp', 'ss'].forEach(k => {
      const p = PMAP[k];
      if (o[k] === null || o[k] === undefined) return;
      const s = o[k].toFixed(p.prec);
      const d = parseInt(s[s.length - 1], 10);
      if (!isNaN(d)) { lastCount[d]++; lastTotal++; }
    });
  });
  const l05 = lastTotal ? (lastCount[0] + lastCount[5]) / lastTotal : 0;
  /* 按样本量分层判定，而不是简单抬高门槛。
     末位数字中 0/5 的个数服从二项分布 B(n, 0.2)：
       n=120 时期望 24 个、标准差 4.4 个，若实测 34%（41 个）仅超出 3.9σ，
       属于可能出现的自然波动，不宜判定；
       n=120 时若实测 100%（120 个），偏离 21σ，概率约 10⁻¹⁰⁰，不可能是波动。
     故：样本充足（≥300）用 40% 的相对宽松门槛保全灵敏度；
         样本较少（60~299）只在比例极端（>65%）时判中等，兼顾两类错误。 */
  const bigN = lastTotal >= 300 && l05 > 0.40;          // 样本充足：常规判据
  const smallN = lastTotal >= 60 && lastTotal < 300 && l05 > 0.65;  // 样本偏少：仅认极端偏离
  if (bigN || smallN) {
    issues.push({
      id:'R401', layer:4, sev: bigN ? (lastTotal >= 600 ? 3 : 2) : 2,
      title:`末位数字为 0 或 5 的比例达 ${(l05 * 100).toFixed(1)}%`,
      why:`仪器读数的末位数字应当近似均匀分布，0 和 5 合计约 20%。当前比例达 ${(l05 * 100).toFixed(1)}%，是人工填写时"四舍五入到整五"的典型痕迹。判据按样本量分层：末位数字 300 个以上、比例超过 40% 即判定，其中 600 个以上定为严重；样本不足 300 个时，只有比例高过 65% 这种极端偏离才判为中等，因为少量样本下比例的自然波动较大，不宜作为主要依据。`,
      hits: [{label:`末位 0：${(lastCount[0] / lastTotal * 100).toFixed(1)}%`},
             {label:`末位 5：${(lastCount[5] / lastTotal * 100).toFixed(1)}%`},
             {label:`理论值 各 10%`}],
      extra:{lastCount, lastTotal}
    });
  }

  /* R402 首位数字分布偏离 Benford 定律 */
  const firstCount = new Array(10).fill(0);
  let firstTotal = 0;
  rows.forEach(o => {
    ['cod', 'nh3n', 'tn', 'tp', 'ss', 'flow'].forEach(k => {
      const v = o[k];
      if (v === null || v === undefined || v <= 0) return;
      const d = parseInt(String(v).replace(/[^1-9]/, '').charAt(0), 10);
      if (d >= 1 && d <= 9) { firstCount[d]++; firstTotal++; }
    });
  });
  const BENFORD = [0, 0.301, 0.176, 0.125, 0.097, 0.079, 0.067, 0.058, 0.051, 0.046];
  let benfordMad = 0;
  if (firstTotal > 200) {
    for (let d = 1; d <= 9; d++) benfordMad += Math.abs(firstCount[d] / firstTotal - BENFORD[d]);
    benfordMad /= 9;
  }
  if (firstTotal > 200 && benfordMad > 0.08) {
    issues.push({
      id:'R402', layer:4, sev:2,
      title:`首位数字分布偏离自然规律（平均偏差 ${(benfordMad * 100).toFixed(1)}%）`,
      why:'Benford 定律指出，跨数量级的真实数据中首位数字 1 约出现 30%、9 只占 4.6%。把实际比例与理论比例逐位相减取绝对值再平均，偏差超过 8% 视为明显偏离。造成偏离的常见原因包括：数值被大量重复值填充、人工挑选"好记"的数字、或取值范围被人为压缩。本条属辅助判据，需与「连续同值」「末位偏好」共同判断。',
      hits: [{label:`平均偏差 ${(benfordMad * 100).toFixed(1)}%`}, {label:`样本 ${firstTotal} 个`}],
      extra:{firstCount, firstTotal, benfordMad}
    });
  }

  /* R403 连续同值 */
  let runHits = [];
  ['cod', 'nh3n', 'tn', 'tp'].forEach(k => {
    let run = 1;
    for (let i = 1; i < rows.length; i++) {
      if (rows[i][k] !== null && rows[i][k] === rows[i - 1][k]) {
        run++;
        if (run === 4) runHits.push({idx:i, label:`${rows[i - 3].label} ${PMAP[k].abbr}同值`});
      } else run = 1;
    }
  });
  if (runHits.length) {
    const byWhen = {};
    runHits.forEach(h => { const key = h.label.slice(0, 5); byWhen[key] = (byWhen[key] || 0) + 1; });
    const worstDays = Object.entries(byWhen).sort((a, b) => b[1] - a[1]).slice(0, 3);
    issues.push({
      id:'R403', layer:4, sev:3,
      title:`检出 ${runHits.length} 段连续 4 小时以上完全相同的数据`,
      why:`涉及 ${worstDays.map(d => d[0]).join('、')} 等日期。在线监测设备在传感器故障或采不到样时会输出恒定值（俗称"死值"），也可能是整列复制所致。连续同值是最直接的仪器异常或人工复制证据。`,
      hits: runHits.slice(0, 3), hitTotal: runHits.length
    });
  }

  /* R404 达标率异常（全部达标） */
  const codVals = collect(rows, 'cod');
  if (codVals.length > 300) {
    const ex = codVals.filter(v => v > PMAP.cod.limit).length;
    if (ex === 0) issues.push({
      id:'R404', layer:4, sev:1,
      title:`COD 在 ${codVals.length} 条记录中 100% 达标`,
      why:'运行良好的处理设施整月稳定达标是完全正常的表现，本条不单独作为异常判断依据，仅作辅助线索。只有当同时存在逻辑矛盾、编造痕迹等其他线索时，才需进一步核对原始记录与设备日志，确认是否存在"选择性达标"（仅在监督性监测时段达标）。',
      hits: [{label:`超标 0 / ${codVals.length} 条`}]
    });
  }

  return issues;
}

/* ------------------------------------------------------------------ *
 * 6. 评分与分级
 * ------------------------------------------------------------------ */
const LAYER_W = {1:0.10, 2:0.35, 3:0.22, 4:0.33};
const SEV_SCORE = {1:12, 2:26, 3:45};

function scoreIssues(issues) {
  const layerScore = {1:0, 2:0, 3:0, 4:0};
  issues.forEach(it => {
    /* 同一规则命中越多，得分递增但逐渐饱和（对数形式），避免单一规则刷满。
       注意：it.hits 为展示需要只保留前 3 条，计分须用 hitTotal（真实命中处数），
       否则命中 3 处与命中 24 处得分相同，饱和函数失效。 */
    const n = Math.max(1, it.hitTotal || it.hits.length);
    const add = SEV_SCORE[it.sev] * (0.75 + 0.5 * Math.log10(1 + n));
    layerScore[it.layer] = Math.min(100, layerScore[it.layer] + add);
  });
  let S = 0;
  [1, 2, 3, 4].forEach(l => S += LAYER_W[l] * layerScore[l] / 100);
  /* 指数饱和换算：S 为四层加权命中强度（0~1），k 决定逼近满分（100）的快慢。
     k = 2.9 时，S = 1（四层全满）对应 94.5 分，构成百分制的理论上限；
     该形式保证单一维度的严重问题最多只推到 45~60 分，必须多维度同时命中才会进入高分区间。 */
  const total = Math.round(100 * (1 - Math.exp(-2.9 * S)));
  return {layerScore, total};
}

const GRADE = [
  {max:20, name:'正常', color:'#0f7b5f', desc:'未发现明显的编造痕迹或系统性问题，数据可用。个别离群点建议结合工况记录核对。'},
  {max:45, name:'关注', color:'#b45309', desc:'存在若干异常特征，多为设备或操作层面的问题。建议调取该时段的设备日志与运维记录。'},
  {max:85, name:'可疑', color:'#c2410c', desc:'多个维度的异常同时出现，与真实监测数据的统计特征存在系统性差异。建议开展现场核查与比对监测。'},
  {max:101, name:'高度可疑', color:'#b3261e', desc:'逻辑矛盾、统计异常与编造痕迹同时命中，数据与真实监测过程的特征显著不符。建议核查原始记录、设备日志与运维台账。'}
];
const gradeOf = t => GRADE.find(g => t < g.max);

/* ------------------------------------------------------------------ *
 * 7. 图表
 * ------------------------------------------------------------------ */
function renderGauge(total) {
  const g = gradeOf(total);
  const W = 320, H = 196, cx = 160, cy = 152, R = 112, TH = 16;
  const ang = v => Math.PI + (v / 100) * Math.PI;
  const pt = (a, r) => [cx + r * Math.cos(a), cy + r * Math.sin(a)];
  const arc = (a0, a1, r) => {
    const [x1, y1] = pt(a0, r), [x2, y2] = pt(a1, r);
    return `M${x1},${y1} A${r},${r} 0 ${a1 - a0 > Math.PI ? 1 : 0} 1 ${x2},${y2}`;
  };

  let s = `<svg viewBox="0 0 ${W} ${H}" role="img" aria-label="可疑度评分 ${total}">`;
  /* 底色弧 */
  s += `<path d="${arc(ang(0), ang(100), R)}" fill="none" stroke="#e8eff6" stroke-width="${TH}" stroke-linecap="round"/>`;
  /* 进度弧 */
  if (total > 0) {
    s += `<path d="${arc(ang(0), ang(Math.max(0.6, total)), R)}" fill="none" stroke="${g.color}" stroke-width="${TH}" stroke-linecap="round"/>`;
  }
  /* 等级分区短刻度 */
  [20, 45, 70].forEach(v => {
    const a = ang(v);
    const [x1, y1] = pt(a, R - TH / 2 - 3), [x2, y2] = pt(a, R + TH / 2 + 3);
    s += `<line x1="${x1}" y1="${y1}" x2="${x2}" y2="${y2}" stroke="#fff" stroke-width="2"/>`;
  });
  /* 刻度数字 */
  [0, 50, 100].forEach(v => {
    const [tx, ty] = pt(ang(v), R + 17);
    s += `<text x="${tx}" y="${ty + 4}" font-size="9.5" fill="#a3b6c6" text-anchor="middle">${v}</text>`;
  });
  /* 中央分数 */
  s += `<text x="${cx}" y="${cy - 34}" font-size="46" font-weight="700" fill="${g.color}" text-anchor="middle" letter-spacing="-1">${total}</text>`;
  s += `<text x="${cx}" y="${cy - 12}" font-size="10" fill="#a3b6c6" text-anchor="middle" letter-spacing="1">可疑度 / 100</text>`;
  s += `</svg>`;
  $('#gauge').innerHTML = s;

  $('#verdict').innerHTML = `
    <div class="vlab">审 核 评 级</div>
    <div class="vval" style="color:${g.color}">${g.name}</div>
    <div class="vdesc">${g.desc}</div>`;
}

function renderDimBars(layerScore) {
  const defs = [
    {l:1, name:'结构校验'},
    {l:2, name:'逻辑规则'},
    {l:3, name:'统计检验'},
    {l:4, name:'编造痕迹'}
  ];
  $('#dimBars').innerHTML = defs.map(d => {
    const v = Math.round(layerScore[d.l]);
    const color = v >= 60 ? '#b3261e' : v >= 30 ? '#c2410c' : v > 0 ? '#b45309' : '#0f7b5f';
    return `<div class="dim-row">
      <span class="dl"><span class="lv l${d.l}">L${d.l}</span>${d.name}</span>
      <span class="track"><span class="fill" style="width:${v}%;background:${color}"></span></span>
      <span class="num">${v} 分</span>
    </div>`;
  }).join('');
}

function renderMeta(rows, issues, total) {
  const n = rows.length;
  const missCells = rows.reduce((a, o) => a + PARAMS.filter(p => o[p.k] === null || o[p.k] === undefined).length, 0);
  const short = s => {
    const t = String(s || '').trim();
    const m = t.match(/(\d{4}-)?(\d{2}-\d{2})\s+(\d{2}):(\d{2})/);
    return m ? `${m[1] || ''}${m[2]} ${m[3]}:${m[4]}` : t;
  };
  let span = '—';
  if (rows[0] && rows[n - 1]) {
    const a = short(rows[0].label), b = short(rows[n - 1].label);
    const da = a.split(' ')[0], db = b.split(' ')[0];
    span = (da === db && b.includes(' ')) ? `${a} ~ ${b.split(' ')[1]}` : `${a} ~ ${b}`;
  }
  const grouped = [1, 2, 3, 4].map(l => issues.filter(x => x.layer === l).length);
  $('#dataMeta').innerHTML = `
    <div class="meta-item"><div class="k">记录条数</div><div class="v">${n}</div></div>
    <div class="meta-item"><div class="k">监控参数</div><div class="v">${PARAMS.length}</div></div>
    <div class="meta-item"><div class="k">缺测率</div><div class="v">${(missCells / (n * PARAMS.length) * 100).toFixed(2)}%</div></div>
    <div class="meta-item"><div class="k">检出问题</div><div class="v">${issues.length}</div></div>
    <div class="meta-item" style="grid-column:span 2"><div class="k">时间跨度</div><div class="v" style="font-size:13px">${span}</div></div>
    <div class="meta-item" style="grid-column:span 2"><div class="k">层级分布（L1/L2/L3/L4）</div><div class="v" style="font-size:13px">${grouped.join(' / ')}</div></div>`;
}

/* ---------- 时间序列图 ---------- */
function anomalyMask(rows, issues) {
  const mask = new Array(rows.length).fill(0);
  issues.forEach(it => it.hits.forEach(h => {
    if (typeof h.idx === 'number' && h.idx >= 0 && h.idx < mask.length) mask[h.idx]++;
  }));
  return mask;
}
function mergeRanges(mask) {
  const out = [];
  let s = -1, last = -1;
  mask.forEach((v, i) => {
    if (v > 0) {
      if (s < 0) s = i;
      last = i;
    } else if (s >= 0 && i - last > 3) {
      out.push([s, last]); s = -1;
    }
  });
  if (s >= 0) out.push([s, last]);
  return out;
}

let CUR = {rows:[], issues:[], tsKey:'cod'};

function renderTS() {
  const rows = CUR.rows, issues = CUR.issues;
  const p = PMAP[CUR.tsKey];
  const vals = rows.map(o => o[p.k]).filter(v => v !== null && v !== undefined);
  if (!vals.length) { $('#tsChart').innerHTML = '<p class="chart-note">该参数没有可用数据</p>'; return; }

  const W = 900, H = 280, padL = 58, padR = 20, padT = 22, padB = 34;
  const lo = Math.min(...vals), hi = Math.max(...vals);
  const span = (hi - lo) || 1;
  const y0 = Math.max(0, lo - span * 0.12), y1 = hi + span * 0.12;
  const X = i => padL + (i / Math.max(1, rows.length - 1)) * (W - padL - padR);
  const Y = v => padT + (1 - (v - y0) / (y1 - y0)) * (H - padT - padB);

  let s = `<svg viewBox="0 0 ${W} ${H}" role="img" aria-label="时间序列图">`;
  /* 纵向网格（每 5 天） */
  for (let d = 0; d < 30; d += 5) {
    const x = X(d * 24);
    s += `<line x1="${x}" y1="${padT}" x2="${x}" y2="${H - padB}" stroke="#eaf0f5"/>`;
    s += `<text x="${x}" y="${H - 14}" font-size="10" fill="#9aaebf" text-anchor="middle">03-${String(d + 1).padStart(2, '0')}</text>`;
  }
  /* 横向网格 */
  for (let g = 0; g <= 3; g++) {
    const v = y0 + (y1 - y0) * g / 3, y = Y(v);
    s += `<line x1="${padL}" y1="${y}" x2="${W - padR}" y2="${y}" stroke="#eef3f7"/>`;
    s += `<text x="${padL - 8}" y="${y + 4}" font-size="10" fill="#9aaebf" text-anchor="end">${(y1 - y0) > 20 ? v.toFixed(0) : v.toFixed(2)}</text>`;
  }
  /* 排放限值线 */
  if (p.limit !== null && !Array.isArray(p.limit) && p.limit > y0 && p.limit < y1) {
    s += `<line x1="${padL}" y1="${Y(p.limit)}" x2="${W - padR}" y2="${Y(p.limit)}" stroke="#b3261e" stroke-width="1.1" stroke-dasharray="5 4" opacity=".7"/>`;
    s += `<text x="${padL + 6}" y="${Y(p.limit) - 6}" font-size="10" fill="#b3261e">排放限值 ${p.limit}</text>`;
  }
  /* 异常区间底色 */
  const ranges = mergeRanges(anomalyMask(rows, issues));
  ranges.forEach(([a, b]) => {
    s += `<rect x="${X(a) - 3}" y="${padT}" width="${Math.max(6, X(b) - X(a) + 6)}" height="${H - padT - padB}" fill="rgba(179,38,30,.13)"/>`;
  });
  /* 折线 */
  const pts = rows.map((o, i) => o[p.k] === null || o[p.k] === undefined ? null : `${X(i)},${Y(o[p.k])}`).filter(Boolean).join(' ');
  s += `<polyline points="${pts}" fill="none" stroke="${p.color}" stroke-width="0.9" stroke-linejoin="round" opacity="0.9"/>`;
  s += `</svg>`;
  $('#tsChart').innerHTML = s;

  $('#tsNote').innerHTML = `红色底色标出的是被至少一条规则命中的时段，共 ${ranges.length} 段。`
    + `该参数共 ${vals.length} 条有效记录，均值 ${mean(vals).toFixed(2)} ${p.unit}，标准差 ${stdev(vals).toFixed(2)}，变异系数 ${(stdev(vals) / mean(vals) * 100).toFixed(1)}%。`;
}

/* ---------- 末位数字分布 ---------- */
function renderLastDigit(issues) {
  const counts = new Array(10).fill(0);
  let total = 0;
  CUR.rows.forEach(o => {
    ['cod', 'nh3n', 'tn', 'tp', 'ss'].forEach(k => {
      const p = PMAP[k];
      if (o[k] === null || o[k] === undefined) return;
      const str = o[k].toFixed(p.prec);
      const d = parseInt(str[str.length - 1], 10);
      if (!isNaN(d)) { counts[d]++; total++; }
    });
  });
  const W = 520, H = 240, padL = 44, padR = 14, padT = 24, padB = 34;
  const maxR = Math.max(0.2, ...counts.map(c => c / total));
  const bw = (W - padL - padR) / 10;
  let s = `<svg viewBox="0 0 ${W} ${H}" role="img" aria-label="末位数字分布">`;
  for (let g = 0; g <= 4; g++) {
    const v = maxR * g / 4, y = padT + (1 - v / maxR) * (H - padT - padB);
    s += `<line x1="${padL}" y1="${y}" x2="${W - padR}" y2="${y}" stroke="#eef3f7"/>`;
    s += `<text x="${padL - 8}" y="${y + 4}" font-size="9.5" fill="#9aaebf" text-anchor="end">${(v * 100).toFixed(0)}%</text>`;
  }
  counts.forEach((c, d) => {
    const r = c / total;
    const h = (r / maxR) * (H - padT - padB);
    const x = padL + d * bw + bw * 0.18;
    const w = bw * 0.64;
    const hot = (d === 0 || d === 5);
    s += `<rect x="${x}" y="${H - padB - h}" width="${w}" height="${h}" rx="3" fill="${hot ? '#b3261e' : '#3f6f9e'}" opacity="${hot ? .92 : .72}"/>`;
    s += `<text x="${x + w / 2}" y="${H - padB + 15}" font-size="10.5" fill="#5d7f9e" text-anchor="middle">${d}</text>`;
  });
  /* 10% 基准线 */
  const yl = padT + (1 - 0.1 / maxR) * (H - padT - padB);
  s += `<line x1="${padL}" y1="${yl}" x2="${W - padR}" y2="${yl}" stroke="#0f7b5f" stroke-width="1.2" stroke-dasharray="5 4"/>`;
  s += `<text x="${W - padR - 4}" y="${yl - 6}" font-size="9.5" fill="#0f7b5f" text-anchor="end">均匀分布理论值 10%</text>`;
  s += `</svg>`;
  $('#lastDigitChart').innerHTML = s;
}

/* ---------- Benford 首位分布 ---------- */
function renderBenford() {
  const BENFORD = [0, 0.301, 0.176, 0.125, 0.097, 0.079, 0.067, 0.058, 0.051, 0.046];
  const counts = new Array(10).fill(0);
  let total = 0;
  CUR.rows.forEach(o => {
    ['cod', 'nh3n', 'tn', 'tp', 'ss', 'flow'].forEach(k => {
      const v = o[k];
      if (v === null || v === undefined || v <= 0) return;
      const d = parseInt(String(v).replace(/[^1-9]/, '').charAt(0), 10);
      if (d >= 1 && d <= 9) { counts[d]++; total++; }
    });
  });
  const W = 520, H = 240, padL = 44, padR = 14, padT = 24, padB = 34;
  const maxR = Math.max(0.32, ...counts.map(c => c / total));
  const bw = (W - padL - padR) / 9;
  let s = `<svg viewBox="0 0 ${W} ${H}" role="img" aria-label="首位数字分布">`;
  for (let g = 0; g <= 4; g++) {
    const v = maxR * g / 4, y = padT + (1 - v / maxR) * (H - padT - padB);
    s += `<line x1="${padL}" y1="${y}" x2="${W - padR}" y2="${y}" stroke="#eef3f7"/>`;
    s += `<text x="${padL - 8}" y="${y + 4}" font-size="9.5" fill="#9aaebf" text-anchor="end">${(v * 100).toFixed(0)}%</text>`;
  }
  for (let d = 1; d <= 9; d++) {
    const r = counts[d] / total;
    const h = (r / maxR) * (H - padT - padB);
    const x = padL + (d - 1) * bw + bw * 0.18;
    const w = bw * 0.64;
    s += `<rect x="${x}" y="${H - padB - h}" width="${w}" height="${h}" rx="3" fill="#3f6f9e" opacity=".72"/>`;
    s += `<text x="${x + w / 2}" y="${H - padB + 15}" font-size="10.5" fill="#5d7f9e" text-anchor="middle">${d}</text>`;
    /* 理论点 */
    const ty = padT + (1 - BENFORD[d] / maxR) * (H - padT - padB);
    s += `<circle cx="${x + w / 2}" cy="${ty}" r="3" fill="#b45309"/>`;
  }
  /* 理论连线 */
  const theory = [];
  for (let d = 1; d <= 9; d++) {
    const x = padL + (d - 1) * bw + bw * 0.5;
    const ty = padT + (1 - BENFORD[d] / maxR) * (H - padT - padB);
    theory.push(`${x},${ty}`);
  }
  s += `<polyline points="${theory.join(' ')}" fill="none" stroke="#b45309" stroke-width="1.4" stroke-dasharray="4 3"/>`;
  s += `<text x="${W - padR - 4}" y="${padT - 8}" font-size="9.5" fill="#b45309" text-anchor="end">橙色虚线为 Benford 理论分布</text>`;
  s += `</svg>`;
  $('#benfordChart').innerHTML = s;
}

/* ---------- 相关性热力矩阵 ---------- */
function renderCorr() {
  const keys = PARAMS.map(p => p.k);
  const cols = keys.map(k => CUR.rows.map(o => o[k]));
  const n = keys.length, cell = 52, padL = 82, padT = 56;
  const W = padL + n * cell + 14, H = padT + n * cell + 10;
  let s = `<svg viewBox="0 0 ${W} ${H}" role="img" aria-label="相关性矩阵">`;
  keys.forEach((k, i) => {
    s += `<text x="${padL + i * cell + cell / 2}" y="${padT - 8}" font-size="10.5" fill="#5d7f9e" text-anchor="middle">${PMAP[k].abbr}</text>`;
    s += `<text x="${padL - 10}" y="${padT + i * cell + cell / 2 + 4}" font-size="10.5" fill="#5d7f9e" text-anchor="end">${PMAP[k].abbr}</text>`;
  });
  keys.forEach((ki, i) => {
    keys.forEach((kj, j) => {
      let r = 0;
      if (i === j) r = 1;
      else {
        const a = [], b = [];
        CUR.rows.forEach(o => {
          if (o[ki] !== null && o[kj] !== null) { a.push(o[ki]); b.push(o[kj]); }
        });
        r = a.length > 10 ? pearson(a, b) : 0;
      }
      /* 蓝(负)–白(0)–红(正) */
      const t = Math.abs(r);
      const col = r >= 0
        ? `rgba(27,77,122,${0.08 + t * 0.80})`
        : `rgba(180,83,9,${0.08 + t * 0.80})`;
      const x = padL + j * cell, y = padT + i * cell;
      s += `<rect x="${x + 1.5}" y="${y + 1.5}" width="${cell - 3}" height="${cell - 3}" rx="4" fill="${col}"/>`;
      s += `<text x="${x + cell / 2}" y="${y + cell / 2 + 4}" font-size="11" font-weight="600"
             fill="${t > 0.5 ? '#fff' : '#33506b'}" text-anchor="middle">${r.toFixed(2).replace('0.', '.')}</text>`;
    });
  });
  s += `</svg>`;
  $('#corrChart').innerHTML = s;
}

/* ------------------------------------------------------------------ *
 * 8. 问题清单
 * ------------------------------------------------------------------ */
let FILTER = 'all';

function renderIssues(issues) {
  const list = issues.slice().sort((a, b) => b.sev - a.sev || a.layer - b.layer);
  const shown = list.filter(it => FILTER === 'all' ? true
    : FILTER === 'sev' ? it.sev === 3
    : it.layer === +FILTER);

  if (!shown.length) {
    $('#issueBody').innerHTML = `<tr class="empty-row"><td colspan="5">当前筛选条件下没有问题条目</td></tr>`;
  } else {
    $('#issueBody').innerHTML = shown.map(it => {
      const tags = it.hits.slice(0, 3).map(h => `<span class="hit-tag">${h.label}</span>`).join('');
      const more = it.hits.length > 3 ? `<span class="hit-tag">等 ${it.hits.length} 处</span>` : '';
      const lg = LEGAL[it.id];
      let law = '';
      if (lg) {
        law = lg.ref === '—'
          ? `<span class="law law-${lg.kind}">依据：${lg.kind === '线索' ? '辅助线索，不单独定性' : '数据质量问题，不直接定性'}</span>`
          : `<span class="law law-${lg.kind}">依据：环发〔2015〕175 号 ${lg.ref}${lg.kind === '篡改' ? ' 篡改' : ' 伪造'} · ${lg.txt}</span>`;
      }
      return `<tr class="sev-${it.sev}">
        <td><span class="lv l${it.layer}">L${it.layer}</span></td>
        <td><span class="rid">${it.id}</span></td>
        <td class="desc"><b>${it.title}</b><span>${it.why}</span>${law}</td>
        <td>${tags}${more}</td>
        <td><span class="sev-badge s${it.sev}">${it.sev === 3 ? '严重' : it.sev === 2 ? '中等' : '提示'}</span></td>
      </tr>`;
    }).join('');
  }

  const c = {3:0, 2:0, 1:0};
  issues.forEach(it => c[it.sev]++);
  const small = CUR.rows.length < 60;
  const warn = small
    ? `<b style="color:#b45309">样本量偏少（${CUR.rows.length} 条）：</b>离群检验、变异系数、首位数字分布等统计判据需要足够样本才有意义，本次已自动跳过或降权，结论仅供参考。<br>`
    : '';
  $('#issueSummary').innerHTML = warn + (issues.length
    ? `共检出 <b>${issues.length}</b> 条问题，其中严重 <b>${c[3]}</b> 条、中等 <b>${c[2]}</b> 条、提示 <b>${c[1]}</b> 条。`
      + `严重级问题多为物理化学上不可能出现的矛盾（如总氮小于氨氮），是数据真实性的关键突破口；提示级问题单独看意义有限，需要与其他线索合并判断。`
    : `<b>未检出任何问题。</b>数据通过了全部 16 条规则校验。`);
}

/* ------------------------------------------------------------------ *
 * 8.5 法规依据对照表
 * ------------------------------------------------------------------ */
function renderLawTable() {
  const box = $('#lawBody');
  if (!box) return;
  const KINDC = {篡改:'#b91c1c', 伪造:'#b45309', 质量:'#64748b', 线索:'#64748b'};
  box.innerHTML = Object.keys(LEGAL).map(id => {
    const g = LEGAL[id];
    const isRef = g.ref !== '—';
    const col = KINDC[g.kind] || '#64748b';
    return `<tr>
      <td><span class="rid">${id}</span></td>
      <td class="lname">${RULE_NAME[id] || ''}</td>
      <td class="lref">${isRef ? `<b>${g.ref}</b>` : '<span class="lnone">不适用</span>'}</td>
      <td>${isRef
        ? `<span class="lk" style="background:${col}">${g.kind}</span> ${g.txt}`
        : `<span class="lk" style="background:${col}">${g.kind}</span> ${g.txt}`}</td>
    </tr>`;
  }).join('');
}

/* ------------------------------------------------------------------ *
 * 9. 审核意见书
 * ------------------------------------------------------------------ */
function buildReport(rows, issues, score, dsName, expected) {
  const g = gradeOf(score.total);
  const n = rows.length;
  const span = (rows[0] && rows[n - 1]) ? `${rows[0].label} ~ ${rows[n - 1].label}` : '—';
  const missCells = rows.reduce((a, o) => a + PARAMS.filter(p => o[p.k] === null || o[p.k] === undefined).length, 0);
  const L = [];
  const line = '─'.repeat(64);

  L.push('环境监测数据质量审核意见书');
  L.push('='.repeat(64));
  L.push('');
  L.push('一、被审核数据概况');
  L.push(`  数据来源：${dsName}`);
  L.push(`  记录条数：${n} 条（小时均值）`);
  L.push(`  时间跨度：${span}`);
  L.push(`  监控参数：${PARAMS.map(p => p.abbr).join('、')}（共 ${PARAMS.length} 项）`);
  L.push(`  缺测率　：${(missCells / (n * PARAMS.length) * 100).toFixed(2)}%`);
  L.push('');
  L.push('二、审核结论');
  L.push(`  可疑度评分：${score.total} / 100`);
  L.push(`  审核评级　：${g.name}`);
  L.push(`  评级说明　：${g.desc}`);
  L.push('');
  L.push('  各层检测得分：');
  L.push(`    L1 结构校验　${String(Math.round(score.layerScore[1])).padStart(3)} 分`);
  L.push(`    L2 逻辑规则　${String(Math.round(score.layerScore[2])).padStart(3)} 分`);
  L.push(`    L3 统计检验　${String(Math.round(score.layerScore[3])).padStart(3)} 分`);
  L.push(`    L4 编造痕迹　${String(Math.round(score.layerScore[4])).padStart(3)} 分`);
  L.push('');
  L.push('三、问题清单');
  L.push(`  ${padW('编号', 8)}${padW('严重度', 9)}${padW('层', 5)}${padW('问题描述', 44)}命中情况`);
  L.push('  ' + line);
  issues.slice().sort((a, b) => b.sev - a.sev || a.layer - b.layer).forEach(it => {
    const sevTxt = it.sev === 3 ? '严重' : it.sev === 2 ? '中等' : '提示';
    const hitTxt = it.hits.slice(0, 2).map(h => h.label).join('；') + (it.hits.length > 2 ? ` 等 ${it.hits.length} 处` : '');
    L.push(`  ${padW(it.id, 8)}${padW(sevTxt, 9)}${padW('L' + it.layer, 5)}${padW(it.title.slice(0, 40), 44)}${hitTxt}`);
  });
  if (!issues.length) L.push('  未检出任何问题。');
  L.push('');
  L.push('  法规依据对照：');
  L.push('  ' + LEGAL_DOC);
  L.push('  第四条为篡改监测数据的 14 种情形，第五条为伪造监测数据的 8 种情形。');
  issues.slice().sort((a, b) => a.id.localeCompare(b.id)).forEach(it => {
    const lg = LEGAL[it.id];
    if (!lg || lg.ref === '—') return;
    L.push(`    ${padW(it.id, 7)}${padW(lg.ref, 13)}${lg.kind} · ${lg.txt}`);
  });
  const noLaw = issues.filter(it => LEGAL[it.id] && LEGAL[it.id].ref === '—');
  if (noLaw.length) {
    const byKind = {};
    noLaw.forEach(it => { const k = LEGAL[it.id].kind; (byKind[k] = byKind[k] || []).push(it.id); });
    const parts = Object.keys(byKind).map(k =>
      `${byKind[k].join('、')} 属${k === '线索' ? '辅助线索，不单独' : '数据质量问题，不直接'}定性`);
    L.push(`    ${parts.join('；')}为弄虚作假。`);
  }
  L.push('');
  L.push('四、建议核查动作');
  const acts = [];
  if (score.layerScore[2] > 0) acts.push('调取存在逻辑矛盾时段的原始记录与手工填报单据，核对总氮、氨氮的录入来源。');
  if (score.layerScore[4] > 0) acts.push('核查在线监测设备的运行日志与运维台账，确认是否存在传感器故障、标气校准或数据补录。');
  if (score.layerScore[3] > 0) acts.push('调取异常时段的工况记录（生产班次、检修、停产），与监测数据逐时比对。');
  acts.push('对可疑时段开展比对监测或飞行检查，以现场采样结果核验数据真实性。');
  acts.push('核对数据采集仪的参数设置与数据导出流程，确认是否存在人工修改环节。');
  acts.forEach((a, i) => L.push(`  ${i + 1}. ${a}`));
  L.push('');
  L.push('五、审核方法与局限');
  L.push('  本意见书由「慧眼」系统依据 L1 结构校验、L2 逻辑规则、L3 统计检验、L4 编造痕迹');
  L.push('  四层共 16 条规则自动生成，最终可疑度由四层得分加权后经指数函数换算得出。');
  L.push('');
  L.push('  必须说明的五点局限：');
  L.push('  1. 可疑度不等于造假认定。仪器故障、采样异常同样会产生异常数据，最终认定须以现场核查');
  L.push('     与比对监测结果为准。');
  L.push('  2. Benford 定律要求样本量足够且数据跨越多个数量级，对范围很窄的短序列该判据可能误报，');
  L.push('     故仅在首位数字样本超过 200 个时启用，未达此量时该项不参与评分。');
  L.push('  3. 逻辑规则依赖参数完整性，缺少总氮或流量时相关判据无法执行，检测能力随之下降。');
  L.push('  4. 统计判据对样本量敏感，遇到生产工况切换可能产生误报，需结合工况记录复核。');
  L.push('  5. 法规条款对照仅用于对异常类型作归类参考，不构成弄虚作假的定性意见；');
  L.push('     是否构成弄虚作假，应由有管辖权的主管部门依法调查认定。');
  L.push('');
  L.push('='.repeat(64));
  L.push(`生成时间：${new Date().toLocaleString('zh-CN')}`);
  L.push(`生成工具：慧眼 HUIYAN 环境监测数据弄虚作假智能判定系统`);
  return L.join('\n');
}

/* ------------------------------------------------------------------ *
 * 10. 主流程与交互
 * ------------------------------------------------------------------ */
function runAudit(rows, dsName, expected) {
  const issues = [].concat(layer1(rows), layer2(rows), layer3(rows), layer4(rows));
  const score = scoreIssues(issues);
  CUR = {rows, issues, tsKey:CUR.tsKey || 'cod', dsName, expected};

  renderGauge(score.total);
  renderDimBars(score.layerScore);
  renderMeta(rows, issues, score.total);
  renderIssues(issues);
  renderTS();
  renderLastDigit(issues);
  renderBenford();
  renderCorr();
  renderLawTable();

  window.__audit = {rows, issues, score, dsName};
  return {issues, score};
}

function renderParamStrip() {
  $('#paramStrip').innerHTML = PARAMS.map(p =>
    `<span class="pchip"><span class="dot" style="background:${p.color}"></span>${p.abbr}
      <b>${limitText(p)}</b><span style="color:#9aaebf">${p.unit}</span></span>`).join('');
}

function initFilterBar() {
  const defs = [
    {k:'all', t:'全部'},
    {k:'sev', t:'仅严重'},
    {k:'1', t:'L1 结构'},
    {k:'2', t:'L2 逻辑'},
    {k:'3', t:'L3 统计'},
    {k:'4', t:'L4 编造痕迹'}
  ];
  $('#filterBar').innerHTML = defs.map(d =>
    `<button class="fbtn ${d.k === 'all' ? 'on' : ''}" data-f="${d.k}">${d.t}</button>`).join('');
  $$('#filterBar .fbtn').forEach(b => b.addEventListener('click', () => {
    FILTER = b.dataset.f;
    $$('#filterBar .fbtn').forEach(x => x.classList.toggle('on', x === b));
    renderIssues(CUR.issues);
  }));
}

function init() {
  /* 构建标识：用于确认页面实际加载的是哪一版脚本（调试与部署校验用） */
  const BUILD = 'v1.4 · 2026-12-01';
  const meta = document.querySelector('.hero-meta');
  if (meta) meta.insertAdjacentHTML('beforeend',
    `<div class="chip" id="buildChip" title="当前页面加载的 app.js 构建号">构建 ${BUILD}</div>`);
  console.info('%c慧眼 HUIYAN ' + BUILD, 'color:#1b4d7a;font-weight:600');

  renderParamStrip();
  initFilterBar();

  /* 趋势图参数下拉 */
  $('#tsParam').innerHTML = PARAMS.map(p => `<option value="${p.k}">${p.name} ${p.abbr}（${p.unit}）</option>`).join('');
  $('#tsParam').addEventListener('change', e => {
    CUR.tsKey = e.target.value;
    renderTS();
  });

  /* 数据集选择 */
  $$('.ds-card').forEach(card => {
    card.addEventListener('click', () => {
      $$('.ds-card').forEach(c => c.classList.toggle('active', c === card));
      const key = card.dataset.ds;
      const ds = DATASETS[key];
      runAudit(ds.make(), ds.name, card.querySelector('.ds-expect').textContent);
      toast('已载入：' + ds.name);
    });
  });

  /* CSV 解析 */
  $('#btn-parse-csv').addEventListener('click', () => {
    const txt = $('#csvInput').value.trim();
    if (!txt) { toast('请先粘贴数据'); return; }
    try {
      const rows = parseCSV(txt);
      $$('.ds-card').forEach(c => c.classList.remove('active'));
      runAudit(rows, '用户导入数据', '—');
      toast(`已解析 ${rows.length} 条记录`);
    } catch (err) {
      toast('解析失败：' + err.message);
    }
  });

  /* 报告 */
  $('#btn-gen').addEventListener('click', () => {
    const d = window.__audit;
    $('#reportText').value = buildReport(d.rows, d.issues, d.score, d.dsName, d.expected);
    toast('审核意见书已生成');
  });
  $('#btn-copy').addEventListener('click', () => {
    if (!$('#reportText').value) $('#btn-gen').click();
    copyText($('#reportText').value, '意见书全文已复制');
  });
  $('#btn-print').addEventListener('click', () => window.print());

  /* 导航高亮 */
  const secs = $$('section.card'), tabs = $$('.tab');
  function syncTab() {
    let cur = secs[0].id;
    secs.forEach(s => { if (s.getBoundingClientRect().top <= 130) cur = s.id; });
    tabs.forEach(t => t.classList.toggle('active', t.getAttribute('href') === '#' + cur));
  }
  window.addEventListener('scroll', syncTab, {passive:true});
  syncTab();

  /* 默认载入正常运行数据，让首屏即有内容 */
  const first = $('.ds-card[data-ds="normal"]');
  if (first) first.click();
}

function toast(msg) {
  const el = document.createElement('div');
  el.textContent = msg;
  el.style.cssText = `position:fixed;left:50%;bottom:32px;transform:translateX(-50%);
    background:#0d1f33;color:#fff;font-size:12.5px;padding:9px 18px;border-radius:999px;
    z-index:999;box-shadow:0 8px 24px -8px rgba(0,0,0,.5);opacity:0;transition:.25s;`;
  document.body.appendChild(el);
  requestAnimationFrame(() => el.style.opacity = '1');
  setTimeout(() => { el.style.opacity = '0'; setTimeout(() => el.remove(), 300); }, 2000);
}
function copyText(text, ok) {
  if (navigator.clipboard && window.isSecureContext) {
    navigator.clipboard.writeText(text).then(() => toast(ok)).catch(() => fbCopy(text, ok));
  } else fbCopy(text, ok);
}
function fbCopy(text, ok) {
  const ta = document.createElement('textarea');
  ta.value = text; ta.style.position = 'fixed'; ta.style.opacity = '0';
  document.body.appendChild(ta); ta.select();
  try { document.execCommand('copy'); toast(ok); } catch (e) { toast('复制失败，请手动选择'); }
  ta.remove();
}

document.addEventListener('DOMContentLoaded', init);

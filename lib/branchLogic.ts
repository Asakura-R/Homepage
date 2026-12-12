/* --------------------------------------------------------------------------
   フラグ・変数（インタラクティブフィクション用）

   変数には「数」「文字列」「リスト」のどれかが入る。
   一度も設定していない変数は 0（OFF）として扱う。

   ■ 数（フラグ）
     [set 鍵]          鍵 を ON（1）にする
     [unset 鍵]        鍵 を OFF（0）にする。文字列やリストを空に戻すときにも使う
     [好感度 +1]       好感度 を 1 増やす（[好感度 += 1] でもよい）
     [所持金 -500]     所持金 を 500 減らす（[所持金 -= 500] でもよい）
     [所持金 = 1000]   所持金 を 1000 にする
     [残り時間 -0.5]   小数も使える（0.5 時間 = 30 分 など）

   ■ 文字列
     [呼び名 = "アサクラ"]   文字列を入れる。"" か「」で囲む
     [呼び名 = 名前]         別の変数の中身を写す
     [input 名前 "あなたの名前は？" "アサクラ"]
                             読者に入力してもらう（場面の中に1行で書く）。
                             2つ目の "" は空欄のまま進んだときに入る値（省略できる）

   ■ リスト（同じものを足すと数量が増える）
     [持ち物 += "回復薬"]       1つ足す
     [持ち物 += "回復薬" * 3]   3つ足す（* の代わりに × や x でもよい）
     [持ち物 -= "回復薬"]       1つ減らす。0 になったらリストから消える
     [unset 持ち物]             空にする

   ■ ウィンドウ（本文の上に重ねて開く。書き方は lib/branch.ts）
     [menu @持ち物 "持ち物"]    いつでも押せる「持ち物」ボタンを出す
     [show 持ち物]              リストの中身を「回復薬 ×3」のように一覧で出す
     [show 持ち物 "捨てる"]      品ごとに「捨てる」ボタン（1つ減らす）も付ける

   ■ 条件（選択肢、または場面の中の行頭に書く）
     [if 鍵]                     鍵 が ON のとき（文字列は空でないとき、リストは空でないとき）
     [if !鍵]                    鍵 が OFF のとき
     [if 好感度 >= 3]            比較は >= <= > < == != が使える
     [if 呼び名 == "アサクラ"]    文字列が一致するとき
     [if 好感度 >= 基準]         右側に別の変数も書ける
     [if 持ち物 has "鍵"]        リストに含まれているとき
     [if 持ち物 has "回復薬" * 3] 3つ以上あるとき
     [if 持ち物.数 >= 5]         リストの合計の数（.種類 で種類の数、.回復薬 でその数量）
     [if 鍵 and 好感度 >= 3]     and（かつ）/ or（または）でつなげる。and が先にまとまる
     [if 事件 and (!A or !B)]    かっこで、まとまりを変えられる（全角の（）でもよい）
                                 [if 鍵 and if 好感度 >= 3] のように if を重ねてもよい
     [lock 鍵 "鍵が必要"]        選択肢用。条件に合わないときは隠さず、押せない状態で見せる
                                 "" の中は押せない理由として添える（省略できる）

   全角の ＋ － ＝ ＞ ＜ ！ ． や全角数字でも書ける（"" や「」の中の文字はそのまま）。
   文字列の中には [ ] を使えない（命令の区切りと見分けがつかなくなるため）。
   -------------------------------------------------------------------------- */

export type ListValue = { list: [string, number][] };
export type Value = number | string | ListValue;
export type Vars = Record<string, Value>;

/** 変数の種類（書き間違いの確認と、表示のしかたに使う） */
export type ValueType = "number" | "string" | "list";

export type Comparator = ">=" | "<=" | ">" | "<" | "==" | "!=";

export type Operand =
  | { kind: "num"; value: number }
  | { kind: "str"; value: string }
  | { kind: "var"; name: string };

export type Cond =
  | { op: "or"; items: Cond[] }
  | { op: "and"; items: Cond[] }
  | { op: "not"; item: Cond }
  | { op: "truthy"; name: string }
  | { op: "cmp"; name: string; cmp: Comparator; rhs: Operand }
  | { op: "has"; name: string; item: string; count: number };

export type Effect =
  | { kind: "assign"; name: string; value: number | string }
  | { kind: "copy"; name: string; from: string }
  | { kind: "add"; name: string; value: number }
  | { kind: "push"; name: string; item: string; count: number }
  | { kind: "pull"; name: string; item: string; count: number };

export type Command =
  | { type: "if"; cond: Cond }
  | { type: "lock"; cond: Cond; message?: string }
  | { type: "effect"; effect: Effect }
  | { type: "input"; name: string; label?: string; fallback?: string }
  | { type: "menu"; target: string; label: string }
  | { type: "show"; name: string; discard?: string };

/** 読者が入力できる文字数 */
export const INPUT_MAX = 20;

/* --------------------------------------------------------------------------
   下ごしらえ
   -------------------------------------------------------------------------- */

/** 文字列の目印。命令を読み取る間、"…" や「…」の中身をこの形に置き換えておく */
const LIT_OPEN = "\uE000";
const LIT_CLOSE = "\uE001";
const LIT = `${LIT_OPEN}(\\d+)${LIT_CLOSE}`;

/**
 * "…" と「…」の中身を目印に置き換える。
 * 中身を全角→半角の変換や and / or の区切りから守るため。
 */
function protect(raw: string) {
  const lits: string[] = [];
  let out = "";
  for (let i = 0; i < raw.length; i++) {
    const c = raw[i];
    const close = c === '"' || c === "“" || c === "”" || c === "＂" ? /["“”＂]/ : c === "「" ? /」/ : null;
    if (close) {
      let j = i + 1;
      while (j < raw.length && !close.test(raw[j])) j++;
      if (j < raw.length) {
        lits.push(raw.slice(i + 1, j));
        out += `${LIT_OPEN}${lits.length - 1}${LIT_CLOSE}`;
        i = j;
        continue;
      }
    }
    out += c;
  }
  return { s: out, lits };
}

/** 全角の記号と数字を半角にそろえる */
export function normalize(s: string) {
  return s
    .replace(/[０-９]/g, (d) => String.fromCharCode(d.charCodeAt(0) - 0xfee0))
    .replace(/(\d)[．。](?=\d)/g, "$1.")
    .replace(/＋/g, "+")
    .replace(/[－−](?=\s*\d)/g, "-")
    .replace(/＝/g, "=")
    .replace(/＞/g, ">")
    .replace(/＜/g, "<")
    .replace(/！/g, "!")
    .replace(/＊/g, "*")
    .replace(/＠/g, "@")
    .replace(/（/g, "(")
    .replace(/）/g, ")")
    .replace(/　/g, " ")
    .trim();
}

/** 数（整数と小数。0.5 / .5 / -1.5 など） */
const NUM = "(?:\\d+(?:\\.\\d+)?|\\.\\d+)";

/** 変数の名前に使えない文字（空白・括弧・演算子・文字列の目印） */
const NAME = `[^\\s\\[\\]()!<>=+\\-*×"${LIT_OPEN}${LIT_CLOSE}]+`;
const NAME_ONLY = new RegExp(`^${NAME}$`);

/** 数量の指定（* 3 / × 3 / x 3） */
const TIMES = `(?:\\s*(?:\\*|×|x|X)\\s*(\\d+))?`;

/* --------------------------------------------------------------------------
   条件の読み取り
   -------------------------------------------------------------------------- */

export function parseCondition(raw: string): Cond | { error: string } {
  const { s, lits } = protect(raw);
  return parseProtected(normalize(s), lits);
}

function parseProtected(src: string, lits: string[]): Cond | { error: string } {
  if (!src) return { error: "条件が空です" };
  if (!balanced(src)) return { error: `条件「${restore(src, lits)}」のかっこの数が合っていません` };

  const orParts = splitBy(src, /\s+(?:or|または)\s+|\s*\|\|\s*/i);
  const ors: Cond[] = [];
  for (const orPart of orParts) {
    const andParts = splitBy(orPart, /\s+(?:and|かつ)\s+|\s*&&\s*/i);
    const ands: Cond[] = [];
    for (const part of andParts) {
      // 「A and if B」のように if を重ねて書いても読めるように
      const c = parseAtom(part.trim().replace(/^if\s+/i, ""), lits);
      if ("error" in c) return c;
      ands.push(c);
    }
    ors.push(ands.length === 1 ? ands[0] : { op: "and", items: ands });
  }
  return ors.length === 1 ? ors[0] : { op: "or", items: ors };
}

/** 目印を元の文字列に戻す（エラーの表示用） */
function restore(s: string, lits: string[]) {
  return s.replace(new RegExp(LIT, "g"), (_, i) => `"${lits[Number(i)]}"`);
}

/** かっこの外側にある and / or だけで分ける（「A and (B or C)」の B or C は分けない） */
function splitBy(s: string, re: RegExp) {
  const sticky = new RegExp(re.source, re.flags.replace("g", "") + "y");
  const parts: string[] = [];
  let depth = 0;
  let last = 0;
  for (let i = 0; i < s.length; i++) {
    const c = s[i];
    if (c === "(") depth++;
    else if (c === ")") depth--;
    else if (depth === 0) {
      sticky.lastIndex = i;
      const m = sticky.exec(s);
      if (m && m[0].length) {
        parts.push(s.slice(last, i));
        i += m[0].length - 1;
        last = i + 1;
      }
    }
  }
  parts.push(s.slice(last));
  return parts.filter((p) => p.trim() !== "");
}

function balanced(s: string) {
  let depth = 0;
  for (const c of s) {
    if (c === "(") depth++;
    else if (c === ")" && --depth < 0) return false;
  }
  return depth === 0;
}

/** s が全体で1組のかっこに包まれているか（「(A) and (B)」は包まれていない） */
function wrapped(s: string) {
  if (!s.startsWith("(") || !s.endsWith(")")) return false;
  let depth = 0;
  for (let i = 0; i < s.length; i++) {
    if (s[i] === "(") depth++;
    else if (s[i] === ")" && --depth === 0 && i < s.length - 1) return false;
  }
  return true;
}

function parseAtom(s: string, lits: string[]): Cond | { error: string } {
  if (!s) return { error: "条件が空です" };

  if (s.startsWith("!")) {
    const inner = parseAtom(s.slice(1).trim(), lits);
    return "error" in inner ? inner : { op: "not", item: inner };
  }

  // (A or B) のようにかっこでまとめたもの
  if (wrapped(s)) return parseProtected(s.slice(1, -1), lits);

  // 持ち物 has "鍵" / 持ち物 has "回復薬" * 3
  const has = s.match(new RegExp(`^(${NAME})\\s+has\\s+${LIT}${TIMES}$`, "i"));
  if (has) {
    return { op: "has", name: has[1], item: lits[Number(has[2])], count: has[3] ? Number(has[3]) : 1 };
  }

  const cmp = s.match(new RegExp(`^(${NAME})\\s*(>=|<=|==|!=|=|>|<)\\s*(-?${NUM}|${LIT}|${NAME})$`));
  if (cmp) {
    const op = (cmp[2] === "=" ? "==" : cmp[2]) as Comparator;
    const rhs: Operand =
      cmp[4] !== undefined
        ? { kind: "str", value: lits[Number(cmp[4])] }
        : new RegExp(`^-?${NUM}$`).test(cmp[3])
          ? { kind: "num", value: Number(cmp[3]) }
          : { kind: "var", name: cmp[3] };
    return { op: "cmp", name: cmp[1], cmp: op, rhs };
  }

  if (NAME_ONLY.test(s)) return { op: "truthy", name: s };

  return { error: `条件「${restore(s, lits)}」を読み取れません` };
}

/* --------------------------------------------------------------------------
   [ ] の中身の読み取り
   null は「命令ではない」（ふつうの文字として扱う）
   -------------------------------------------------------------------------- */

const KEYWORD = /^(?:if|lock|set|unset|input|menu|show)(?:\s|$)/i;

export function parseCommand(rawInside: string): Command | { error: string } | null {
  const { s: protectedText, lits } = protect(rawInside);
  const s = normalize(protectedText);
  const lit = (i: string) => lits[Number(i)];

  const ifm = s.match(/^if\s+(.+)$/i);
  if (ifm) {
    const cond = parseProtected(ifm[1], lits);
    return "error" in cond ? cond : { type: "if", cond };
  }

  const lock = s.match(new RegExp(`^lock\\s+(.+?)(?:\\s+${LIT})?$`, "i"));
  if (lock) {
    // 最後の "…" は押せない理由。ただし [lock 呼び名 == "アサクラ"] のように
    // 条件の一部だった場合は、全体を条件として読み直す
    let cond = parseProtected(lock[1], lits);
    let message = lock[2] !== undefined ? lit(lock[2]).trim() : "";
    if ("error" in cond && lock[2] !== undefined) {
      cond = parseProtected(s.replace(/^lock\s+/i, ""), lits);
      message = "";
    }
    if ("error" in cond) return cond;
    return { type: "lock", cond, message: message || undefined };
  }

  const input = s.match(new RegExp(`^input\\s+(${NAME})(?:\\s+${LIT})?(?:\\s+${LIT})?$`, "i"));
  if (input) {
    const label = input[2] !== undefined ? lit(input[2]).trim() : "";
    const fallback = input[3] !== undefined ? cleanInput(lit(input[3])) : "";
    return { type: "input", name: input[1], label: label || undefined, fallback: fallback || undefined };
  }

  // menu @持ち物 "持ち物" … ウィンドウを開くボタン
  const menu = s.match(new RegExp(`^menu\\s+(@[^\\s${LIT_OPEN}${LIT_CLOSE}]+)(?:\\s+${LIT})?$`, "i"));
  if (menu) {
    const label = menu[2] !== undefined ? lit(menu[2]).trim() : "";
    return { type: "menu", target: menu[1], label: label || menu[1].slice(1) };
  }

  // show 持ち物 "捨てる" … リストの中身を一覧で出す（"" は品ごとに付ける、1つ減らすボタンの文字）
  const show = s.match(new RegExp(`^show\\s+(${NAME})(?:\\s+${LIT})?$`, "i"));
  if (show) {
    const discard = show[2] !== undefined ? lit(show[2]).trim() : "";
    return { type: "show", name: show[1], discard: discard || undefined };
  }

  const set = s.match(new RegExp(`^set\\s+(${NAME})$`, "i"));
  if (set) return { type: "effect", effect: { kind: "assign", name: set[1], value: 1 } };

  const unset = s.match(new RegExp(`^unset\\s+(${NAME})$`, "i"));
  if (unset) return { type: "effect", effect: { kind: "assign", name: unset[1], value: 0 } };

  // 持ち物 += "回復薬" * 3 / 持ち物 -= "回復薬"
  const list = s.match(new RegExp(`^(${NAME})\\s*([+-])=\\s*${LIT}${TIMES}$`));
  if (list) {
    const count = list[4] ? Number(list[4]) : 1;
    const kind = list[2] === "+" ? "push" : "pull";
    return { type: "effect", effect: { kind, name: list[1], item: lit(list[3]), count } };
  }

  // 好感度 +1 / 好感度 += 1
  const add = s.match(new RegExp(`^(${NAME})\\s*([+-])=?\\s*(${NUM})$`));
  if (add) {
    const n = Number(add[3]);
    return { type: "effect", effect: { kind: "add", name: add[1], value: add[2] === "-" ? -n : n } };
  }

  const assignNum = s.match(new RegExp(`^(${NAME})\\s*=\\s*(-?${NUM})$`));
  if (assignNum) return { type: "effect", effect: { kind: "assign", name: assignNum[1], value: Number(assignNum[2]) } };

  const assignStr = s.match(new RegExp(`^(${NAME})\\s*=\\s*${LIT}$`));
  if (assignStr) return { type: "effect", effect: { kind: "assign", name: assignStr[1], value: lit(assignStr[2]) } };

  const copy = s.match(new RegExp(`^(${NAME})\\s*=\\s*(${NAME})$`));
  if (copy) return { type: "effect", effect: { kind: "copy", name: copy[1], from: copy[2] } };

  // [save] は分岐全体の指定なので、文や選択肢と同じ行には書けない
  if (/^save$/i.test(s)) return { error: "[save] は1行に単独で書いてください" };

  // if / lock / set / unset / input で始まるのに読めないものは、書き間違いとして知らせる
  if (KEYWORD.test(s)) return { error: `「[${rawInside.trim()}]」を読み取れません` };

  return null;
}

/**
 * 行の先頭か末尾に並んだ [ … ] を取り出す。
 * [文字](URL) のリンクや、命令として読めない [注] などは取り出さない。
 */
export function takeLeadingCommands(line: string) {
  return takeCommands(line, "lead");
}

export function takeTrailingCommands(line: string) {
  return takeCommands(line, "trail");
}

function takeCommands(line: string, side: "lead" | "trail") {
  const commands: Command[] = [];
  const errors: string[] = [];
  let rest = line;

  for (;;) {
    const m =
      side === "lead"
        ? rest.match(/^\s*\[([^\[\]]+)\](?!\()/)
        : rest.match(/\[([^\[\]]+)\]\s*$/);
    if (!m) break;

    const parsed = parseCommand(m[1]);
    if (parsed === null) break; // 命令ではない括弧はそのまま文章として残す
    if ("error" in parsed) errors.push(parsed.error);
    else commands.push(parsed);

    rest = side === "lead" ? rest.slice(m[0].length) : rest.slice(0, rest.length - m[0].length);
  }

  if (side === "trail") commands.reverse();
  return { commands, errors, rest: rest.trim() };
}

/* --------------------------------------------------------------------------
   値の扱い
   -------------------------------------------------------------------------- */

export function isList(v: unknown): v is ListValue {
  return typeof v === "object" && v !== null && Array.isArray((v as ListValue).list);
}

function listTotal(v: ListValue) {
  return v.list.reduce((sum, [, n]) => sum + n, 0);
}

function listCount(v: ListValue, item: string) {
  return v.list.find(([k]) => k === item)?.[1] ?? 0;
}

/**
 * 変数の値。「持ち物.数」のように . のあとに書いたものは、リストの中身を調べる
 *   .数    合計の数量（文字列なら文字数）
 *   .種類  種類の数
 *   .回復薬 その数量
 */
export function valueOf(vars: Vars, name: string): Value {
  if (Object.prototype.hasOwnProperty.call(vars, name)) return vars[name];
  const dot = name.indexOf(".");
  if (dot > 0) {
    const base = vars[name.slice(0, dot)];
    const key = name.slice(dot + 1);
    if (isList(base)) {
      if (key === "数") return listTotal(base);
      if (key === "種類") return base.list.length;
      return listCount(base, key);
    }
    if (typeof base === "string" && key === "数") return [...base].length;
  }
  return 0;
}

/** 名前の「.」より前（書き間違いの確認では、こちらで数える） */
export function baseName(name: string) {
  const dot = name.indexOf(".");
  return dot > 0 ? name.slice(0, dot) : name;
}

export function truthy(v: Value) {
  if (typeof v === "number") return v !== 0;
  if (typeof v === "string") return v !== "";
  return v.list.length > 0;
}

/** 数として扱う（リストは合計の数量、文字列は数として読めれば数） */
function toNumber(v: Value): number | null {
  if (typeof v === "number") return v;
  if (isList(v)) return listTotal(v);
  const n = Number(v.trim());
  return v.trim() !== "" && Number.isFinite(n) ? n : null;
}

function compare(lhs: Value, op: Comparator, rhs: Value): boolean {
  // 文字列どうしは、一致するかどうかだけ比べる
  if (typeof lhs === "string" && typeof rhs === "string") {
    if (op === "==") return lhs === rhs;
    if (op === "!=") return lhs !== rhs;
    return false;
  }
  const a = toNumber(lhs);
  const b = toNumber(rhs);
  if (a === null || b === null) return op === "!=";
  switch (op) {
    case ">=": return a >= b;
    case "<=": return a <= b;
    case ">":  return a > b;
    case "<":  return a < b;
    case "==": return a === b;
    case "!=": return a !== b;
  }
}

export function evalCond(cond: Cond, vars: Vars): boolean {
  switch (cond.op) {
    case "or":
      return cond.items.some((c) => evalCond(c, vars));
    case "and":
      return cond.items.every((c) => evalCond(c, vars));
    case "not":
      return !evalCond(cond.item, vars);
    case "truthy":
      return truthy(valueOf(vars, cond.name));
    case "has": {
      const v = valueOf(vars, cond.name);
      return isList(v) && listCount(v, cond.item) >= cond.count;
    }
    case "cmp": {
      const rhs: Value =
        cond.rhs.kind === "var" ? valueOf(vars, cond.rhs.name) : cond.rhs.value;
      // 一度も設定していない変数を文字列と比べるときは、空の文字列として扱う
      const set = Object.prototype.hasOwnProperty.call(vars, cond.name) || cond.name.includes(".");
      const lhs: Value = !set && typeof rhs === "string" ? "" : valueOf(vars, cond.name);
      return compare(lhs, cond.cmp, rhs);
    }
  }
}

/** 条件が複数あるときはすべて満たしたとき（and） */
export function evalAll(conds: Cond[] | undefined, vars: Vars) {
  return !conds?.length || conds.every((c) => evalCond(c, vars));
}

/** 0.1 + 0.2 = 0.30000000000000004 のような小数の誤差を丸める */
const round = (n: number) => Math.round(n * 1e9) / 1e9;

export function applyEffects(effects: Effect[], vars: Vars): Vars {
  if (!effects.length) return vars;
  const next = { ...vars };
  for (const e of effects) {
    switch (e.kind) {
      case "assign":
        next[e.name] = typeof e.value === "number" ? round(e.value) : e.value;
        break;
      case "copy":
        next[e.name] = valueOf(next, e.from);
        break;
      case "add":
        next[e.name] = round((toNumber(valueOf(next, e.name)) ?? 0) + e.value);
        break;
      case "push":
      case "pull": {
        const cur = next[e.name];
        const list: [string, number][] = isList(cur) ? cur.list.map(([k, n]) => [k, n]) : [];
        const i = list.findIndex(([k]) => k === e.item);
        const delta = e.kind === "push" ? e.count : -e.count;
        if (i >= 0) list[i][1] += delta;
        else if (delta > 0) list.push([e.item, delta]);
        next[e.name] = { list: list.filter(([, n]) => n > 0) };
        break;
      }
    }
  }
  return next;
}

/** 読者の入力を整える（改行や制御文字を取り除き、長さをそろえる） */
export function cleanInput(raw: string) {
  return [...raw.replace(/[\u0000-\u001f\u007f\u2028\u2029]/g, " ").trim()].slice(0, INPUT_MAX).join("");
}

/* --------------------------------------------------------------------------
   表示
   -------------------------------------------------------------------------- */

/**
 * {=名前} で表示する文字。
 * 数は 1,000 のように桁を区切り、リストは「鍵、回復薬×3」のようにつなぐ。
 * type は書き手がその変数をどう使っているか（まだ一度も設定されていないときの表示に使う）
 */
export function formatValue(v: Value, type?: ValueType): string {
  if (isList(v) || (type === "list" && v === 0)) {
    const list = isList(v) ? v.list : [];
    return list.length ? list.map(([k, n]) => (n > 1 ? `${k}×${n}` : k)).join("、") : "なし";
  }
  if (type === "string" && v === 0) return "";
  if (typeof v === "number") return v.toLocaleString("ja-JP");
  return v;
}

/* --------------------------------------------------------------------------
   書き間違いの確認用
   -------------------------------------------------------------------------- */

/** 条件で使っている変数の名前（「持ち物.数」は「持ち物」として数える） */
export function condNames(cond: Cond, out = new Set<string>()) {
  switch (cond.op) {
    case "or":
    case "and":
      cond.items.forEach((c) => condNames(c, out));
      break;
    case "not":
      condNames(cond.item, out);
      break;
    case "cmp":
      out.add(baseName(cond.name));
      if (cond.rhs.kind === "var") out.add(baseName(cond.rhs.name));
      break;
    default:
      out.add(baseName(cond.name));
  }
  return out;
}

/** 条件の中で、変数をどの種類として使っているか（has ならリスト、"…" と比べるなら文字列） */
export function condUses(cond: Cond, out: [string, ValueType][] = []) {
  switch (cond.op) {
    case "or":
    case "and":
      cond.items.forEach((c) => condUses(c, out));
      break;
    case "not":
      condUses(cond.item, out);
      break;
    case "has":
      out.push([cond.name, "list"]);
      break;
    case "cmp":
      if (cond.name.includes(".")) break;
      if (cond.rhs.kind === "str") out.push([cond.name, "string"]);
      else if (cond.rhs.kind === "num" && cond.cmp !== "==" && cond.cmp !== "!=") out.push([cond.name, "number"]);
      break;
  }
  return out;
}

/** フラグの変更が、変数をどの種類にするか（[unset] は種類を問わず空に戻すだけなので数えない） */
export function effectType(e: Effect): ValueType | null {
  switch (e.kind) {
    case "assign":
      if (typeof e.value === "string") return "string";
      return e.value === 0 ? null : "number";
    case "add":
      return "number";
    case "push":
    case "pull":
      return "list";
    case "copy":
      return null;
  }
}

/** 条件を人が読める形に戻す */
export function describeCond(cond: Cond): string {
  switch (cond.op) {
    case "or":
      return cond.items.map(describeCond).join(" または ");
    case "and":
      return cond.items.map(describeCond).join(" かつ ");
    case "not":
      return `${describeCond(cond.item)} ではない`;
    case "truthy":
      return cond.name;
    case "has":
      return `${cond.name} に「${cond.item}」が${cond.count > 1 ? `${cond.count}つ以上` : ""}ある`;
    case "cmp": {
      const r = cond.rhs.kind === "str" ? `「${cond.rhs.value}」` : cond.rhs.kind === "num" ? String(cond.rhs.value) : cond.rhs.name;
      return `${cond.name} ${cond.cmp} ${r}`;
    }
  }
}

/* --------------------------------------------------------------------------
   フラグ（インタラクティブフィクション用）

   フラグはすべて「数」として持つ。ON は 1、OFF は 0。
   一度も設定していないフラグは 0（OFF）として扱う。

   ■ フラグを変える（選択肢の先頭か行末、または場面の中の行に書く）
     [set 鍵]          鍵 を ON にする
     [unset 鍵]        鍵 を OFF にする
     [好感度 +1]       好感度 を 1 増やす
     [所持金 -500]     所持金 を 500 減らす
     [所持金 = 1000]   所持金 を 1000 にする
     [残り時間 -0.5]   小数も使える（0.5 時間 = 30 分 など）

   ■ 条件（選択肢の先頭か行末、または場面の中の行頭に書く）
     [if 鍵]                 鍵 が ON のとき
     [if !鍵]                鍵 が OFF のとき
     [if 好感度 >= 3]        比較は >= <= > < == != が使える
     [if 鍵 and 好感度 >= 3] and（かつ）/ or（または）でつなげる。and が先にまとまる
     [if 事件 and (!A or !B)] かっこで、まとまりを変えられる（全角の（）でもよい）
                             [if 鍵 and if 好感度 >= 3] のように if を重ねてもよい
     [lock 鍵 "鍵が必要"]    選択肢用。条件に合わないときは隠さず、押せない状態で見せる
                             "" の中は押せない理由として添える（省略できる）

   全角の ＋ － ＝ ＞ ＜ ！ ． や全角数字でも書ける。
   -------------------------------------------------------------------------- */

export type Vars = Record<string, number>;

export type Comparator = ">=" | "<=" | ">" | "<" | "==" | "!=";

export type Cond =
  | { op: "or"; items: Cond[] }
  | { op: "and"; items: Cond[] }
  | { op: "not"; item: Cond }
  | { op: "truthy"; name: string }
  | { op: "cmp"; name: string; cmp: Comparator; value: number };

export type Effect =
  | { kind: "assign"; name: string; value: number }
  | { kind: "add"; name: string; value: number };

export type Command =
  | { type: "if"; cond: Cond }
  | { type: "lock"; cond: Cond; message?: string }
  | { type: "effect"; effect: Effect };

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
    .replace(/（/g, "(")
    .replace(/）/g, ")")
    .replace(/[“”＂]/g, '"')
    .replace(/　/g, " ")
    .trim();
}

/** 数（整数と小数。0.5 / .5 / -1.5 など） */
const NUM = "(?:\\d+(?:\\.\\d+)?|\\.\\d+)";

/** フラグの名前に使えない文字（空白・括弧・演算子） */
const NAME = "[^\\s\\[\\]()!<>=+\\-\"]+";
const NAME_ONLY = new RegExp(`^${NAME}$`);

/* --------------------------------------------------------------------------
   条件の読み取り
   -------------------------------------------------------------------------- */

export function parseCondition(raw: string): Cond | { error: string } {
  const src = normalize(raw);
  if (!src) return { error: "条件が空です" };
  if (!balanced(src)) return { error: `条件「${src}」のかっこの数が合っていません` };

  const orParts = splitBy(src, /\s+(?:or|または)\s+|\s*\|\|\s*/i);
  const ors: Cond[] = [];
  for (const orPart of orParts) {
    const andParts = splitBy(orPart, /\s+(?:and|かつ)\s+|\s*&&\s*/i);
    const ands: Cond[] = [];
    for (const part of andParts) {
      // 「A and if B」のように if を重ねて書いても読めるように
      const c = parseAtom(part.trim().replace(/^if\s+/i, ""));
      if ("error" in c) return c;
      ands.push(c);
    }
    ors.push(ands.length === 1 ? ands[0] : { op: "and", items: ands });
  }
  return ors.length === 1 ? ors[0] : { op: "or", items: ors };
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

function parseAtom(s: string): Cond | { error: string } {
  if (!s) return { error: "条件が空です" };

  if (s.startsWith("!")) {
    const inner = parseAtom(s.slice(1).trim());
    return "error" in inner ? inner : { op: "not", item: inner };
  }

  // (A or B) のようにかっこでまとめたもの
  if (wrapped(s)) return parseCondition(s.slice(1, -1));

  const cmp = s.match(new RegExp(`^(${NAME})\\s*(>=|<=|==|!=|=|>|<)\\s*(-?${NUM})$`));
  if (cmp) {
    const op = (cmp[2] === "=" ? "==" : cmp[2]) as Comparator;
    return { op: "cmp", name: cmp[1], cmp: op, value: Number(cmp[3]) };
  }

  if (NAME_ONLY.test(s)) return { op: "truthy", name: s };

  return { error: `条件「${s}」を読み取れません` };
}

/* --------------------------------------------------------------------------
   [ ] の中身の読み取り
   null は「命令ではない」（ふつうの文字として扱う）
   -------------------------------------------------------------------------- */

const KEYWORD = /^(?:if|lock|set|unset)(?:\s|$)/i;

export function parseCommand(rawInside: string): Command | { error: string } | null {
  const s = normalize(rawInside);

  const ifm = s.match(/^if\s+(.+)$/i);
  if (ifm) {
    const cond = parseCondition(ifm[1]);
    return "error" in cond ? cond : { type: "if", cond };
  }

  const lock = s.match(/^lock\s+(.+?)(?:\s+"([^"]*)")?$/i);
  if (lock) {
    const cond = parseCondition(lock[1]);
    if ("error" in cond) return cond;
    const message = lock[2]?.trim();
    return { type: "lock", cond, message: message || undefined };
  }

  const set = s.match(new RegExp(`^set\\s+(${NAME})$`, "i"));
  if (set) return { type: "effect", effect: { kind: "assign", name: set[1], value: 1 } };

  const unset = s.match(new RegExp(`^unset\\s+(${NAME})$`, "i"));
  if (unset) return { type: "effect", effect: { kind: "assign", name: unset[1], value: 0 } };

  const add = s.match(new RegExp(`^(${NAME})\\s*([+-])\\s*(${NUM})$`));
  if (add) {
    const n = Number(add[3]);
    return { type: "effect", effect: { kind: "add", name: add[1], value: add[2] === "-" ? -n : n } };
  }

  const assign = s.match(new RegExp(`^(${NAME})\\s*=\\s*(-?${NUM})$`));
  if (assign) return { type: "effect", effect: { kind: "assign", name: assign[1], value: Number(assign[2]) } };

  // [save] は分岐全体の指定なので、文や選択肢と同じ行には書けない
  if (/^save$/i.test(s)) return { error: "[save] は1行に単独で書いてください" };

  // if / lock / set / unset で始まるのに読めないものは、書き間違いとして知らせる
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
   計算
   -------------------------------------------------------------------------- */

export function valueOf(vars: Vars, name: string) {
  return vars[name] ?? 0;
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
      return valueOf(vars, cond.name) !== 0;
    case "cmp": {
      const v = valueOf(vars, cond.name);
      switch (cond.cmp) {
        case ">=": return v >= cond.value;
        case "<=": return v <= cond.value;
        case ">":  return v > cond.value;
        case "<":  return v < cond.value;
        case "==": return v === cond.value;
        case "!=": return v !== cond.value;
      }
    }
  }
}

/** 条件が複数あるときはすべて満たしたとき（and） */
export function evalAll(conds: Cond[] | undefined, vars: Vars) {
  return !conds?.length || conds.every((c) => evalCond(c, vars));
}

export function applyEffects(effects: Effect[], vars: Vars): Vars {
  if (!effects.length) return vars;
  const next = { ...vars };
  for (const e of effects) {
    const v = e.kind === "assign" ? e.value : valueOf(next, e.name) + e.value;
    // 0.1 + 0.2 = 0.30000000000000004 のような小数の誤差を丸める
    next[e.name] = Math.round(v * 1e9) / 1e9;
  }
  return next;
}

/* --------------------------------------------------------------------------
   書き間違いの確認用：使われているフラグの名前を集める
   -------------------------------------------------------------------------- */

export function condNames(cond: Cond, out = new Set<string>()) {
  switch (cond.op) {
    case "or":
    case "and":
      cond.items.forEach((c) => condNames(c, out));
      break;
    case "not":
      condNames(cond.item, out);
      break;
    default:
      out.add(cond.name);
  }
  return out;
}

/** 条件を人が読める形に戻す（押せない選択肢の理由の既定値などに使う） */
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
    case "cmp":
      return `${cond.name} ${cond.cmp} ${cond.value}`;
  }
}

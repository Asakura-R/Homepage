import { inlineToPlain, inlineVarNames, parseInline, safeImageSrc } from "./branchInline";
import {
  applyEffects,
  baseName,
  cleanInput,
  condNames,
  condUses,
  effectType,
  evalAll,
  isList,
  takeLeadingCommands,
  takeTrailingCommands,
} from "./branchLogic";
import type { Cond, Effect, ValueType, Vars } from "./branchLogic";

/* --------------------------------------------------------------------------
   分岐ストーリーの記法を読み取る

   microCMS のテキストエリアに、次のように書く。

     # はじまり
     [所持金 = 1000]
     鞄を受け取ったら、**妙に重い**。
     -> 中身を聞く : 聞く
     -> 黙って持ち上げる : 持つ [set 力持ち]

     # 聞く
     「力士です」と言われた。
     [if 力持ち] さっき持ち上げたのは何だったのか。
     -> 米かと聞き返す : 米
     -> 千円で売ってもらう : 米 [所持金 -1000] [lock 所持金 >= 1000 "お金が足りない"]

   ■ 分岐の仕組み
   - 「# 名前」（# は1つ）が場面の始まり。最初の場面から読み始める
   - 「-> 表示する文 : 行き先の場面名」が選択肢
   - 選択肢のない場面（または条件で選択肢がすべて隠れた場面）が結末

   ■ 場面の中で使える書き方（Markdown とほぼ同じ）
   - 空行で段落が分かれる。改行はそのまま改行として出る
   - > 文            引用
   - ## 見出し        見出し（# が2つ以上。# 1つは場面の名前なので注意）
   - ---             水平線
   - - 項目 / 1. 項目  箇条書き / 番号付き
   - ![説明](URL "キャプション")  画像（キャプションは省略できる）
   - **太字** *斜体* [文字](URL) {大:文字} {=フラグ} … 文中の記号は lib/branchInline.ts

   ■ フラグ（書き方の詳細は lib/branchLogic.ts）
   - 選択肢に [set 鍵] [好感度 +1] などを書くと、選んだときにフラグが変わる
   - 選択肢に [if 条件] を書くと、条件に合うときだけ出る（合わなければ隠れる）
   - 選択肢に [lock 条件 "理由"] を書くと、条件に合わないときは押せない状態で見せる
   - 選択肢の命令は「[if 鍵] -> 扉を開ける : 部屋」のように矢印の前にも、
     「-> [if 鍵] 扉を開ける : 部屋」のように矢印の後ろにも、
     「-> 扉を開ける : 部屋 [if 鍵]」のように行末にも書ける（分けて書いてもよい）
   - 場面の中で [set 鍵] などだけの行を書くと、その場面に来たときにフラグが変わる
   - 場面の中の行頭に [if 条件] を書くと、その行は条件に合うときだけ出る
   - 場面の中の行末に [set 鍵] などを書くと、その行が表示されたときにフラグが変わる
     （「[if 鍵] 扉が開いた。[set 入室]」→ 鍵があって、この行が出たときだけ 入室 が ON）
   - 場面の中は上から順に処理する（変更より下の行は、変更後の値で判定・表示される）
   - 文字列・リスト・読者の入力（[input 名前 "質問"]）も使える。書き方は lib/branchLogic.ts

   ■ ウィンドウ（本文の上に重ねて開く別の画面）
   - 「# @持ち物」のように名前の頭に @ を付けた場面はウィンドウになる。物語の流れには入らない
   - 分岐の先頭に [menu @持ち物 "持ち物"] と書くと、いつでも押せるボタンが選択肢の下に出る
     （場面の中に書くと、その場面にいる間だけ出る。[if 鞄] [menu …] のように条件も付けられる）
   - 選択肢の行き先を「@持ち物」にすると、場面を進めずにウィンドウを開く
   - ウィンドウの中の選択肢の行き先は「@別のウィンドウ」か「閉じる」。
     [持ち物 -= "回復薬"] [体力 +10] のように変数も変えられる（物語は進まず、歩数も使わない）
   - [show 持ち物] でリストの中身を一覧にする。「@回復薬」というウィンドウがあれば、品名から開ける。
     [show 持ち物 "捨てる"] と書くと、品ごとに1つ減らすボタンも付く
   - ウィンドウで変数を変えても、いまの場面の本文は書き換えない（選択肢だけ新しい値で判定する）

   ■ 途中保存
   - 分岐の先頭（最初の場面より前）に [save] だけの行を書くと、その分岐は途中保存される
   - 読者のブラウザに「どの選択肢を選んできたか」を記録し、次に開いたとき続きから表示する
   - 最後に選んでから2週間たつと消える。仕組みは lib/branchSave.ts

   全角の「＃」「→」「：」「＞」でも書けるようにしてある。
   -------------------------------------------------------------------------- */

export type BranchLine = {
  text: string;
  cond?: Cond[];
  /** この行が表示されたときに起きるフラグの変更（「[if 鍵] 文 [set 発見]」の行末の命令） */
  effects?: Effect[];
  /** 表示するときに使う、その行の時点のフラグ（runScene が付ける） */
  vars?: Vars;
};

export type BranchNode =
  | { kind: "text"; lines: BranchLine[] }
  | { kind: "quote"; lines: BranchLine[] }
  | { kind: "heading"; level: 2 | 3; text: string; cond?: Cond[] }
  | { kind: "hr"; cond?: Cond[] }
  | { kind: "list"; ordered: boolean; items: BranchLine[] }
  | { kind: "image"; src: string; alt: string; caption?: string; cond?: Cond[] }
  | { kind: "effects"; effects: Effect[]; cond?: Cond[] }
  /** 読者の入力欄。入力した値は、この場面で選択肢を選んだときに変数に入る */
  | { kind: "input"; name: string; label?: string; fallback?: string; cond?: Cond[] }
  /** リストの中身の一覧（[show 持ち物 "捨てる"]） */
  | { kind: "show"; name: string; discard?: string; cond?: Cond[] };

/** ウィンドウを開くボタン（[menu @持ち物 "持ち物"]） */
export type BranchMenu = { target: string; label: string; cond?: Cond[]; lineNo?: number };

/** ウィンドウを閉じる選択肢の行き先 */
export const CLOSE = "閉じる";

/** 名前の頭に @ が付いた場面はウィンドウ */
export const isWindow = (id: string) => id.startsWith("@");

export type BranchLock = { cond: Cond; message?: string };

export type BranchChoice = {
  label: string;
  target: string;
  /** 選んだときのフラグの変更 */
  effects: Effect[];
  /** すべて満たしたときだけ表示（満たさなければ隠す） */
  showIf: Cond[];
  /** 満たさないものがあれば、押せない状態で表示 */
  locks: BranchLock[];
};

export type BranchScene = {
  id: string;
  nodes: BranchNode[];
  choices: BranchChoice[];
  /** この場面にいる間だけ出す、ウィンドウを開くボタン */
  menus: BranchMenu[];
  /** ウィンドウかどうか */
  window: boolean;
};

export type BranchStory = {
  start: string;
  scenes: Record<string, BranchScene>;
  /** 使われているフラグの名前（出てきた順）。下書きプレビューでフラグの状態を見せるのに使う */
  flags: string[];
  /** 変数をどの種類として使っているか（まだ設定されていない変数の表示に使う） */
  types: Record<string, ValueType>;
  /** [save] が書かれていれば true。読者のブラウザに途中経過を保存する */
  save: boolean;
  /** 分岐の先頭に書いた、いつでも出すウィンドウのボタン */
  menus: BranchMenu[];
  /** 読者に見せると壊れる問題。下書きプレビューでだけ表示する */
  errors: string[];
  /** 動きはするが、たぶん意図と違うもの */
  warnings: string[];
};

/** # は1つだけ（## 以上は見出し） */
const SCENE_LINE = /^[#＃](?![#＃])\s*(.+)$/;
const HEADING_LINE = /^([#＃]{2,6})\s*(.+)$/;
const CHOICE_LINE = /^(?:->|→|－＞)\s*(.+)$/;
const QUOTE_LINE = /^[>＞]\s?(.*)$/;
const HR_LINE = /^(?:-{3,}|\*{3,}|_{3,}|ー{3,}|―{2,})$/;
const BULLET_LINE = /^[-*]\s+(.+)$/;
const ORDERED_LINE = /^\d+[.．]\s+(.+)$/;
const IMAGE_LINE = /^!\[([^\]]*)\]\(\s*(\S+?)(?:\s+["“”]([^"“”]*)["“”])?\s*\)$/;

/** 途中保存の指定。1行に単独で書く */
const SAVE_LINE = /^[\[［]\s*save\s*[\]］]$/i;

/** 本文より前に書かれた文章を受ける、名前のない最初の場面 */
const IMPLICIT_START = "はじまり";

/** 全角の「＠」も半角にそろえる */
const atMark = (id: string) => id.replace(/^＠/, "@");

type Buffer =
  | { kind: "text" | "quote"; lines: BranchLine[] }
  | { kind: "list"; ordered: boolean; items: BranchLine[] };

export function parseBranch(source?: string): BranchStory {
  const errors: string[] = [];
  const warnings: string[] = [];
  const scenes: Record<string, BranchScene> = {};
  const order: string[] = [];

  /** フラグの書き間違いを見つけるため、変更している名前と参照している名前を集める */
  const assigned = new Set<string>();
  const seen = new Set<string>(); // 出てきた順に並べるため
  const referenced = new Map<string, number>(); // 名前 → 最初に出てきた行
  /** 変数の種類の食い違いを見つけるため、名前 → 種類 → 最初に出てきた行 を集める */
  const madeAs = new Map<string, Map<ValueType, number>>();
  const usedAs: { name: string; type: ValueType; lineNo: number }[] = [];
  const inputScenes = new Map<string, number>(); // 入力欄のある場面 → 行

  let save = false;
  const menus: BranchMenu[] = [];

  const empty = { start: "", scenes, flags: [], types: {}, save, menus, errors, warnings };
  if (!source?.trim()) {
    errors.push("分岐の本文が空です");
    return empty;
  }

  let current: BranchScene | null = null;
  let buffer: Buffer | null = null;

  const scene = () => current as unknown as BranchScene;

  const flush = () => {
    const b = buffer as Buffer | null;
    if (current && b) {
      if (b.kind === "list") {
        if (b.items.length) scene().nodes.push({ kind: "list", ordered: b.ordered, items: b.items });
      } else if (b.lines.length) {
        scene().nodes.push({ kind: b.kind, lines: b.lines });
      }
    }
    buffer = null;
  };

  const refer = (names: Iterable<string>, lineNo: number) => {
    for (const n of names) {
      seen.add(n);
      if (!referenced.has(n)) referenced.set(n, lineNo);
    }
  };
  const referConds = (conds: Cond[], lineNo: number) => {
    for (const c of conds) {
      refer(condNames(c), lineNo);
      for (const [name, type] of condUses(c)) usedAs.push({ name, type, lineNo });
    }
  };

  /** 変数を変える命令を記録する（書き間違いと種類の食い違いの確認用） */
  const made = (name: string, type: ValueType | null, lineNo: number) => {
    assigned.add(name);
    seen.add(name);
    if (!type) return;
    const m = madeAs.get(name) ?? new Map<ValueType, number>();
    if (!m.has(type)) m.set(type, lineNo);
    madeAs.set(name, m);
  };
  const noteEffects = (effects: Effect[], lineNo: number) => {
    for (const e of effects) {
      made(e.name, effectType(e), lineNo);
      if (e.kind === "copy") refer([baseName(e.from)], lineNo);
    }
  };

  /** 文中の記号を確かめ、問題があれば行番号付きで警告に回す */
  const check = (text: string, lineNo: number) => {
    const { nodes, issues } = parseInline(text);
    for (const issue of issues) warnings.push(`${lineNo}行目：${issue}`);
    refer([...inlineVarNames(nodes)].map(baseName), lineNo);
  };

  /** 「- [if 鍵] 項目」「> [if 鍵] 文」のように、記号のあとに書かれた条件を取り出す */
  const innerCond = (text: string, lineNo: number, outer: Cond[]) => {
    const inner = takeLeadingCommands(text);
    if (!inner.commands.length && !inner.errors.length) return { text, cond: outer };
    inner.errors.forEach((e) => errors.push(`${lineNo}行目：${e}`));
    const cond = [...outer];
    for (const cmd of inner.commands) {
      if (cmd.type === "if") cond.push(cmd.cond);
      else warnings.push(`${lineNo}行目：箇条書きや引用の中では [if …] だけが使えます（フラグを変えるときは、行頭に書いてください）`);
    }
    referConds(cond, lineNo);
    return { text: inner.rest, cond };
  };

  const openScene = (rawId: string, lineNo: number) => {
    flush();
    const id = atMark(rawId);
    const fresh = (): BranchScene => ({ id, nodes: [], choices: [], menus: [], window: isWindow(id) });
    if (scenes[id]) {
      errors.push(`${lineNo}行目：場面「${id}」が2回定義されています。名前を変えてください`);
      // 後から書いたほうで上書きせず、別の場面として読み捨てる
      current = fresh();
      return;
    }
    current = fresh();
    scenes[id] = current;
    order.push(id);
  };

  const lines = source.replace(/\r\n?/g, "\n").split("\n");

  lines.forEach((raw, i) => {
    const lineNo = i + 1;
    const trimmed = raw.trim();

    // 空行は段落の区切り
    if (!trimmed) {
      flush();
      return;
    }

    if (SAVE_LINE.test(trimmed)) {
      if (current) {
        warnings.push(`${lineNo}行目：[save] は分岐の先頭（最初の場面より前）に書いてください。このままでも保存は有効です`);
      }
      save = true;
      return;
    }

    const sceneLine = trimmed.match(SCENE_LINE);
    if (sceneLine) {
      openScene(sceneLine[1].trim(), lineNo);
      return;
    }

    // 最初の場面より前の [menu …] は、どの場面でも出すボタン
    if (!current) {
      const h = takeLeadingCommands(trimmed);
      if (
        !h.rest &&
        h.commands.some((c) => c.type === "menu") &&
        h.commands.every((c) => c.type === "menu" || c.type === "if")
      ) {
        h.errors.forEach((e) => errors.push(`${lineNo}行目：${e}`));
        const cond = h.commands.flatMap((c) => (c.type === "if" ? [c.cond] : []));
        referConds(cond, lineNo);
        for (const c of h.commands) {
          if (c.type === "menu") menus.push({ target: atMark(c.target), label: c.label, cond: cond.length ? cond : undefined, lineNo });
        }
        return;
      }
    }

    // 場面の名前より前に本文が書かれていたら、名前のない最初の場面として扱う
    if (!current) openScene(IMPLICIT_START, lineNo);

    /* ---------------- 選択肢 ---------------- */

    // 命令は「[if 条件] -> 表示文 : 行き先」「-> [if 条件] 表示文 : 行き先」のように
    // 矢印の前にも後ろにも、行末にも書ける。
    // 前 → 後ろ → 行末の順に取り出してから、残りを表示文と行き先に分ける
    // （理由の文にコロンがあっても困らないように、命令を先に取り除く）
    const pre = takeLeadingCommands(trimmed);
    const choice = pre.rest.match(CHOICE_LINE);
    if (choice) {
      flush();
      const lead = takeLeadingCommands(choice[1]);
      const tail = takeTrailingCommands(lead.rest);
      [...pre.errors, ...lead.errors, ...tail.errors].forEach((e) => errors.push(`${lineNo}行目：${e}`));

      const body = tail.rest;
      // 表示文にコロンが含まれていてもいいように、最後の区切りで分ける
      const sep = Math.max(body.lastIndexOf(":"), body.lastIndexOf("："));
      if (sep < 0) {
        errors.push(`${lineNo}行目：選択肢に行き先がありません（「表示する文 : 場面名」の形で書きます）`);
        return;
      }
      const label = body.slice(0, sep).trim();
      const target = atMark(body.slice(sep + 1).trim());
      if (!label || !target) {
        errors.push(`${lineNo}行目：選択肢の表示文か行き先が空です`);
        return;
      }
      check(label, lineNo);

      const c: BranchChoice = { label, target, effects: [], showIf: [], locks: [] };
      for (const cmd of [...pre.commands, ...lead.commands, ...tail.commands]) {
        if (cmd.type === "if") c.showIf.push(cmd.cond);
        else if (cmd.type === "lock") c.locks.push({ cond: cmd.cond, message: cmd.message });
        else if (cmd.type === "effect") c.effects.push(cmd.effect);
        else errors.push(`${lineNo}行目：[${cmd.type} …] は選択肢には書けません。場面の中に1行で書いてください`);
      }
      referConds(c.showIf, lineNo);
      referConds(c.locks.map((l) => l.cond), lineNo);
      noteEffects(c.effects, lineNo);

      scene().choices.push(c);
      return;
    }

    // 選択肢のあとに本文が続いたら、書き間違いの可能性が高い
    if (scene().choices.length) {
      warnings.push(`${lineNo}行目：場面「${scene().id}」の選択肢より後ろに本文があります。選択肢の上に表示されます`);
    }

    /* ---------------- 行頭の [if …] と、フラグを変える行 ---------------- */

    const head = takeLeadingCommands(trimmed);
    head.errors.forEach((e) => errors.push(`${lineNo}行目：${e}`));

    const cond: Cond[] = [];
    const effects: Effect[] = [];
    const inputs: { name: string; label?: string; fallback?: string }[] = [];
    const shows: { name: string; discard?: string }[] = [];
    const sceneMenus: { target: string; label: string }[] = [];
    for (const cmd of head.commands) {
      if (cmd.type === "if") cond.push(cmd.cond);
      else if (cmd.type === "effect") effects.push(cmd.effect);
      else if (cmd.type === "input") inputs.push(cmd);
      else if (cmd.type === "show") shows.push(cmd);
      else if (cmd.type === "menu") sceneMenus.push(cmd);
      else warnings.push(`${lineNo}行目：[lock …] は選択肢の行でだけ使えます。場面の中では [if …] を使ってください`);
    }
    referConds(cond, lineNo);
    noteEffects(effects, lineNo);

    const condOrUndef = cond.length ? cond : undefined;

    if (scene().window && effects.length) {
      warnings.push(`${lineNo}行目：ウィンドウの本文でフラグを変える命令は使えません（開くたびに変わってしまうため無視します）。選択肢に書いてください`);
      effects.length = 0;
    }
    if (scene().window && inputs.length) {
      errors.push(`${lineNo}行目：ウィンドウの中には入力欄を置けません`);
      inputs.length = 0;
    }

    for (const m of sceneMenus) {
      scene().menus.push({ target: atMark(m.target), label: m.label, cond: condOrUndef, lineNo });
    }

    if (shows.length) {
      flush();
      for (const sh of shows) {
        scene().nodes.push({ kind: "show", ...sh, cond: condOrUndef });
        refer([sh.name], lineNo);
        usedAs.push({ name: sh.name, type: "list", lineNo });
      }
    }

    if (effects.length) {
      // フラグの変更は書いた位置で起きるので、段落をここで区切る
      flush();
      scene().nodes.push({ kind: "effects", effects, cond: condOrUndef });
    }

    if (inputs.length) {
      flush();
      for (const inp of inputs) {
        scene().nodes.push({ kind: "input", ...inp, cond: condOrUndef });
        made(inp.name, "string", lineNo);
        if (!inputScenes.has(scene().id)) inputScenes.set(scene().id, lineNo);
      }
      if (head.rest) {
        warnings.push(`${lineNo}行目：[input …] と同じ行の文章は、入力欄の下に表示されます。質問の文は [input 名前 "質問"] の "" の中に書けます`);
      }
    }

    let rest = head.rest;

    // 行末の [set 鍵] などは「この行が表示されたら、フラグを変える」
    // 行末の [if …] [lock …] は場面の中では使えない（読者にそのまま見えてしまう）
    let lineEffects: Effect[] = [];
    if (rest) {
      const t = takeTrailingCommands(rest);
      if (t.commands.length && t.commands.every((c) => c.type === "effect") && t.rest) {
        t.errors.forEach((e) => errors.push(`${lineNo}行目：${e}`));
        lineEffects = t.commands.map((c) => (c as { effect: Effect }).effect);
        noteEffects(lineEffects, lineNo);
        rest = t.rest;
      } else if (t.commands.length) {
        warnings.push(`${lineNo}行目：行末の [if …] [lock …] [input …] は場面の中では使えません。行頭に書いてください（いまは文字として表示されます）`);
      }
    }

    // [ ] の付け忘れ（「if 鍵 文」と書くと、そのまま文字として表示される）
    if (rest && /^if\s/i.test(rest)) {
      warnings.push(`${lineNo}行目：「if …」が [ ] で囲まれていないため、文字として表示されます。条件にするなら [if …] と書いてください`);
    }

    /** 見出し・水平線・画像のように1行で1つのものは、行末の命令をその直後に置く */
    const pushLineEffects = () => {
      if (lineEffects.length) scene().nodes.push({ kind: "effects", effects: lineEffects, cond: condOrUndef });
    };

    if (!rest) {
      if (cond.length && !effects.length) {
        warnings.push(`${lineNo}行目：[if …] のあとに何も書かれていません`);
      }
      return;
    }

    /* ---------------- 見出し・水平線・画像・箇条書き・文章 ---------------- */

    const heading = rest.match(HEADING_LINE);
    if (heading) {
      flush();
      const level = heading[1].length === 2 ? 2 : 3;
      check(heading[2], lineNo);
      scene().nodes.push({ kind: "heading", level, text: heading[2].trim(), cond: condOrUndef });
      pushLineEffects();
      return;
    }

    if (HR_LINE.test(rest)) {
      flush();
      scene().nodes.push({ kind: "hr", cond: condOrUndef });
      pushLineEffects();
      return;
    }

    const image = rest.match(IMAGE_LINE);
    if (image) {
      flush();
      const src = safeImageSrc(image[2]);
      if (!src) {
        warnings.push(`${lineNo}行目：画像のURL「${image[2]}」は使えません。https:// で始まるURLにしてください（画像は表示されません）`);
        pushLineEffects();
        return;
      }
      const caption = image[3]?.trim();
      if (caption) check(caption, lineNo);
      scene().nodes.push({
        kind: "image",
        src,
        alt: image[1].trim(),
        caption: caption || undefined,
        cond: condOrUndef,
      });
      pushLineEffects();
      return;
    }

    const bullet = rest.match(BULLET_LINE);
    const ordered = bullet ? null : rest.match(ORDERED_LINE);
    if (bullet || ordered) {
      const isOrdered = Boolean(ordered);
      const { text: item, cond: itemCond } = innerCond((bullet ?? ordered)![1], lineNo, cond);
      const b = buffer as Buffer | null;
      if (!b || b.kind !== "list" || b.ordered !== isOrdered) {
        flush();
        buffer = { kind: "list", ordered: isOrdered, items: [] };
      }
      check(item, lineNo);
      (buffer as unknown as { items: BranchLine[] }).items.push({
        text: item,
        cond: itemCond.length ? itemCond : undefined,
        effects: lineEffects.length ? lineEffects : undefined,
      });
      return;
    }

    // 地の文と引用
    const quote = rest.match(QUOTE_LINE);
    const kind = quote ? "quote" : "text";
    const { text, cond: lineCond } = quote ? innerCond(quote[1], lineNo, cond) : { text: rest, cond };

    // 種類が変わったら段落を切る（地の文と引用が混ざらないように）
    const b = buffer as Buffer | null;
    if (b && b.kind !== kind) flush();
    if (!buffer) buffer = { kind, lines: [] };
    check(text, lineNo);
    (buffer as unknown as { lines: BranchLine[] }).lines.push({
      text,
      cond: lineCond.length ? lineCond : undefined,
      effects: lineEffects.length ? lineEffects : undefined,
    });
  });

  flush();

  // ウィンドウは物語の流れに入らないので、最初の場面にはならない
  const start = order.find((id) => !scenes[id].window) ?? "";

  // 行き先の確認
  for (const id of order) {
    const s = scenes[id];
    if (!s.nodes.length && !s.choices.length) {
      warnings.push(`場面「${id}」に本文も選択肢もありません`);
    }
    for (const c of s.choices) {
      const where = `場面「${id}」の選択肢「${plain(c.label)}」`;
      if (c.target === CLOSE) {
        if (!s.window) errors.push(`${where}：「${CLOSE}」はウィンドウの中の選択肢でだけ使えます`);
        continue;
      }
      if (!scenes[c.target]) {
        errors.push(`${where}の行き先「${c.target}」が見つかりません`);
      } else if (s.window && !isWindow(c.target)) {
        errors.push(`${where}：ウィンドウの中の選択肢の行き先は「@で始まるウィンドウ」か「${CLOSE}」にしてください（物語の場面へは進めません）`);
      }
    }
  }
  if (scenes[CLOSE]) warnings.push(`「${CLOSE}」という名前の場面があります。ウィンドウを閉じる選択肢と区別できないので、名前を変えてください`);
  for (const m of [...menus, ...order.flatMap((id) => scenes[id].menus)]) {
    const where = m.lineNo ? `${m.lineNo}行目：` : "";
    if (!scenes[m.target]) errors.push(`${where}[menu] で開くウィンドウ「${m.target}」が見つかりません`);
  }

  // 最初の場面からたどり着けない場面（条件は考えずに、つながりだけを見る。ウィンドウは数えない）
  const reached = new Set<string>();
  const queue = start ? [start] : [];
  while (queue.length) {
    const id = queue.shift()!;
    if (reached.has(id) || !scenes[id] || scenes[id].window) continue;
    reached.add(id);
    scenes[id].choices.forEach((c) => queue.push(c.target));
  }
  for (const id of order) {
    if (!reached.has(id) && !scenes[id].window) {
      warnings.push(`場面「${id}」には、どの選択肢からもたどり着けません`);
    }
  }

  // 結末が1つもないと、読者が永遠に終われない（ウィンドウを開く選択肢は、先へ進む選択肢に数えない）
  const hasEnding = order.some((id) => reached.has(id) && storyChoices(scenes[id]).length === 0);
  const hasConditional = order.some((id) => scenes[id].choices.some((c) => c.showIf.length));
  if (start && !hasEnding && !hasConditional) {
    warnings.push("結末（選択肢のない場面）がありません。ずっと選び続ける構成になっています");
  }

  // どこでも変更していないのに参照しているフラグ → たぶん名前の書き間違い
  for (const [name, lineNo] of referenced) {
    if (!assigned.has(name)) {
      warnings.push(
        `${lineNo}行目：フラグ「${name}」はどこでも変更されていません。名前の書き間違いかもしれません（ずっと OFF / 0 として扱われます）`
      );
    }
  }

  // 種類の食い違い（同じ変数に数と文字列を入れている、数の変数に has を使っている、など）
  const LABEL: Record<ValueType, string> = { number: "数", string: "文字列", list: "リスト" };
  const types: Record<string, ValueType> = {};
  for (const [name, m] of madeAs) {
    const kinds = [...m.entries()].sort((a, b) => a[1] - b[1]);
    types[name] = kinds[0][0];
    if (kinds.length > 1) {
      warnings.push(
        `${kinds[1][1]}行目：「${name}」に${kinds.map(([t, l]) => `${LABEL[t]}（${l}行目）`).join("と")}を入れています。どちらかにそろえてください`
      );
    }
  }
  for (const u of usedAs) {
    const t = types[u.name];
    if (t && t !== u.type && madeAs.get(u.name)?.size === 1) {
      const how = u.type === "list" ? "has で調べています" : u.type === "string" ? "文字列と比べています" : "数として大小を比べています";
      warnings.push(`${u.lineNo}行目：「${u.name}」には${LABEL[t]}を入れていますが、${how}。条件がずっと成り立たないかもしれません`);
    }
  }

  // 入力欄があるのに選択肢がない場面では、入力した値が使われない
  for (const [id, lineNo] of inputScenes) {
    if (!scenes[id]?.choices.length) {
      warnings.push(`${lineNo}行目：場面「${id}」に入力欄がありますが、選択肢がありません。入力した値は、選択肢を選んだときに入ります`);
    }
  }

  return { start, scenes, flags: [...seen], types, save, menus, errors, warnings };
}

/** 物語を先へ進める選択肢（ウィンドウを開くものを除く） */
export function storyChoices(scene: BranchScene) {
  return scene.choices.filter((c) => !isWindow(c.target) && c.target !== CLOSE);
}

/* --------------------------------------------------------------------------
   場面を進める

   場面に入るときのフラグ（before）を受け取り、上から順に処理して
   - 表示するもの（それぞれ、その時点のフラグの値つき）
   - 場面を出るときのフラグ（after）
   を返す。読者の操作のたびに、ここだけで状態を計算する。
   -------------------------------------------------------------------------- */

export type SceneViewItem = { node: Exclude<BranchNode, { kind: "effects" }>; vars: Vars };

export function runScene(scene: BranchScene, before: Vars) {
  let vars = before;
  const view: SceneViewItem[] = [];

  for (const node of scene.nodes) {
    if (node.kind === "effects") {
      if (evalAll(node.cond, vars)) vars = applyEffects(node.effects, vars);
      continue;
    }

    if (node.kind === "text" || node.kind === "quote" || node.kind === "list") {
      // 1行ずつ上から判定する。行末の [set …] は、その行より下の行から効く
      const startVars = vars;
      const shown: BranchLine[] = [];
      for (const l of node.kind === "list" ? node.items : node.lines) {
        if (!evalAll(l.cond, vars)) continue;
        shown.push({ ...l, vars });
        if (l.effects?.length) vars = applyEffects(l.effects, vars);
      }
      if (shown.length) {
        view.push({
          node: node.kind === "list" ? { ...node, items: shown } : { ...node, lines: shown },
          vars: startVars,
        });
      }
      continue;
    }

    if (evalAll(node.cond, vars)) view.push({ node, vars });
  }

  return { view, after: vars };
}

export type ChoiceState =
  | { state: "open" }
  | { state: "locked"; message?: string }
  | { state: "hidden" };

export function choiceState(choice: BranchChoice, vars: Vars): ChoiceState {
  if (!evalAll(choice.showIf, vars)) return { state: "hidden" };
  const failed = choice.locks.find((l) => !evalAll([l.cond], vars));
  if (failed) return { state: "locked", message: failed.message };
  return { state: "open" };
}

/* --------------------------------------------------------------------------
   読者がたどった道筋

   1歩ごとに「場面」「その場面に入ったときのフラグ」「そこで選んだもの」を持つ。
   戻るときは最後の1歩を捨てるだけでよく、フラグも自動で選ぶ前に戻る。
   -------------------------------------------------------------------------- */

/** 同じ場面を行き来する構成でも、際限なく伸びないようにする */
export const MAX_STEPS = 60;

export type BranchStep = {
  scene: string;
  /** この場面に入ったときのフラグ */
  enter: Vars;
  /** この場面で選んだ選択肢の表示文（通り過ぎた場面にだけある） */
  chosen?: string;
  /** この場面の入力欄に、読者が入れた値（通り過ぎた場面にだけある） */
  inputs?: Record<string, string>;
  /** この場面にいる間に、ウィンドウで変数を変えた操作（順番どおり） */
  actions?: BranchAction[];
};

/**
 * ウィンドウでの操作。物語は進めずに、変数だけを変える
 *   choice:  ウィンドウを開く・切り替える・閉じる選択肢のうち、変数を変えるもの
 *   discard: [show 持ち物 "捨てる"] のボタンで、品を1つ減らす
 */
export type BranchAction =
  | { t: "choice"; scene: string; label: string; target: string }
  | { t: "discard"; name: string; item: string };

/** 途中保存に記録する、選んだ選択肢の目印（と、その場面で入力した値・ウィンドウでの操作） */
export type BranchPick = {
  label: string;
  target: string;
  inputs?: Record<string, string>;
  actions?: BranchAction[];
};

/** ウィンドウでの操作を1つ反映する。いまの台本で行えない操作なら null */
export function applyAction(story: BranchStory, vars: Vars, action: BranchAction): Vars | null {
  if (action.t === "discard") {
    const v = vars[action.name];
    if (!isList(v) || !v.list.some(([k]) => k === action.item)) return null;
    return applyEffects([{ kind: "pull", name: action.name, item: action.item, count: 1 }], vars);
  }
  const scene = story.scenes[action.scene];
  const choice = scene?.choices.find(
    (c) =>
      c.label === action.label &&
      c.target === action.target &&
      (isWindow(c.target) || c.target === CLOSE) &&
      choiceState(c, vars).state === "open"
  );
  return choice ? applyEffects(choice.effects, vars) : null;
}

/** 操作を順に反映する。行えないものは捨てる（保存した記録が台本と合わなくなったとき） */
export function applyActions(story: BranchStory, vars: Vars, actions: BranchAction[] = []) {
  const applied: BranchAction[] = [];
  for (const a of actions) {
    const next = applyAction(story, vars, a);
    if (next) {
      vars = next;
      applied.push(a);
    }
  }
  return { vars, applied };
}

export function firstPath(story: BranchStory): BranchStep[] {
  return [{ scene: story.start, enter: {} }];
}

/**
 * 選択肢を選んだあとの道筋。
 * inputs はその場面の入力欄の値で、選択肢のフラグの変更より先に変数に入る
 */
export function advance(
  path: BranchStep[],
  choice: BranchChoice,
  leaving: Vars,
  inputs?: Record<string, string>
): BranchStep[] {
  if (path.length >= MAX_STEPS) return path;
  const entered = inputs && Object.keys(inputs).length ? inputs : undefined;
  const next = path.slice(0, -1);
  next.push({ ...path[path.length - 1], chosen: choice.label, inputs: entered });
  next.push({ scene: choice.target, enter: applyEffects(choice.effects, { ...leaving, ...entered }) });
  return next;
}

/**
 * 場面の入力欄の値を決める。
 * 空欄なら、[input 名前 "質問" "既定の値"] の既定の値。それもなければ、いまの値のまま
 */
export function collectInputs(view: SceneViewItem[], drafts: Record<string, string>, vars: Vars) {
  const inputs: Record<string, string> = {};
  for (const { node } of view) {
    if (node.kind !== "input") continue;
    const typed = cleanInput(drafts[node.name] ?? "");
    if (typed) inputs[node.name] = typed;
    else if (node.fallback) inputs[node.name] = node.fallback;
    else if (typeof vars[node.name] !== "string") inputs[node.name] = "";
  }
  return inputs;
}

/** ひとつ前に戻ったあとの道筋 */
export function retreat(path: BranchStep[]): BranchStep[] {
  if (path.length <= 1) return path;
  const next = path.slice(0, -1);
  const last = next[next.length - 1];
  // 選ぶ前に戻る。その場面でウィンドウを使った分（actions）は残す
  next[next.length - 1] = { scene: last.scene, enter: last.enter, actions: last.actions };
  return next;
}

/** 道筋から、選んだ選択肢の目印だけを取り出す（保存用） */
export function picksOf(path: BranchStep[]): BranchPick[] {
  const picks: BranchPick[] = [];
  for (let i = 0; i < path.length - 1; i++) {
    const label = path[i].chosen;
    if (label === undefined) break;
    const { inputs, actions } = path[i];
    const pick: BranchPick = { label, target: path[i + 1].scene };
    if (inputs) pick.inputs = inputs;
    if (actions?.length) pick.actions = actions;
    picks.push(pick);
  }
  return picks;
}

/**
 * 保存しておいた目印を、いまの台本で最初から選び直して道筋を組み立てる。
 *
 * フラグの値は保存せず、毎回ここで計算し直す。公開後に台本を直しても
 * （[所持金 -1000] を -500 にした、など）新しい内容で正しく計算される。
 * 目印に合う選択肢が見つからない（消した・行き先を変えた・条件で押せない）ときは、
 * そこで止める。読者はその場面からもう一度選ぶことになる。
 */
export function replay(story: BranchStory, picks: BranchPick[], pending: BranchAction[] = []): BranchStep[] {
  let path = firstPath(story);

  /** いまの場面でウィンドウを使った分を反映し、その後の変数を返す */
  const act = (actions: BranchAction[] | undefined) => {
    const step = path[path.length - 1];
    const scene = story.scenes[step.scene];
    const { view, after } = runScene(scene, step.enter);
    const { vars, applied } = applyActions(story, after, actions);
    if (applied.length) path[path.length - 1] = { ...step, actions: applied };
    return { scene, view, live: vars };
  };

  for (const pick of picks) {
    if (path.length >= MAX_STEPS) break;
    if (!story.scenes[path[path.length - 1].scene]) break;
    const { scene, view, live } = act(pick.actions);
    const choice = storyChoices(scene).find(
      (c) =>
        c.label === pick.label &&
        c.target === pick.target &&
        story.scenes[c.target] !== undefined &&
        choiceState(c, live).state === "open"
    );
    if (!choice) break;
    // 入力した値は、いまの台本でその場面にある入力欄の分だけ戻す
    path = advance(path, choice, live, collectInputs(view, pick.inputs ?? {}, live));
  }
  if (story.scenes[path[path.length - 1].scene]) act(pending);
  return path;
}

/** いまの場面で、ウィンドウを使った分まで反映した変数（選択肢の判定に使う） */
export function liveVars(story: BranchStory, step: BranchStep, after: Vars) {
  return applyActions(story, after, step.actions).vars;
}

/* --------------------------------------------------------------------------
   補助
   -------------------------------------------------------------------------- */

/** 記号を取り除いた素の文字列 */
export function plain(text: string) {
  return inlineToPlain(parseInline(text).nodes);
}

/* --------------------------------------------------------------------------
   文字数（下書きプレビューで表示する）
   読者に見える文字だけを数える。命令・記号・空白・改行・{=…} の値は数えない
   -------------------------------------------------------------------------- */

export function countText(text: string) {
  return [...plain(text).replace(/\s/g, "")].length;
}

function nodeChars(node: BranchNode): number {
  switch (node.kind) {
    case "text":
    case "quote":
      return node.lines.reduce((n, l) => n + countText(l.text), 0);
    case "list":
      return node.items.reduce((n, l) => n + countText(l.text), 0);
    case "heading":
      return countText(node.text);
    case "image":
      return node.caption ? countText(node.caption) : 0;
    case "input":
      return node.label ? countText(node.label) : 0;
    default:
      return 0; // effects・show（中身は変数なので数えない）
  }
}

/**
 * 分岐全体の文字数。条件で出し分ける行は、どちらも数える（原稿の分量）
 *   body: 場面の本文 / choices: 選択肢の表示文 / scenes: 場面ごとの本文
 */
export function countStory(story: BranchStory) {
  const scenes: [string, number][] = [];
  let body = 0;
  let choices = 0;
  for (const [id, scene] of Object.entries(story.scenes)) {
    const n = scene.nodes.reduce((sum, node) => sum + nodeChars(node), 0);
    scenes.push([id, n]);
    body += n;
    choices += scene.choices.reduce((sum, c) => sum + countText(c.label), 0);
  }
  return { body, choices, total: body + choices, scenes };
}

/** 実際に表示された分の文字数（今たどった道筋で読んだ量） */
export function countView(view: SceneViewItem[]) {
  return view.reduce((sum, { node }) => sum + nodeChars(node), 0);
}

/** 一覧の抜粋用。最初の場面で、最初に読者に見える文章だけを素の文字列で返す */
export function branchLeadText(source?: string) {
  const story = parseBranch(source);
  const first = story.scenes[story.start];
  if (!first) return "";
  const parts: string[] = [];
  for (const { node } of runScene(first, {}).view) {
    if (node.kind === "text" || node.kind === "quote") parts.push(...node.lines.map((l) => plain(l.text)));
    else if (node.kind === "heading") parts.push(plain(node.text));
    else if (node.kind === "list") parts.push(...node.items.map((l) => plain(l.text)));
  }
  return parts.join(" ").replace(/\s+/g, " ").trim();
}

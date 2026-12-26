"use client";

import { createContext, Fragment, useContext, useEffect, useId, useMemo, useRef, useState } from "react";
import type { ReactNode } from "react";
import {
  advance,
  choiceState,
  CLOSE,
  collectInputs,
  countStory,
  countText,
  countView,
  firstPath,
  isWindow,
  liveVars,
  MAX_STEPS,
  picksOf,
  replay,
  retreat,
  runScene,
} from "@/lib/branch";
import type {
  BranchAction,
  BranchChoice,
  BranchLine,
  BranchNode,
  BranchStep,
  BranchStory as Story,
  SceneViewItem,
} from "@/lib/branch";
import { evalAll, formatValue, INPUT_MAX, isList, truthy, valueOf } from "@/lib/branchLogic";
import type { ValueType, Vars } from "@/lib/branchLogic";
import { parseInline } from "@/lib/branchInline";
import type { InlineNode } from "@/lib/branchInline";
import { clearPicks, loadPicks, savePicks, SAVE_DAYS, sweepExpired } from "@/lib/branchSave";

/**
 * 読者の選択で展開が変わる文章。
 *
 * 選ぶたびに前の場面は消さず、選んだ選択肢を小さく残して下に続けていく。
 * 読み終えたあとに、自分がたどった道筋をそのまま読み返せるようにするため。
 *
 * フラグは「場面に入ったときの値」を1歩ごとに覚えておく。
 * 戻るときはその歩を捨てるだけで、フラグも選ぶ前の状態に戻る。
 *
 * 「@」で始まる場面はウィンドウとして本文の上に開く。ウィンドウで変数を変えた操作は
 * いまの歩（step.actions）に記録し、選択肢の判定にだけ使う（本文の文章は書き換えない）。
 *
 * saveKey があるとき（[save] を書いた分岐を公開ページで開いたとき）は、
 * 選ぶたびに読者のブラウザへ記録し、次に開いたときは黙って続きを表示する。
 */

/** {=名前} を表示するときに使う、その時点のフラグ */
const VarsContext = createContext<Vars>({});
/** 変数の種類（まだ設定されていないリストを「なし」と表示するため） */
const TypesContext = createContext<Record<string, ValueType>>({});

type InputNode = Extract<BranchNode, { kind: "input" }>;
type ShowNode = Extract<BranchNode, { kind: "show" }>;

export function BranchStory({
  story,
  debug = false,
  saveKey,
}: {
  story: Story;
  debug?: boolean;
  /** 途中保存の記録名。なければ保存しない */
  saveKey?: string;
}) {
  const [path, setPath] = useState<BranchStep[]>(() => firstPath(story));
  /** いまの場面の入力欄に、読者が打ち込んでいる途中の値 */
  const [drafts, setDrafts] = useState<Record<string, string>>({});
  /** 開いているウィンドウ（@で始まる場面の名前） */
  const [win, setWin] = useState<string | null>(null);
  const lastRef = useRef<HTMLDivElement>(null);
  /** 読者が選んだ・戻ったときだけ、読み上げの位置を移す（続きを復元したときは動かさない） */
  const moved = useRef(false);
  /** 「戻る」「最初から」のときだけ、行き先が画面の外なら見えるところまで動かす */
  const reveal = useRef(false);

  // 歩ごとに「表示するもの」「場面を出るときのフラグ」「ウィンドウを使った分まで反映したフラグ」を計算する
  const runs = useMemo(
    () =>
      path.map((step) => {
        const scene = story.scenes[step.scene];
        if (!scene) return null;
        const r = runScene(scene, step.enter);
        return { scene, ...r, live: liveVars(story, step, r.after) };
      }),
    [path, story]
  );
  const current = runs[runs.length - 1];

  // 保存しておいた続きを復元する。
  // サーバーで作るページは最初の場面の状態なので、表示されたあとにブラウザ側で差し替える
  useEffect(() => {
    if (!saveKey) return;
    sweepExpired();
    const saved = loadPicks(saveKey, story.start);
    if (!saved || (!saved.picks.length && !saved.pending.length)) return;
    const restored = replay(story, saved.picks, saved.pending);
    // 台本が直されて途中までしか選び直せなかったら、記録もそこまでに縮める
    const pending = restored[restored.length - 1].actions ?? [];
    if (restored.length - 1 !== saved.picks.length || pending.length !== saved.pending.length) {
      savePicks(saveKey, story.start, picksOf(restored), pending);
    }
    if (restored.length > 1 || pending.length) setPath(restored);
  }, [saveKey, story]);

  // 新しい場面が出たら、読み上げとキーボード操作の位置をそこへ移す。
  // 読んでいたところを見失わないように、選択肢を選んだときは画面をスクロールしない
  useEffect(() => {
    if (!moved.current) return;
    moved.current = false;
    const el = lastRef.current;
    if (!el) return;
    el.focus({ preventScroll: true });
    if (!reveal.current) return;
    reveal.current = false;
    // 場面が消えてページが縮むので、戻った先の選択肢が画面外になることがある
    const target = el.querySelector(".branch-choices") ?? el;
    const reduce = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
    target.scrollIntoView({ behavior: reduce ? "auto" : "smooth", block: "nearest" });
  }, [path.length]);

  const persist = (next: BranchStep[]) => {
    if (saveKey) savePicks(saveKey, story.start, picksOf(next), next[next.length - 1].actions ?? []);
  };

  const go = (next: BranchStep[], nextDrafts: Record<string, string> = {}) => {
    if (next === path) return;
    moved.current = true;
    setPath(next);
    setDrafts(nextDrafts);
    setWin(null);
    persist(next);
  };

  /** ウィンドウでの操作を、いまの歩に記録する（物語は進めない） */
  const act = (action: BranchAction) => {
    const last = path[path.length - 1];
    const next = [...path.slice(0, -1), { ...last, actions: [...(last.actions ?? []), action] }];
    setPath(next);
    persist(next);
  };

  /** ウィンドウを開く・切り替える・閉じる選択肢（変数を変えるものだけ記録する） */
  const windowChoice = (from: string, choice: BranchChoice) => {
    if (choice.effects.length) act({ t: "choice", scene: from, label: choice.label, target: choice.target });
    setWin(choice.target === CLOSE ? null : choice.target);
  };

  const choose = (choice: BranchChoice, view: SceneViewItem[], leaving: Vars) => {
    if (isWindow(choice.target)) return windowChoice(path[path.length - 1].scene, choice);
    go(advance(path, choice, leaving, collectInputs(view, drafts, leaving)));
  };
  // 戻ったときは、その場面で入力していた値を入力欄に戻しておく
  const back = () => {
    reveal.current = true;
    go(retreat(path), path[path.length - 2]?.inputs ?? {});
  };
  const restart = () => {
    if (saveKey) clearPicks(saveKey);
    reveal.current = path.length > 1;
    go(firstPath(story));
  };

  const discard = (name: string, item: string) => act({ t: "discard", name, item });
  const hasWindow = (item: string) => Boolean(story.scenes["@" + item]?.window);

  return (
    <TypesContext.Provider value={story.types}>
      <section className="branch" aria-label="選んで読み進める文章">
        {path.map((step, i) => {
          const run = runs[i];
          if (!run) return null;

          const isLast = i === path.length - 1;
          const vars = run.live;

          // 行き先の壊れた選択肢は読者には出さない（下書きプレビューで警告する）
          const choices = run.scene.choices
            .filter((c) => story.scenes[c.target])
            .map((c) => ({ choice: c, ...choiceState(c, vars) }))
            .filter((c) => c.state !== "hidden");
          const forward = choices.filter((c) => !isWindow(c.choice.target));

          // ウィンドウを開く選択肢しか残っていなければ、物語としては結末
          const isEnding = forward.length === 0 || path.length >= MAX_STEPS;
          // 選択肢はあるのに、すべて押せない（書き手の想定外で行き詰まった）
          const isStuck = !isEnding && forward.every((c) => c.state === "locked");
          const shown = path.length >= MAX_STEPS ? [] : choices;

          const menus = isLast
            ? [...story.menus, ...run.scene.menus].filter(
                (m) => story.scenes[m.target]?.window && evalAll(m.cond, vars)
              )
            : [];

          return (
            <div
              key={i}
              className="branch-scene"
              ref={isLast ? lastRef : undefined}
              tabIndex={isLast ? -1 : undefined}
            >
              {run.view.map((item, j) => {
                if (item.node.kind === "input") {
                  const node = item.node;
                  return (
                    <InputField
                      key={j}
                      node={node}
                      live={isLast && !isEnding}
                      value={
                        isLast
                          ? drafts[node.name] ?? ""
                          : step.inputs?.[node.name] ?? stringOf(valueOf(run.after, node.name))
                      }
                      onChange={(v) => setDrafts((d) => ({ ...d, [node.name]: v }))}
                    />
                  );
                }
                if (item.node.kind === "show") {
                  // 一覧は操作できる部品なので、いまの場面ではウィンドウでの操作も反映した値で出す
                  return (
                    <ShowList
                      key={j}
                      node={item.node}
                      vars={isLast ? vars : item.vars}
                      live={isLast}
                      hasWindow={hasWindow}
                      onOpen={setWin}
                      onDiscard={discard}
                    />
                  );
                }
                return <SceneItem key={j} item={item} />;
              })}

              {/* 通り過ぎた場面には、選んだものだけを残す */}
              {!isLast && step.chosen && (
                <p className="branch-trail">
                  <Triangle />
                  <span>
                    <span className="sr-only">選んだもの：</span>
                    <VarsContext.Provider value={vars}>
                      <Inline text={splitTime(step.chosen).text} links={false} />
                    </VarsContext.Provider>
                  </span>
                </p>
              )}

              {isLast && shown.length > 0 && (
                <VarsContext.Provider value={vars}>
                  <ChoiceList choices={shown} onChoose={(c) => choose(c, run.view, vars)} />
                </VarsContext.Provider>
              )}

              {menus.length > 0 && (
                <div className="branch-menus" role="group" aria-label="いつでも開けるもの">
                  {menus.map((m) => (
                    <button key={m.target + m.label} type="button" onClick={() => setWin(m.target)}>
                      {m.label}
                    </button>
                  ))}
                </div>
              )}

              {isLast && (isEnding || isStuck) && (
                <div className="branch-end">
                  {/* 画面には出さず、読み上げのときだけ結末だと伝える */}
                  {isEnding && <p className="sr-only">おわり</p>}
                  <div className="branch-end-actions">
                    <button type="button" onClick={restart}>
                      最初から読む
                    </button>
                    {path.length > 1 && (
                      <button type="button" onClick={back}>
                        ひとつ前に戻る
                      </button>
                    )}
                  </div>
                </div>
              )}

              {isLast && !isEnding && !isStuck && path.length > 1 && (
                <button type="button" className="branch-back" onClick={back}>
                  ひとつ前に戻る
                </button>
              )}

              {isLast && debug && (
                <FlagPanel
                  story={story}
                  scene={run.scene.id}
                  vars={vars}
                  // この道筋で実際に表示された本文と、選んだ選択肢の文字数
                  read={runs.reduce(
                    (sum, r, k) =>
                      sum + (r ? countView(r.view) : 0) + (path[k].chosen ? countText(path[k].chosen!) : 0),
                    0
                  )}
                />
              )}
            </div>
          );
        })}

        {win && current && story.scenes[win]?.window && (
          <BranchWindow
            key={win}
            story={story}
            id={win}
            vars={current.live}
            hasWindow={hasWindow}
            onChoose={(c) => windowChoice(win, c)}
            onOpen={setWin}
            onDiscard={discard}
            onClose={() => setWin(null)}
          />
        )}
      </section>
    </TypesContext.Provider>
  );
}

/* --------------------------------------------------------------------------
   選択肢の並び（本文の場面とウィンドウで共通）
   -------------------------------------------------------------------------- */

type ShownChoice = { choice: BranchChoice } & ReturnType<typeof choiceState>;

function ChoiceList({ choices, onChoose }: { choices: ShownChoice[]; onChoose: (c: BranchChoice) => void }) {
  return (
    <ul className="branch-choices" aria-label="選択肢">
      {choices.map(({ choice, ...state }, k) => {
        const locked = state.state !== "open";
        const { text, time } = splitTime(choice.label);
        return (
          <li key={k}>
            <button
              type="button"
              className={locked ? "is-locked" : undefined}
              disabled={locked}
              onClick={() => onChoose(choice)}
            >
              <Triangle outline={locked} />
              <span className="branch-choice-label">
                {/* ボタンの中にリンクは置けないので、リンクは文字だけにする */}
                <Inline text={text} links={false} />
                {state.state === "locked" && state.message && (
                  <span className="branch-lock-reason">
                    <Inline text={state.message} links={false} />
                  </span>
                )}
              </span>
              {time && <span className="branch-choice-time">{time}</span>}
            </button>
          </li>
        );
      })}
    </ul>
  );
}

/**
 * 選択肢の末尾に書いた所要時間「(30分)」「（所要時間1時間30分）」は、右端に分けて出す。
 * 通り過ぎた場面に残す文では省く
 */
function splitTime(label: string): { text: string; time?: string } {
  const m = label.match(/^(.*?\S)\s*[（(]\s*(?:所要時間)?\s*((?:\d+(?:\.\d+)?時間半?)?(?:\d+分)?)\s*[）)]$/);
  return m && m[2] ? { text: m[1], time: m[2] } : { text: label };
}

/** 選択肢の頭に置く三角。「▶」の文字は iPhone で絵文字に変わるので、図形で描く */
function Triangle({ outline = false }: { outline?: boolean }) {
  return (
    <svg className="branch-mark" viewBox="0 0 10 12" aria-hidden="true">
      <path
        d="M0.5 2.3Q0.5 0.5 2.04 1.44L7.96 5.06Q9.5 6 7.96 6.94L2.04 10.56Q0.5 11.5 0.5 9.7Z"
        {...(outline ? { fill: "none", stroke: "currentColor", strokeWidth: 1.1 } : { fill: "currentColor" })}
      />
    </svg>
  );
}

/* --------------------------------------------------------------------------
   ウィンドウ
   本文の上に重ねて開く（<dialog> を使うので、Esc で閉じられ、開いている間は後ろを操作できない）
   -------------------------------------------------------------------------- */

function BranchWindow({
  story,
  id,
  vars,
  hasWindow,
  onChoose,
  onOpen,
  onDiscard,
  onClose,
}: {
  story: Story;
  id: string;
  vars: Vars;
  hasWindow: (item: string) => boolean;
  onChoose: (c: BranchChoice) => void;
  onOpen: (id: string) => void;
  onDiscard: (name: string, item: string) => void;
  onClose: () => void;
}) {
  const ref = useRef<HTMLDialogElement>(null);
  const titleId = useId();
  const scene = story.scenes[id];
  // ウィンドウの中身は、いまの値で毎回作り直す（本文の文章と違い、開くたびに最新の状態を見せる）
  const { view } = runScene(scene, vars);
  const choices = scene.choices
    .filter((c) => c.target === CLOSE || story.scenes[c.target]?.window)
    .map((c) => ({ choice: c, ...choiceState(c, vars) }))
    .filter((c) => c.state !== "hidden");

  useEffect(() => {
    const d = ref.current;
    if (d && !d.open) d.showModal();
    return () => d?.close();
  }, []);

  return (
    <dialog
      ref={ref}
      className="branch-window"
      aria-labelledby={titleId}
      onCancel={(e) => {
        e.preventDefault();
        onClose();
      }}
      onClick={(e) => {
        // 枠の外（暗くなった部分）を押したら閉じる
        if (e.target === e.currentTarget) onClose();
      }}
    >
      <div className="branch-window-inner prose">
        <div className="branch-window-head">
          <p id={titleId} className="branch-window-title">
            {id.slice(1)}
          </p>
          <button type="button" className="branch-window-close" onClick={onClose} aria-label="閉じる">
            ×
          </button>
        </div>
        <VarsContext.Provider value={vars}>
          {view.map((item, j) =>
            item.node.kind === "show" ? (
              <ShowList
                key={j}
                node={item.node}
                vars={vars}
                live
                hasWindow={hasWindow}
                onOpen={onOpen}
                onDiscard={onDiscard}
              />
            ) : item.node.kind === "input" ? null : (
              <SceneItem key={j} item={item} />
            )
          )}
          {choices.length > 0 && <ChoiceList choices={choices} onChoose={onChoose} />}
        </VarsContext.Provider>
      </div>
    </dialog>
  );
}

/* --------------------------------------------------------------------------
   リストの一覧（[show 持ち物 "捨てる"]）
   品名と同じ名前のウィンドウ（@回復薬 など）があれば、品名から開ける
   -------------------------------------------------------------------------- */

function ShowList({
  node,
  vars,
  live,
  hasWindow,
  onOpen,
  onDiscard,
}: {
  node: ShowNode;
  vars: Vars;
  live: boolean;
  hasWindow: (item: string) => boolean;
  onOpen: (id: string) => void;
  onDiscard: (name: string, item: string) => void;
}) {
  const v = valueOf(vars, node.name);
  const list = isList(v) ? v.list : [];
  if (!list.length) return <p className="branch-show-empty">なし</p>;

  return (
    <ul className="branch-show">
      {list.map(([item, n]) => (
        <li key={item}>
          {live && hasWindow(item) ? (
            <button type="button" className="branch-show-item" onClick={() => onOpen("@" + item)}>
              {item}
            </button>
          ) : (
            <span className="branch-show-name">{item}</span>
          )}
          {n > 1 && <span className="branch-show-count">×{n}</span>}
          {live && node.discard && (
            <button type="button" className="branch-show-discard" onClick={() => onDiscard(node.name, item)}>
              {node.discard}
            </button>
          )}
        </li>
      ))}
    </ul>
  );
}

function stringOf(v: unknown) {
  return typeof v === "string" ? v : "";
}

/* --------------------------------------------------------------------------
   読者の入力欄
   通り過ぎた場面では、入力した値を文字として残す
   -------------------------------------------------------------------------- */

function InputField({
  node,
  live,
  value,
  onChange,
}: {
  node: InputNode;
  live: boolean;
  value: string;
  onChange: (v: string) => void;
}) {
  const id = useId();
  const label = node.label ?? "入力してください";

  if (!live) {
    return (
      <p className="branch-input-done">
        <span className="branch-input-label">
          {label}
          {/* 「あなたの名前は？」のように記号で終わる質問には「：」を足さない */}
          {/[？?：:]$/.test(label) ? " " : "："}
        </span>
        <span className="branch-input-value">{value || node.fallback || "（空欄）"}</span>
      </p>
    );
  }

  return (
    <div className="branch-input">
      <label htmlFor={id}>{label}</label>
      <input
        id={id}
        type="text"
        value={value}
        maxLength={INPUT_MAX}
        placeholder={node.fallback}
        autoComplete="off"
        enterKeyHint="done"
        onChange={(e) => onChange(e.target.value)}
      />
    </div>
  );
}

/* --------------------------------------------------------------------------
   下書きプレビューでだけ出す、フラグの状態
   -------------------------------------------------------------------------- */

function FlagPanel({
  story,
  scene,
  vars,
  read,
}: {
  story: Story;
  scene: string;
  vars: Vars;
  read: number;
}) {
  const { flags, types, save } = story;
  const count = useMemo(() => countStory(story), [story]);
  const n = (x: number) => x.toLocaleString("ja-JP");

  return (
    <details className="branch-debug" open>
      <summary>分岐の状態（プレビューでだけ表示されます）</summary>
      <p className="branch-debug-scene">いまの場面：{scene}</p>
      <p className="branch-debug-scene">
        この道筋で読んだ文字数：{n(read)}字（分岐全体は {n(count.total)}字）
      </p>
      {save && (
        <p className="branch-debug-scene">
          途中保存：あり（公開ページで、最後に選んでから{SAVE_DAYS}日間。プレビューでは保存しません）
        </p>
      )}
      {flags.length > 0 && (
        <dl>
          {flags.map((name) => {
            const v = valueOf(vars, name);
            const shown = formatValue(v, types[name]);
            return (
              <div key={name} className={truthy(v) ? "is-on" : undefined}>
                <dt>{name}</dt>
                <dd>{typeof v === "string" || types[name] === "string" ? `「${shown}」` : shown}</dd>
              </div>
            );
          })}
        </dl>
      )}
      <details className="branch-debug-scenes">
        <summary>場面ごとの文字数</summary>
        <dl>
          {count.scenes.map(([id, chars]) => (
            <div key={id} className={id === scene ? "is-on" : undefined}>
              <dt>{id}</dt>
              <dd>{n(chars)}字</dd>
            </div>
          ))}
        </dl>
      </details>
    </details>
  );
}

/* --------------------------------------------------------------------------
   場面の中身
   -------------------------------------------------------------------------- */

function SceneItem({ item }: { item: SceneViewItem }) {
  return (
    <VarsContext.Provider value={item.vars}>
      <SceneNode node={item.node} />
    </VarsContext.Provider>
  );
}

function SceneNode({ node }: { node: SceneViewItem["node"] }) {
  switch (node.kind) {
    case "text":
      return (
        <p className="branch-text">
          <Lines lines={node.lines} />
        </p>
      );

    case "quote":
      return (
        <blockquote>
          <p>
            <Lines lines={node.lines} />
          </p>
        </blockquote>
      );

    case "heading": {
      const Tag = node.level === 2 ? "h2" : "h3";
      return (
        <Tag>
          <Inline text={node.text} />
        </Tag>
      );
    }

    case "hr":
      return <hr />;

    case "list": {
      const Tag = node.ordered ? "ol" : "ul";
      return (
        <Tag>
          {node.items.map((item, k) => (
            <li key={k}>
              <LineText line={item} />
            </li>
          ))}
        </Tag>
      );
    }

    case "image":
      return (
        <figure>
          {/* microCMS 以外の画像も貼れるよう、Next.js の Image ではなく img を使う */}
          {/* eslint-disable-next-line @next/next/no-img-element */}
          <img src={node.src} alt={node.alt} loading="lazy" decoding="async" />
          {node.caption && (
            <figcaption>
              <Inline text={node.caption} />
            </figcaption>
          )}
        </figure>
      );

    case "input":
    case "show":
      // 入力欄と一覧は、いまの場面かどうかで出し方が変わるので、別の部品で表示する
      return null;
  }
}

/** 改行をそのまま改行として出す */
function Lines({ lines }: { lines: BranchLine[] }) {
  return (
    <>
      {lines.map((line, k) => (
        <Fragment key={k}>
          {k > 0 && <br />}
          <LineText line={line} />
        </Fragment>
      ))}
    </>
  );
}

/** 1行分の文。行末の [set …] で値が変わることがあるので、{=…} はその行の時点の値で出す */
function LineText({ line }: { line: BranchLine }) {
  const text = <Inline text={line.text} />;
  return line.vars ? <VarsContext.Provider value={line.vars}>{text}</VarsContext.Provider> : text;
}

/* --------------------------------------------------------------------------
   文中の記号
   -------------------------------------------------------------------------- */

const SIZE_CLASS = {
  xs: "text-xs",
  s: "text-s",
  l: "text-l",
  xl: "text-xl",
  xxl: "text-xxl",
} as const;

function Inline({ text, links = true }: { text: string; links?: boolean }) {
  const vars = useContext(VarsContext);
  const types = useContext(TypesContext);
  return <>{renderInline(parseInline(text).nodes, links, vars, types)}</>;
}

function renderInline(
  nodes: InlineNode[],
  links: boolean,
  vars: Vars,
  types: Record<string, ValueType>
): ReactNode[] {
  return nodes.map((n, k) => {
    switch (n.t) {
      case "text":
        return <Fragment key={k}>{n.v}</Fragment>;
      case "var":
        // 数は 1,000 のように桁を区切り、リストは「鍵、回復薬×3」のようにつなぐ。
        // 読者が入力した文字列も、React が必ずエスケープするのでそのまま出してよい
        return <Fragment key={k}>{formatValue(valueOf(vars, n.name), types[n.name])}</Fragment>;
      case "strong":
        return <strong key={k}>{renderInline(n.c, links, vars, types)}</strong>;
      case "em":
        return <em key={k}>{renderInline(n.c, links, vars, types)}</em>;
      case "size":
        return (
          <span key={k} className={SIZE_CLASS[n.size]}>
            {renderInline(n.c, links, vars, types)}
          </span>
        );
      case "link": {
        if (!links) return <Fragment key={k}>{renderInline(n.c, links, vars, types)}</Fragment>;
        const external = /^https?:\/\//i.test(n.href);
        return (
          <a
            key={k}
            href={n.href}
            {...(external ? { target: "_blank", rel: "noopener noreferrer" } : {})}
          >
            {renderInline(n.c, links, vars, types)}
          </a>
        );
      }
    }
  });
}

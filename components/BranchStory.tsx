"use client";

import { createContext, Fragment, useContext, useEffect, useId, useMemo, useRef, useState } from "react";
import type { ReactNode } from "react";
import {
  advance,
  choiceState,
  collectInputs,
  firstPath,
  MAX_STEPS,
  picksOf,
  replay,
  retreat,
  runScene,
} from "@/lib/branch";
import type { BranchChoice, BranchLine, BranchNode, BranchStep, BranchStory as Story, SceneViewItem } from "@/lib/branch";
import { formatValue, INPUT_MAX, truthy, valueOf } from "@/lib/branchLogic";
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
 * saveKey があるとき（[save] を書いた分岐を公開ページで開いたとき）は、
 * 選ぶたびに読者のブラウザへ記録し、次に開いたときは黙って続きを表示する。
 */

/** {=名前} を表示するときに使う、その時点のフラグ */
const VarsContext = createContext<Vars>({});
/** 変数の種類（まだ設定されていないリストを「なし」と表示するため） */
const TypesContext = createContext<Record<string, ValueType>>({});

type InputNode = Extract<BranchNode, { kind: "input" }>;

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
  const lastRef = useRef<HTMLDivElement>(null);
  /** 読者が選んだ・戻ったときだけ、新しい場面へ視線を移す（続きを復元したときは動かさない） */
  const moved = useRef(false);

  // 歩ごとに「表示するもの」と「場面を出るときのフラグ」を計算する
  const runs = useMemo(
    () =>
      path.map((step) => {
        const scene = story.scenes[step.scene];
        return scene ? { scene, ...runScene(scene, step.enter) } : null;
      }),
    [path, story]
  );

  // 保存しておいた続きを復元する。
  // サーバーで作るページは最初の場面の状態なので、表示されたあとにブラウザ側で差し替える
  useEffect(() => {
    if (!saveKey) return;
    sweepExpired();
    const picks = loadPicks(saveKey, story.start);
    if (!picks?.length) return;
    const restored = replay(story, picks);
    // 台本が直されて途中までしか選び直せなかったら、記録もそこまでに縮める
    if (restored.length - 1 !== picks.length) savePicks(saveKey, story.start, picksOf(restored));
    if (restored.length > 1) setPath(restored);
  }, [saveKey, story]);

  // 新しい場面が出たら、そこへ視線と読み上げの位置を移す
  useEffect(() => {
    if (!moved.current) return;
    moved.current = false;
    const el = lastRef.current;
    if (!el) return;
    const reduce = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
    el.scrollIntoView({ behavior: reduce ? "auto" : "smooth", block: "nearest" });
    el.focus({ preventScroll: true });
  }, [path]);

  const go = (next: BranchStep[], nextDrafts: Record<string, string> = {}) => {
    if (next === path) return;
    moved.current = true;
    setPath(next);
    setDrafts(nextDrafts);
    if (saveKey) savePicks(saveKey, story.start, picksOf(next));
  };

  const choose = (choice: BranchChoice, view: SceneViewItem[], leaving: Vars) =>
    go(advance(path, choice, leaving, collectInputs(view, drafts, leaving)));
  // 戻ったときは、その場面で入力していた値を入力欄に戻しておく
  const back = () => go(retreat(path), path[path.length - 2]?.inputs ?? {});
  const restart = () => {
    if (saveKey) clearPicks(saveKey);
    go(firstPath(story));
  };

  return (
    <TypesContext.Provider value={story.types}>
      <section className="branch" aria-label="選んで読み進める文章">
        {path.map((step, i) => {
          const run = runs[i];
          if (!run) return null;

          const isLast = i === path.length - 1;

          // 行き先の壊れた選択肢は読者には出さない（下書きプレビューで警告する）
          const choices = run.scene.choices
            .filter((c) => story.scenes[c.target])
            .map((c) => ({ choice: c, ...choiceState(c, run.after) }))
            .filter((c) => c.state !== "hidden");

          const isEnding = choices.length === 0 || path.length >= MAX_STEPS;
          // 選択肢はあるのに、すべて押せない（書き手の想定外で行き詰まった）
          const isStuck = !isEnding && choices.every((c) => c.state === "locked");

          return (
            <div
              key={i}
              className="branch-scene"
              ref={isLast ? lastRef : undefined}
              tabIndex={isLast ? -1 : undefined}
            >
              {run.view.map((item, j) =>
                item.node.kind === "input" ? (
                  <InputField
                    key={j}
                    node={item.node}
                    live={isLast && !isEnding}
                    value={
                      isLast
                        ? drafts[item.node.name] ?? ""
                        : step.inputs?.[item.node.name] ?? stringOf(valueOf(run.after, item.node.name))
                    }
                    onChange={(v) => setDrafts((d) => ({ ...d, [(item.node as InputNode).name]: v }))}
                  />
                ) : (
                  <SceneItem key={j} item={item} />
                )
              )}

              {/* 通り過ぎた場面には、選んだものだけを残す */}
              {!isLast && step.chosen && (
                <p className="branch-trail">
                  <span className="sr-only">選んだもの：</span>
                  <VarsContext.Provider value={run.after}>
                    <Inline text={step.chosen} links={false} />
                  </VarsContext.Provider>
                </p>
              )}

              {isLast && !isEnding && (
                <VarsContext.Provider value={run.after}>
                  <ul className="branch-choices" aria-label="選択肢">
                    {choices.map(({ choice, ...state }, k) => (
                      <li key={k}>
                        {state.state === "open" ? (
                          <button type="button" onClick={() => choose(choice, run.view, run.after)}>
                            {/* ボタンの中にリンクは置けないので、リンクは文字だけにする */}
                            <Inline text={choice.label} links={false} />
                          </button>
                        ) : (
                          <button type="button" className="is-locked" disabled>
                            <Inline text={choice.label} links={false} />
                            {state.state === "locked" && state.message && (
                              <span className="branch-lock-reason">
                                <Inline text={state.message} links={false} />
                              </span>
                            )}
                          </button>
                        )}
                      </li>
                    ))}
                  </ul>
                </VarsContext.Provider>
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

              {isLast && debug && (story.flags.length > 0 || story.save) && (
                <FlagPanel
                  scene={run.scene.id}
                  flags={story.flags}
                  types={story.types}
                  vars={run.after}
                  save={story.save}
                />
              )}
            </div>
          );
        })}
      </section>
    </TypesContext.Provider>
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
  scene,
  flags,
  types,
  vars,
  save,
}: {
  scene: string;
  flags: string[];
  types: Record<string, ValueType>;
  vars: Vars;
  save: boolean;
}) {
  return (
    <details className="branch-debug" open>
      <summary>分岐の状態（プレビューでだけ表示されます）</summary>
      <p className="branch-debug-scene">いまの場面：{scene}</p>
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
      // 入力欄は InputField で表示する（いまの場面かどうかで出し方が変わるため）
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

import type { BranchAction, BranchPick } from "./branch";

/* --------------------------------------------------------------------------
   分岐の途中保存

   読者のブラウザ（localStorage）に、選んできた選択肢の目印だけを記録する
   （入力欄がある場面では読者が入力した値も、ウィンドウを使った場面ではその操作も）。
   サーバーには何も送らない。

   - [save] を書いた分岐だけが対象（lib/branch.ts）
   - 最後に選んでから SAVE_DAYS 日たった記録は捨てる
   - シークレットモードなどで保存できないブラウザでは、何もしない（エラーにしない）
   -------------------------------------------------------------------------- */

/** 記録を残しておく日数 */
export const SAVE_DAYS = 14;

const PREFIX = "nomimonodo:branch:";
const VERSION = 1;
const MAX_AGE = SAVE_DAYS * 24 * 60 * 60 * 1000;

type SaveRecord = {
  v: typeof VERSION;
  /** 保存したときの最初の場面。記事の中で分岐の順番を入れ替えたときに、別の分岐の記録を読まないように */
  start: string;
  savedAt: number;
  picks: BranchPick[];
  /** いまの場面（まだ選んでいない場面）で、ウィンドウを使った操作 */
  pending?: BranchAction[];
};

export type SavedProgress = { picks: BranchPick[]; pending: BranchAction[] };

function storage(): Storage | null {
  try {
    return typeof window === "undefined" ? null : window.localStorage;
  } catch {
    // 保存を禁止している設定だと、触っただけで例外になるブラウザがある
    return null;
  }
}

function isRecord(x: unknown): x is SaveRecord {
  if (!x || typeof x !== "object") return false;
  const r = x as Record<string, unknown>;
  return (
    r.v === VERSION &&
    typeof r.start === "string" &&
    typeof r.savedAt === "number" &&
    Array.isArray(r.picks) &&
    r.picks.every(
      (p) =>
        p &&
        typeof p === "object" &&
        typeof (p as BranchPick).label === "string" &&
        typeof (p as BranchPick).target === "string" &&
        validInputs((p as BranchPick).inputs) &&
        validActions((p as BranchPick).actions)
    ) &&
    validActions(r.pending)
  );
}

/** ウィンドウでの操作（なければよい。あれば決まった形のものだけ） */
function validActions(x: unknown) {
  if (x === undefined) return true;
  if (!Array.isArray(x)) return false;
  return x.every((a) => {
    if (!a || typeof a !== "object") return false;
    const o = a as Record<string, unknown>;
    if (o.t === "discard") return typeof o.name === "string" && typeof o.item === "string";
    if (o.t === "choice") return typeof o.scene === "string" && typeof o.label === "string" && typeof o.target === "string";
    return false;
  });
}

/** 入力欄の値（なければよい。あれば 名前 → 文字列 の組だけ） */
function validInputs(x: unknown) {
  if (x === undefined) return true;
  if (!x || typeof x !== "object" || Array.isArray(x)) return false;
  return Object.values(x).every((v) => typeof v === "string");
}

function expired(record: SaveRecord, now: number) {
  // 未来の日時（端末の時計がずれていた）も、念のため期限切れとして扱う
  return now - record.savedAt > MAX_AGE || record.savedAt > now + MAX_AGE;
}

/** 記録を読む。なければ（期限切れ・壊れている・別の分岐のもの）null */
export function loadPicks(key: string, start: string): SavedProgress | null {
  const s = storage();
  if (!s) return null;
  try {
    const raw = s.getItem(PREFIX + key);
    if (!raw) return null;
    const record: unknown = JSON.parse(raw);
    if (!isRecord(record) || record.start !== start || expired(record, Date.now())) {
      s.removeItem(PREFIX + key);
      return null;
    }
    return { picks: record.picks, pending: record.pending ?? [] };
  } catch {
    return null;
  }
}

/** 記録する。選んだものもウィンドウの操作もなければ（最初の場面のまま）記録を消す */
export function savePicks(key: string, start: string, picks: BranchPick[], pending: BranchAction[] = []) {
  if (!picks.length && !pending.length) return clearPicks(key);
  const s = storage();
  if (!s) return;
  const record: SaveRecord = { v: VERSION, start, savedAt: Date.now(), picks };
  if (pending.length) record.pending = pending;
  try {
    s.setItem(PREFIX + key, JSON.stringify(record));
  } catch {
    // 容量いっぱいなど。保存できなくても読むのには困らないので、黙って諦める
  }
}

export function clearPicks(key: string) {
  try {
    storage()?.removeItem(PREFIX + key);
  } catch {
    /* 何もしない */
  }
}

/** ほかの記事の、期限切れの記録を掃除する（読者のブラウザに古い記録をためこまないように） */
export function sweepExpired() {
  const s = storage();
  if (!s) return;
  try {
    const now = Date.now();
    const stale: string[] = [];
    for (let i = 0; i < s.length; i++) {
      const k = s.key(i);
      if (!k?.startsWith(PREFIX)) continue;
      try {
        const record: unknown = JSON.parse(s.getItem(k) ?? "");
        if (!isRecord(record) || expired(record, now)) stale.push(k);
      } catch {
        stale.push(k);
      }
    }
    stale.forEach((k) => s.removeItem(k));
  } catch {
    /* 何もしない */
  }
}

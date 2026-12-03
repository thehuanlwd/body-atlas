// Loose_Part_Cap 淘汰选择（需求 19.1–19.3）。
// 依据 .kiro/specs/clocktower-lab-game/design.md 的「logic/loose-cap.js」一节。
// 纯 ES Module：不访问 DOM，不使用 Math.random，不依赖任何外部模块，不修改入参。

/**
 * 生成新 Loose_Part 之前，选出需要被移除的 Loose_Part。
 *
 * 需要移除的数量为 need = max(0, loose.length + incoming − cap)。
 * 选择顺序如下：
 * 1. 先取全部休眠（asleep 为 true）的 Loose_Part，按 spawnSeq 升序（从旧到新）排列；
 * 2. 休眠的数量不足 need 时，再从醒着的 Loose_Part 中按 spawnSeq 升序补足。
 * 返回前 need 个 Loose_Part 的 iid。incoming 大于 cap 时 need 可能超过候选数，此时返回全部候选。
 *
 * 返回的是新数组，入参数组与其中的对象都不会被修改。
 *
 * @param {ReadonlyArray<{iid: string, spawnSeq: number, asleep: boolean}>} loose 当前全部 Loose_Part
 * @param {number} incoming 待生成的 Loose_Part 数量
 * @param {number} cap Loose_Part_Cap
 * @returns {string[]} 需要移除的 Loose_Part 的 iid，按移除顺序排列
 */
export function selectEvictions(loose, incoming, cap) {
  const need = Math.max(0, loose.length + incoming - cap);
  if (need === 0) return [];

  const byAge = (a, b) => a.spawnSeq - b.spawnSeq;
  // filter 会产生新数组，sort 只作用于这份新数组，因此入参的顺序保持不变。
  const sleepers = loose.filter((p) => p.asleep).sort(byAge);
  const awake = loose.filter((p) => !p.asleep).sort(byAge);

  return [...sleepers, ...awake].slice(0, need).map((p) => p.iid);
}

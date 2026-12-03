// 标本罐（Specimen_Jars）的存入与取出（需求 15.1、15.2、15.6）。
// 纯 ES Module：不访问 DOM，不使用 Math.random，不修改入参。两个函数都返回新数组。
// 设计依据：.kiro/specs/clocktower-lab-game/design.md 的 logic/jars.js 章节。

/**
 * 把一个 Part_Instance 存入标本罐，存入顺序为追加在末尾。
 * 数量已达 capacity 时返回 ok = false，新数组的内容与 jars 相同。调用方据此把部件转回 Loose_Part。
 * @param {readonly object[]} jars 按存入顺序排列的 Jarred_Part
 * @param {object} inst 待存入的 Part_Instance
 * @param {number} capacity Jar_Capacity，非负整数
 * @returns {{ok: boolean, jars: object[]}} 新数组；ok 为 false 时内容与 jars 相同
 */
export function jarPut(jars, inst, capacity) {
  if (!Number.isInteger(capacity) || capacity < 0) {
    throw new RangeError(`jarPut: capacity must be a non-negative integer, got ${String(capacity)}`);
  }
  if (jars.length >= capacity) {
    return { ok: false, jars: jars.slice() };
  }
  return { ok: true, jars: [...jars, inst] };
}

/**
 * 按 iid 取出一个 Part_Instance。取出后，其余项保持原来的存入顺序。
 * 找不到时 inst 为 null，新数组的内容与 jars 相同。
 * @param {readonly object[]} jars 按存入顺序排列的 Jarred_Part
 * @param {string} iid 实例 ID
 * @returns {{inst: object|null, jars: object[]}} 被取出的实例（原对象引用）与新数组
 */
export function jarTake(jars, iid) {
  const idx = jars.findIndex((p) => p.iid === iid);
  if (idx < 0) {
    return { inst: null, jars: jars.slice() };
  }
  const next = jars.slice();
  next.splice(idx, 1);
  return { inst: jars[idx], jars: next };
}

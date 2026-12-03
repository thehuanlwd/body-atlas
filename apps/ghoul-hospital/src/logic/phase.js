// Game_Phase 状态机：阶段列表、转换表与转换函数。
// 依据 .kiro/specs/clocktower-lab-game/design.md 的「游戏阶段状态机」一节。
// 本文件是纯 ES Module，不访问 DOM，不依赖任何外部模块。

/**
 * 全部阶段，顺序与设计文档一致。
 *
 * `loading` 与 `error` 是加载期的内部阶段，不属于需求文档中的 Game_Phase。
 * 资产与数据加载完成前处于 `loading`；加载失败时进入 `error`，且不进入 `board`（需求 1.5）。
 * 其余 7 个阶段即需求 3 定义的 Game_Phase。
 */
export const PHASES = Object.freeze([
  'loading',
  'error',
  'board',
  'arriving',
  'operating',
  'sewn',
  'activating',
  'evaluation',
  'fading',
]);

/**
 * 转换表，结构为 `{ [phase]: { [eventType]: nextPhase } }`。
 * 表中没有的 (phase, eventType) 组合不会发生转换，见 transition()。
 * 设计中 `error` 没有出边，是终止阶段。
 */
export const TRANSITIONS = Object.freeze({
  loading: Object.freeze({ LOADED: 'board', LOAD_FAILED: 'error' }),
  board: Object.freeze({ ACCEPT: 'arriving' }),
  arriving: Object.freeze({ ARRIVAL_DONE: 'operating' }),
  operating: Object.freeze({ ZIP_CLOSED: 'sewn', ECTO_EMPTY: 'fading' }),
  sewn: Object.freeze({ ZIP_OPENED: 'operating', SWITCH: 'activating' }),
  activating: Object.freeze({ ACTIVATION_DONE: 'evaluation' }),
  evaluation: Object.freeze({ BACK: 'board' }),
  fading: Object.freeze({ BACK: 'board' }),
});

/**
 * 操作锁定的阶段（需求 3.13）。
 * 处于这些阶段时，拉链、皮瓣、部件、Hanging_Body 与标本罐的操作被忽略。
 */
export const LOCKED_PHASES = new Set(['board', 'arriving', 'activating', 'evaluation', 'fading']);

const hasOwn = (obj, key) => Object.prototype.hasOwnProperty.call(obj, key);

/**
 * 计算一个事件发生后的阶段。
 * 转换表中存在 (phase, eventType) 时返回目标阶段，否则原样返回 phase（需求 3.10）。
 * 只查自有属性，因此 'constructor' 等原型属性名不会被当作阶段或事件。
 *
 * @param {string} phase 当前阶段，取值见 PHASES
 * @param {string} eventType 事件类型，例如 'ACCEPT'
 * @returns {string} 转换后的阶段
 */
export function transition(phase, eventType) {
  if (!hasOwn(TRANSITIONS, phase)) return phase;
  const row = TRANSITIONS[phase];
  if (!hasOwn(row, eventType)) return phase;
  return row[eventType];
}

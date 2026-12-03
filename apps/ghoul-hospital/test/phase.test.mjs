// Property 2：阶段状态机符合转换表。
// 对应 .kiro/specs/clocktower-lab-game/tasks.md 任务 3.5。
// 运行：node --test apps/ghoul-hospital/test/phase.test.mjs

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { PHASES, TRANSITIONS, LOCKED_PHASES, transition } from '../src/logic/phase.js';
import { forAll, g } from './pbt.mjs';

const RUNS = 200;

const hasOwn = (obj, key) => Object.prototype.hasOwnProperty.call(obj, key);

// 事件名取自转换表中出现过的全部事件，并加入若干非法名称。
// 'constructor' 与 '__proto__' 是原型链上的名字，用来检查 transition 只查自有属性。
const DEFINED_EVENTS = [...new Set(Object.values(TRANSITIONS).flatMap((row) => Object.keys(row)))].sort();
const ILLEGAL_EVENTS = ['NOPE', 'ACCEPT_X', 'constructor', '__proto__'];
const EVENTS = [...DEFINED_EVENTS, ...ILLEGAL_EVENTS];

/**
 * 按转换表手工计算一步：表中存在 (phase, ev) 则取目标阶段，否则保持原阶段。
 * `error` 等没有出边的阶段在 TRANSITIONS 中无对应行，需先判断行是否存在。
 */
function expectedStep(phase, ev) {
  if (!hasOwn(TRANSITIONS, phase)) return phase;
  return hasOwn(TRANSITIONS[phase], ev) ? TRANSITIONS[phase][ev] : phase;
}

test('Property 2: transition(phase, ev) 与转换表逐项一致，未定义组合保持原阶段', () => {
  forAll(
    g.record({ phase: g.pick(PHASES), ev: g.pick(EVENTS) }),
    ({ phase, ev }) => transition(phase, ev) === expectedStep(phase, ev),
    { runs: RUNS },
  );
});

test('Property 2（序列）: 任意事件序列的最终阶段与手工逐步应用转换表一致，且每步都属于 PHASES', () => {
  forAll(
    g.record({
      start: g.pick(PHASES),
      events: g.array(g.pick(EVENTS), { min: 1, max: 30 }),
    }),
    ({ start, events }) => {
      let actual = start;
      let manual = start;
      for (const ev of events) {
        actual = transition(actual, ev);
        manual = expectedStep(manual, ev);
        if (!PHASES.includes(actual)) return false;
      }
      return actual === manual;
    },
    { runs: RUNS },
  );
});

test('需求 3.2 / 3.3 / 3.7 / 3.10 / 23.2：指定的具体转换', () => {
  assert.equal(transition('board', 'ACCEPT'), 'arriving');
  assert.equal(transition('arriving', 'ARRIVAL_DONE'), 'operating');
  assert.equal(transition('activating', 'ACTIVATION_DONE'), 'evaluation');
  assert.equal(transition('evaluation', 'BACK'), 'board');
  assert.equal(transition('fading', 'BACK'), 'board');
  assert.equal(transition('operating', 'ZIP_CLOSED'), 'sewn');
  assert.equal(transition('sewn', 'ZIP_OPENED'), 'operating');
  assert.equal(transition('sewn', 'SWITCH'), 'activating');
  assert.equal(transition('operating', 'ECTO_EMPTY'), 'fading');
});

test('需求 3.13：LOCKED_PHASES 恰为 {board, arriving, activating, evaluation, fading}', () => {
  assert.deepEqual(
    [...LOCKED_PHASES].sort(),
    ['activating', 'arriving', 'board', 'evaluation', 'fading'],
  );
});

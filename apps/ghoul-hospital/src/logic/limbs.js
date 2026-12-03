// 四肢分组：肢体骨骼属于哪条肢体，用于"解开肌肉后才能抓取与放置"的判定。
// 纯 ES Module：不访问 DOM，不使用随机数。
// 躯干部件（头骨、颈椎、肩胛、胸廓、腰椎、骨盆与全部脏腑）不在任何肢体分组里，仍按 Body_Open 判定。

/** 肢体 ID → 该肢体的骨骼部件 ID。 */
export const LIMB_PARTS = Object.freeze({
  rArm: Object.freeze(['right_upper_arm_bone', 'right_forearm_bone', 'right_hand_bone']),
  lArm: Object.freeze(['left_upper_arm_bone', 'left_forearm_bone', 'left_hand_bone']),
  rLeg: Object.freeze(['right_thigh_bone', 'right_lower_leg_bone', 'right_foot_bone']),
  lLeg: Object.freeze(['left_thigh_bone', 'left_lower_leg_bone', 'left_foot_bone']),
});

export const LIMB_IDS = Object.freeze(Object.keys(LIMB_PARTS));

const PART_TO_LIMB = new Map();
for (const [limb, parts] of Object.entries(LIMB_PARTS)) {
  for (const id of parts) PART_TO_LIMB.set(id, limb);
}

/**
 * 部件所属的肢体 ID；躯干部件返回 null。
 * @param {string} partId
 * @returns {string|null}
 */
export function limbOf(partId) {
  return PART_TO_LIMB.get(partId) ?? null;
}

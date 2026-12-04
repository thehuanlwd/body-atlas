/**
 * Body Atlas SDK 演示页英文词典：键为页面中的中文原文，{0} 为变量占位。
 * 部位名称（骨骼、脏腑、肌群）与 SVG Studio 共用同一份词典。
 */
import { EN as STUDIO_EN } from '../../tools/svg-studio/i18n-en.js';

export const EN = {
  ...STUDIO_EN,
  // ── 页头 ──
  'Body Atlas · Web 游戏接入与 2D 参数化捏人演示': 'Body Atlas · Web SDK & 2D Parametric Body Shape Demo',
  'Body Atlas · Web SDK 与 2D 参数化捏人演示': 'Body Atlas · Web SDK & 2D Parametric Body Shape Demo',
  '按需加载分层 SVG 资产 · 60fps Blendshape 体型形变 · 六大解剖图层物理联动':
    'On-demand layered SVG assets · 60 fps blend-shape body morphing · six anatomical layers moving together',
  '内景': 'Atlas',
  '男体': 'Male', '女体': 'Female', '重置视角': 'Reset view',
  '打开 SVG Studio': 'Open SVG Studio',

  // ── 图层 ──
  '皮 (17)': 'Skin (17)', '肉 (23)': 'Muscle (23)', '骨 (18)': 'Skeleton (18)', '脏腑 (12)': 'Organs (12)',
  '七窍 (6)': 'Face (6)', '血槽': 'Vessels',
  '游戏轻量（皮+骨+血）': 'Game lite (skin + bone + vessels)', '脏腑检视': 'Organ view', '肌群检视': 'Muscle view', '全层叠加': 'All layers',
  '淡红': 'Light red', '深红': 'Dark red',

  // ── 体型调整 ──
  '体型调整（2D 捏人系统）': 'Body shape (2D character creator)',
  '重置': 'Reset',
  '标准基型': 'Standard', '清瘦修长': 'Slender', '娇小玲珑': 'Petite', '高挑长腿': 'Tall, long legs',
  '宽肩魁梧': 'Broad & burly', '丰腴珠圆': 'Curvy', '健美拉丝': 'Shredded',
  '身高（头身比）': 'Height (head-to-body ratio)', '娇小 6.5头': 'Petite 6.5 heads', '高挑 8.5头': 'Tall 8.5 heads',
  '胖瘦（体脂）': 'Weight (body fat)', '清瘦纤细': 'Lean & slim', '丰腴壮胖': 'Full & heavy',
  '肩宽': 'Shoulder width', '窄肩削肩': 'Narrow, sloped', '宽肩虎背': 'Broad, powerful',
  '胯宽 / 臀宽': 'Hip width', '窄胯': 'Narrow hips', '宽胯梨形': 'Wide, pear-shaped',
  '腿长比例': 'Leg proportion', '躯干偏长': 'Long torso', '三七长腿': 'Long legs',
  '肌量（强壮度 · 线条密度）': 'Muscle tone (strength · definition)', '柔和纤弱': 'Soft & delicate', '精壮硬朗': 'Lean & hard',

  // ── 事件与状态面板 ──
  '游戏事件监听（SDK → 游戏）': 'Game events (SDK → game)',
  '当前悬停': 'Hovered', '当前选中': 'Selected', '所属图层': 'Layer',
  '外部状态驱动测试（游戏 → SDK）': 'External state test (game → SDK)',
  '点击左侧任意部位后，测试用游戏自定义颜色/动画直接驱动该部位：': 'Click any part on the left, then drive it with game-defined colors and animations:',
  '恢复默认': 'Reset', '受损（琥珀）': 'Damaged (amber)', '危急（朱红脉冲）': 'Critical (red pulse)', '中毒（幽绿）': 'Poisoned (green)',
  '清空全部自定义状态': 'Clear all custom states',
  '当前已加载资产包（按需加载验证）': 'Loaded asset packs (on-demand loading check)',
  '加载中...': 'Loading...',
  '当前性别: {0}': 'Gender: {0}',
  '启用图层: [{0}]': 'Enabled layers: [{0}]',
  '捏人引擎: {0}': 'Morph engine: {0}',
  '已激活 (60fps Blendshape)': 'active (60 fps blend-shape)', '未加载': 'not loaded',
  '已请求文件 ({#0}):': 'Requested files ({0}):',
};

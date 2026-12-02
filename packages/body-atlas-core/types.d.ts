/**
 * @body-atlas/core — 游戏接入接口契约
 * 核心原则：零框架依赖、零伤情文案、按需加载图层、外部状态驱动、60fps 参数化体型调整、多实例隔离。
 */

export type Gender = 'male' | 'female';

export type LayerId =
  | 'skin'
  | 'flesh'
  | 'skeleton'
  | 'organs'
  | 'orifices'
  | 'blood';

export type InteractiveLayerId = Exclude<LayerId, 'blood'>;

export interface BodyMorphParams {
  /** 身高（头身比）：-1.0（娇小） ~ +1.0（高挑） */
  height?: number;
  /** 胖瘦（体脂）：-1.0（清瘦） ~ +1.0（丰腴/壮胖） */
  weight?: number;
  /** 肩宽：-1.0（窄肩） ~ +1.0（宽肩） */
  shoulder?: number;
  /** 胯宽/臀宽：-1.0（窄胯） ~ +1.0（宽胯） */
  hip?: number;
  /** 腿长比例：-1.0（躯干偏长） ~ +1.0（大长腿） */
  legRatio?: number;
  /** 肌量 / 强壮度：-1.0（柔和纤弱） ~ +1.0（精壮硬朗） */
  muscleTone?: number;
}

export interface PartVisualState {
  /** 直接覆盖填充色（例如游戏根据血量/中毒/灼烧计算的色值） */
  fill?: string;
  /** 直接覆盖描边色 */
  stroke?: string;
  /** 透明度 0~1 */
  opacity?: number;
  /** 附加到部位 SVG 节点上的自定义类名（便于游戏做闪烁/脉冲动效） */
  className?: string;
  /** 高亮置顶（骨骼自动升至血层上方，脏腑自动升至脏腑层顶层） */
  elevated?: boolean;
}

export interface PartEventPayload {
  layer: LayerId;
  partId: string;
  gender: Gender;
  clientX: number;
  clientY: number;
  nativeEvent: PointerEvent | MouseEvent;
}

export interface PartBounds {
  /** 屏幕视口坐标系（可直接用于定位悬浮 Tooltip 或伤害飘字） */
  x: number;
  y: number;
  width: number;
  height: number;
  cx: number;
  cy: number;
  /** SVG 内部逻辑坐标系边界框（受当前体型形变实时影响） */
  svgBox: { x: number; y: number; width: number; height: number } | null;
}

export interface BodyAtlasOptions {
  /** 资产包根路径（指向 packages/body-atlas-assets/ 或静态资源目录） */
  assetBaseUrl: string;
  /** 初始性别 */
  gender: Gender;
  /** 按需启用的图层子集；未列出的图层不请求数据、不创建 DOM */
  layers: LayerId[];
  /** 是否开启部位点击/悬停交互（默认 true） */
  interactive?: boolean;
  /** 是否开启画布缩放与拖拽（游戏角色面板通常设为 false） */
  zoomable?: boolean;
  /** 是否自动注入内置核心样式（默认 true，免手动引入 styles.css；若自行管理样式可设为 false） */
  injectStyles?: boolean;
}

export interface BodyAtlasInstance {
  ready(): Promise<void>;
  setGender(gender: Gender): Promise<void>;
  setLayers(layers: LayerId[]): Promise<void>;
  setPartStates(states: Record<string, PartVisualState | null>): void;
  setBloodLevel(ratio: number, options?: { tone?: 'light' | 'deep' }): void;
  /** 按需加载体型 Blendshape 基型增量包 */
  loadMorphTargets(): Promise<void>;
  /** 实时设置体型滑块参数（支持局部字段更新，自动 rAF 节流） */
  setBodyMorph(params: BodyMorphParams): void;
  /** 读取当前体型参数 */
  getBodyMorph(): Required<BodyMorphParams>;
  /** 重置体型为标准基型（全 0） */
  resetBodyMorph(): void;
  /** 查询当前性别下指定图层（或全部图层）的合法部位 ID 列表 */
  getPartIds(layer: InteractiveLayerId): string[];
  getPartIds(): Record<InteractiveLayerId, string[]>;
  /** 获取已挂载部位当前的屏幕坐标与 SVG 边界框（适用于 Tooltip / 伤害飘字定位） */
  getPartBounds(partId: string): PartBounds | null;
  on(event: 'part:hover' | 'part:leave' | 'part:click', handler: (payload: PartEventPayload) => void): () => void;
  destroy(): void;
}

export declare function createBodyAtlas(container: HTMLElement, options: BodyAtlasOptions): BodyAtlasInstance;

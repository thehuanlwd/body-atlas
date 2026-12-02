# Body Atlas — Web 游戏接入指南

本指南帮助 Web 游戏开发者在 5 分钟内将 `@body-atlas/core`（零依赖渲染与 60fps 捏人引擎）和 `@body-atlas/assets`（分层 SVG 资产包）接入任意前端项目（原生 JS、React、Vue、Svelte 或 Canvas/Phaser 浮层）。

## 1. 准备静态资源

将仓库中的 `packages/body-atlas-assets/` 目录整体复制到你的 Web 项目静态资源目录下（例如 `public/body-atlas/`）：

```text
public/body-atlas/
├── manifest.json
├── shared/defs.svg
├── male/{base,skin,flesh,skeleton,organs,orifices,morph}.json
└── female/{base,skin,flesh,skeleton,organs,orifices,morph}.json
```

> **按需加载说明**：如果不启用某个图层（如只开启 `skin + skeleton + blood`），SDK 不会请求未启用图层的 JSON；如果不调用 `loadMorphTargets()`，也不会下载 `morph.json`。

## 2. 最简接入（原生 ESM，3 行挂载）

SDK 默认会自动注入核心样式（可通过 `injectStyles: false` 关闭并自行引入 `styles.css`），且支持同页挂载多个独立角色实例互不冲突：

```js
import { createBodyAtlas } from './packages/body-atlas-core/index.js';

const atlas = createBodyAtlas(document.getElementById('character-panel'), {
  assetBaseUrl: '/body-atlas',
  gender: 'female',
  layers: ['skin', 'skeleton', 'organs', 'orifices', 'blood'],
  interactive: true,
  zoomable: false, // 角色面板通常关闭拖拽缩放
});

await atlas.ready();
atlas.setBloodLevel(0.72, { tone: 'light' });
```

## 3. 接入 6 维 2D 捏人系统（可选）

```js
await atlas.loadMorphTargets();

atlas.setBodyMorph({
  height: 0.45,     // 身高（头身比）：-1 娇小 ~ +1 高挑
  weight: -0.25,    // 胖瘦（体脂）：-1 清瘦 ~ +1 丰腴/壮胖（骨骼不动，脏腑按三档联动）
  shoulder: 0.20,   // 肩宽：-1 窄肩 ~ +1 宽肩
  hip: 0.30,        // 胯宽：-1 窄胯 ~ +1 宽胯
  legRatio: 0.50,   // 腿长比例：-1 躯干偏长 ~ +1 大长腿
  muscleTone: -0.3, // 肌量/强壮度：-1 柔和纤弱 ~ +1 精壮硬朗
});
```

## 4. 外部状态驱动与交互定位（游戏 ↔ SDK）

```js
// 1. 监听部位点击与悬停
const offClick = atlas.on('part:click', ({ layer, partId }) => {
  const bounds = atlas.getPartBounds(partId);
  if (bounds) {
    // 直接用屏幕坐标 (bounds.cx, bounds.y) 挂载游戏自定义的 Tooltip 或伤害飘字
    showTooltipAt(bounds.cx, bounds.y, `${layer}: ${partId}`);
  }
});

// 2. 用游戏逻辑直接驱动部位高亮/颜色/脉冲（传 null 恢复默认）
atlas.setPartStates({
  xin: { fill: 'rgba(196, 48, 43, 0.72)', className: 'ba-pulse', elevated: true },
  left_upper_arm: { fill: 'rgba(217, 134, 34, 0.50)' },
});

// 3. 动态查询当前性别下所有合法部位 ID
const organIds = atlas.getPartIds('organs');
```

## 5. React / Vue 生命周期模板

### React (TypeScript)

```tsx
import { useEffect, useRef } from 'react';
import { createBodyAtlas, type BodyAtlasInstance } from '@body-atlas/core';

export function CharacterAtlas({ gender }: { gender: 'male' | 'female' }) {
  const hostRef = useRef<HTMLDivElement>(null);
  const atlasRef = useRef<BodyAtlasInstance | null>(null);

  useEffect(() => {
    if (!hostRef.current) return;
    const atlas = createBodyAtlas(hostRef.current, {
      assetBaseUrl: '/body-atlas',
      gender,
      layers: ['skin', 'skeleton', 'organs', 'blood'],
    });
    atlasRef.current = atlas;
    return () => {
      atlas.destroy(); // 自动清理 DOM 与全局事件监听
      atlasRef.current = null;
    };
  }, []);

  useEffect(() => {
    atlasRef.current?.setGender(gender);
  }, [gender]);

  return <div ref={hostRef} style={{ width: 360, height: 600 }} />;
}
```

### Vue 3 (`<script setup>`)

```vue
<script setup lang="ts">
import { onMounted, onUnmounted, ref } from 'vue';
import { createBodyAtlas, type BodyAtlasInstance } from '@body-atlas/core';

const host = ref<HTMLElement | null>(null);
let atlas: BodyAtlasInstance | null = null;

onMounted(async () => {
  if (!host.value) return;
  atlas = createBodyAtlas(host.value, {
    assetBaseUrl: '/body-atlas',
    gender: 'male',
    layers: ['skin', 'skeleton', 'blood'],
  });
  await atlas.ready();
});

onUnmounted(() => {
  atlas?.destroy();
  atlas = null;
});
</script>

<template>
  <div ref="host" style="width: 360px; height: 600px" />
</template>
```

## 6. 常用部位 ID 速查表

| 图层 | 数量 | 部位 ID |
| :--- | :--- | :--- |
| `skin`（皮） | 17 | `head`, `neck`, `chest`, `abdomen`, `pelvis_zone`, `right_upper_arm`, `right_forearm`, `right_hand`, `left_upper_arm`, `left_forearm`, `left_hand`, `right_thigh`, `right_calf`, `right_foot`, `left_thigh`, `left_calf`, `left_foot` |
| `skeleton`（骨） | 18 | `skull`, `cervical`, `scapula`, `sternum_ribs`, `lumbar`, `pelvis`, `right_upper_arm_bone`, `left_upper_arm_bone`, `right_forearm_bone`, `left_forearm_bone`, `right_hand_bone`, `left_hand_bone`, `right_thigh_bone`, `left_thigh_bone`, `right_lower_leg_bone`, `left_lower_leg_bone`, `right_foot_bone`, `left_foot_bone` |
| `organs`（脏腑） | 12 / 性别 | 共有：`shen`, `pi`, `fei`, `gan`, `dan`, `wei`, `xin`, `xiaochang`, `dachang`, `pangguang`；男体专属：`yinnang`, `yinjing`；女体专属：`zigong`, `yindao` |
| `orifices`（七窍） | 6 | `right_eye`, `left_eye`, `nose`, `mouth`, `right_ear`, `left_ear` |
| `flesh`（肉） | 23 | `neck`, `groin`, `upperTrapezius`, `anteriorDeltoid`, `lateralDeltoid`, `upperPectoralis`, `midLowerPectoralis`, `upperAbdominals`, `lowerAbdominals`, `obliques`, `longHeadBicep`, `shortHeadBicep`, `wristFlexors`, `wristExtensors`, `outerQuadricep`, `rectusFemoris`, `innerQuadricep`, `innerThigh`, `tibialis`, `gastrocnemius`, `soleus`, `hands`, `feet` |

/**
 * SVG Studio Core — 单一状态树（Scene Store）
 *
 * 三类一等公民：
 * 1. Folder（文件夹 / 组）
 * 2. Part（SVG 部件）
 * 3. Deformer（挂在单部件或文件夹上的显式变形器：TPS 锚点 / M×N 晶格网）
 */

export class SceneStore {
  constructor() {
    this.gender = 'male';
    this.presetId = 'skeleton';
    this.viewBox = { x: 0, y: 0, w: 560, h: 920, centerX: 280, centerY: 460 };
    this.bodyProfiles = {};
    this.nodesByGender = { male: new Map(), female: new Map() };
    this.orderByGender = { male: [], female: [] };
    this.foldersByGender = { male: new Map(), female: new Map() };
    this.folderOrderByGender = { male: [], female: [] };
    // 显式变形器注册表：ownerKey ('part:id' | 'folder:id') -> Deformer
    this.deformersByGender = { male: new Map(), female: new Map() };
    this.activeDeformerKey = null;
    this.selectedIds = new Set();
    this.selectedFolderId = null;
    this.soloTarget = null;
    this.listeners = new Set();
  }

  subscribe(fn) {
    this.listeners.add(fn);
    return () => this.listeners.delete(fn);
  }

  emit(reason = 'update') {
    for (const fn of this.listeners) fn(reason, this);
  }

  getNodeMap(gender = this.gender) { return this.nodesByGender[gender]; }
  getFolderMap(gender = this.gender) { return this.foldersByGender[gender]; }
  getDeformerMap(gender = this.gender) { return this.deformersByGender[gender]; }
  getOrder(gender = this.gender) { return this.orderByGender[gender]; }

  setOrder(order, gender = this.gender) {
    this.orderByGender[gender] = [...order];
    this.emit('order');
  }

  getNode(id, gender = this.gender) { return this.nodesByGender[gender]?.get(id) || null; }
  getFolder(id, gender = this.gender) { return this.foldersByGender[gender]?.get(id) || null; }

  getAllNodes(gender = this.gender) {
    const map = this.nodesByGender[gender];
    return this.orderByGender[gender].map((id) => map.get(id)).filter(Boolean);
  }

  getAllFolders(gender = this.gender) {
    const map = this.foldersByGender[gender];
    return this.folderOrderByGender[gender].map((id) => map.get(id)).filter(Boolean);
  }

  getDeformer(ownerKey, gender = this.gender) {
    return this.deformersByGender[gender]?.get(ownerKey) || null;
  }

  setDeformer(ownerKey, deformer, gender = this.gender, activate = true) {
    if (!deformer) {
      this.deformersByGender[gender].delete(ownerKey);
      if (this.activeDeformerKey === ownerKey) this.activeDeformerKey = null;
    } else {
      this.deformersByGender[gender].set(ownerKey, deformer);
      if (activate) this.activeDeformerKey = ownerKey;
    }
    this.emit('deformer');
  }

  getActiveDeformer(gender = this.gender) {
    if (!this.activeDeformerKey) return null;
    return this.deformersByGender[gender]?.get(this.activeDeformerKey) || null;
  }

  setActiveDeformerKey(key) {
    this.activeDeformerKey = key || null;
    this.emit('deformer');
  }

  /**
   * 根据当前选中状态解析变形目标（优先文件夹，其次单部件，再次多选临时组）
   */
  resolveCurrentTarget() {
    if (this.selectedFolderId) {
      const f = this.getFolder(this.selectedFolderId);
      if (f) {
        const partIds = this.getDescendantPartIds(f.id).filter((id) => !this.isEffectivelyLocked(id));
        return { ownerKey: `folder:${f.id}`, ownerType: 'folder', ownerId: f.id, label: `📁 ${f.label}`, partIds };
      }
    }
    const sel = this.getSelectedNodes().filter((n) => !this.isEffectivelyLocked(n.id));
    if (sel.length === 1) {
      return { ownerKey: `part:${sel[0].id}`, ownerType: 'part', ownerId: sel[0].id, label: sel[0].label, partIds: [sel[0].id] };
    }
    if (sel.length > 1) {
      const sorted = sel.map((n) => n.id).sort();
      return { ownerKey: `sel:${sorted.join('+')}`, ownerType: 'selection', ownerId: sorted.join('+'), label: `多选组 (${sel.length}项)`, partIds: sel.map((n) => n.id) };
    }
    return null;
  }

  setFolders(folderList, gender = this.gender) {
    const map = new Map();
    const order = [];
    for (const f of folderList || []) {
      order.push(f.id);
      map.set(f.id, {
        id: f.id,
        label: f.label,
        parentId: f.parentId || null,
        expanded: f.expanded !== false,
        visible: f.visible !== false,
        locked: Boolean(f.locked),
      });
    }
    this.foldersByGender[gender] = map;
    this.folderOrderByGender[gender] = order;
  }

  createFolder(label, parentId = null, gender = this.gender, explicitId = null) {
    const id = explicitId || ('folder_' + Date.now().toString(36) + '_' + Math.random().toString(36).slice(2, 5));
    const folder = { id, label: label || '新建文件夹', parentId, expanded: true, visible: true, locked: false };
    this.foldersByGender[gender].set(id, folder);
    this.folderOrderByGender[gender].unshift(id);
    this.emit('tree');
    return folder;
  }

  deleteFolder(id, gender = this.gender) {
    this.foldersByGender[gender].delete(id);
    this.folderOrderByGender[gender] = this.folderOrderByGender[gender].filter((fid) => fid !== id);
    this.deformersByGender[gender].delete(`folder:${id}`);
    if (this.selectedFolderId === id) this.selectedFolderId = null;
    if (this.activeDeformerKey === `folder:${id}`) this.activeDeformerKey = null;
    this.emit('tree');
  }

  setFolderProp(id, key, val, gender = this.gender) {
    const f = this.getFolder(id, gender);
    if (!f) return;
    f[key] = val;
    this.emit('tree');
  }

  moveNodeToFolder(nodeId, folderId, gender = this.gender) {
    const n = this.getNode(nodeId, gender);
    if (!n) return;
    n.parentId = folderId || null;
    this.emit('tree');
  }

  getDescendantPartIds(folderId, gender = this.gender) {
    const folderIds = new Set([folderId]);
    let grew = true;
    while (grew) {
      grew = false;
      for (const f of this.getAllFolders(gender)) {
        if (f.parentId && folderIds.has(f.parentId) && !folderIds.has(f.id)) {
          folderIds.add(f.id);
          grew = true;
        }
      }
    }
    return this.getAllNodes(gender)
      .filter((n) => n.parentId && folderIds.has(n.parentId))
      .map((n) => n.id);
  }

  getNodePathLabels(nodeId, gender = this.gender) {
    const n = this.getNode(nodeId, gender);
    if (!n) return [];
    const chain = [n.label];
    let pid = n.parentId;
    const guard = new Set();
    while (pid && !guard.has(pid)) {
      guard.add(pid);
      const f = this.getFolder(pid, gender);
      if (!f) break;
      chain.unshift(f.label);
      pid = f.parentId;
    }
    return chain;
  }

  isEffectivelyVisible(nodeId, gender = this.gender) {
    const n = this.getNode(nodeId, gender);
    if (!n) return false;
    if (this.soloTarget) {
      if (this.soloTarget.type === 'part') return this.soloTarget.id === nodeId;
      if (this.soloTarget.type === 'folder') return this.getDescendantPartIds(this.soloTarget.id, gender).includes(nodeId);
    }
    if (!n.visible) return false;
    let pid = n.parentId;
    const guard = new Set();
    while (pid && !guard.has(pid)) {
      guard.add(pid);
      const f = this.getFolder(pid, gender);
      if (!f) break;
      if (!f.visible) return false;
      pid = f.parentId;
    }
    return true;
  }

  isEffectivelyLocked(nodeId, gender = this.gender) {
    const n = this.getNode(nodeId, gender);
    if (!n) return true;
    if (n.locked) return true;
    let pid = n.parentId;
    const guard = new Set();
    while (pid && !guard.has(pid)) {
      guard.add(pid);
      const f = this.getFolder(pid, gender);
      if (!f) break;
      if (f.locked) return true;
      pid = f.parentId;
    }
    return false;
  }

  setSolo(target) {
    if (target && this.soloTarget && this.soloTarget.type === target.type && this.soloTarget.id === target.id) {
      this.soloTarget = null;
    } else {
      this.soloTarget = target || null;
    }
    this.emit('solo');
  }

  setGender(gender) {
    if (this.gender === gender) return;
    this.gender = gender;
    this.selectedIds.clear();
    this.selectedFolderId = null;
    this.activeDeformerKey = null;
    this.soloTarget = null;
    this.emit('gender');
  }

  setSelection(ids, folderId = null) {
    this.selectedIds = new Set([...ids].filter((id) => this.getNode(id)));
    this.selectedFolderId = folderId || null;
    const t = this.resolveCurrentTarget();
    if (t && this.getDeformer(t.ownerKey)) {
      this.activeDeformerKey = t.ownerKey;
    } else {
      this.activeDeformerKey = null;
    }
    this.emit('selection');
  }

  toggleSelection(id) {
    if (!this.getNode(id)) return;
    this.selectedFolderId = null;
    if (this.selectedIds.has(id)) this.selectedIds.delete(id);
    else this.selectedIds.add(id);
    const t = this.resolveCurrentTarget();
    this.activeDeformerKey = t && this.getDeformer(t.ownerKey) ? t.ownerKey : null;
    this.emit('selection');
  }

  clearSelection() {
    if (!this.selectedIds.size && !this.selectedFolderId) return;
    this.selectedIds.clear();
    this.selectedFolderId = null;
    this.activeDeformerKey = null;
    this.emit('selection');
  }

  getSelectedNodes() {
    return [...this.selectedIds].map((id) => this.getNode(id)).filter(Boolean);
  }

  snapshotTransform(id, gender = this.gender) {
    const n = this.getNode(id, gender);
    return n ? { ...n.transform } : null;
  }

  applyTransformPatch(id, patch, gender = this.gender, silent = false) {
    const n = this.getNode(id, gender);
    if (!n) return;
    if (patch.tx !== undefined) n.transform.tx = Number(Number(patch.tx).toFixed(2));
    if (patch.ty !== undefined) n.transform.ty = Number(Number(patch.ty).toFixed(2));
    if (patch.sx !== undefined) n.transform.sx = Math.max(0.05, Number(Number(patch.sx).toFixed(4)));
    if (patch.sy !== undefined) n.transform.sy = Math.max(0.05, Number(Number(patch.sy).toFixed(4)));
    if (patch.r !== undefined) n.transform.r = Number(Number(patch.r).toFixed(2));
    if (!silent) this.emit('transform');
  }

  setNodeProp(id, key, val, gender = this.gender, silent = false) {
    const n = this.getNode(id, gender);
    if (!n) return;
    n[key] = val;
    if (!silent) this.emit('prop');
  }

  isNodeModified(node) {
    const a = node.transform;
    const b = node.initialTransform;
    if (!b) return false;
    return (
      Math.abs(a.tx - b.tx) > 0.05 ||
      Math.abs(a.ty - b.ty) > 0.05 ||
      Math.abs(a.sx - b.sx) > 0.0005 ||
      Math.abs(a.sy - b.sy) > 0.0005 ||
      Math.abs(a.r - b.r) > 0.05 ||
      Boolean(node.meta?.customSvg) ||
      Boolean(node.meta?.geometryModified)
    );
  }

  getSceneSummary(bboxResolver) {
    const cx = this.viewBox.centerX;
    const folders = this.getAllFolders().map((f) => ({
      id: f.id,
      label: f.label,
      parentId: f.parentId,
      visible: f.visible,
      locked: f.locked,
      childrenPartIds: this.getDescendantPartIds(f.id),
      deformer: this.getDeformer(`folder:${f.id}`) ? { kind: this.getDeformer(`folder:${f.id}`).kind } : null,
    }));
    const nodes = this.getAllNodes().map((n, index) => {
      const bbox = bboxResolver ? bboxResolver(n.id) : null;
      return {
        id: n.id,
        label: n.label,
        parentId: n.parentId || null,
        path: this.getNodePathLabels(n.id).join(' / '),
        zIndex: index,
        visible: this.isEffectivelyVisible(n.id),
        locked: this.isEffectivelyLocked(n.id),
        selected: this.selectedIds.has(n.id),
        transform: { ...n.transform },
        deltaFromCenterX: Number((n.transform.tx - cx).toFixed(1)),
        bbox: bbox ? { x: Number(bbox.x.toFixed(1)), y: Number(bbox.y.toFixed(1)), w: Number(bbox.width.toFixed(1)), h: Number(bbox.height.toFixed(1)) } : null,
      };
    });
    return {
      preset: this.presetId,
      gender: this.gender,
      viewBox: this.viewBox,
      soloTarget: this.soloTarget,
      selectedIds: [...this.selectedIds],
      selectedFolderId: this.selectedFolderId,
      folders,
      nodes,
    };
  }
}

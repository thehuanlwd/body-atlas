/**
 * SVG Studio Core — Command 模式全局 Undo / Redo 历史栈
 * 所有交互（鼠标拖拽、Gizmo 缩放旋转、居中对齐、显隐、层级重排、未来 AI 批量指令）
 * 均通过标准 Command 执行，确保撤销/重做永远一致。
 */

export class CommandHistory {
  constructor(maxSize = 80) {
    this.maxSize = maxSize;
    this.undoStack = [];
    this.redoStack = [];
    this.listeners = new Set();
  }

  subscribe(fn) {
    this.listeners.add(fn);
    return () => this.listeners.delete(fn);
  }

  _notify() {
    for (const fn of this.listeners) fn(this);
  }

  get canUndo() {
    return this.undoStack.length > 0;
  }

  get canRedo() {
    return this.redoStack.length > 0;
  }

  /**
   * 执行并入栈
   */
  execute(cmd) {
    cmd.do();
    this.pushExecuted(cmd);
  }

  /**
   * 对已经通过实时预览完成修改的操作（如拖拽结束）直接入栈
   */
  pushExecuted(cmd) {
    this.undoStack.push(cmd);
    if (this.undoStack.length > this.maxSize) this.undoStack.shift();
    this.redoStack.length = 0;
    this._notify();
  }

  undo() {
    const cmd = this.undoStack.pop();
    if (!cmd) return false;
    cmd.undo();
    this.redoStack.push(cmd);
    this._notify();
    return true;
  }

  redo() {
    const cmd = this.redoStack.pop();
    if (!cmd) return false;
    cmd.do();
    this.undoStack.push(cmd);
    this._notify();
    return true;
  }

  clear() {
    this.undoStack.length = 0;
    this.redoStack.length = 0;
    this._notify();
  }
}

/**
 * 批量变换指令：支持单选、多选、镜像联动、居中对齐、重置
 */
export function createTransformCommand(store, gender, beforeMap, afterMap, label = '变换') {
  return {
    label,
    do() {
      for (const [id, tf] of Object.entries(afterMap)) {
        store.applyTransformPatch(id, tf, gender, true);
      }
      store.emit('transform');
    },
    undo() {
      for (const [id, tf] of Object.entries(beforeMap)) {
        store.applyTransformPatch(id, tf, gender, true);
      }
      store.emit('transform');
    },
  };
}

/**
 * 复合指令：用于把 AI 批量下发的多条原子操作打包为 1 步撤销
 */
export function createCompositeCommand(commands, label = '批量操作') {
  return {
    label,
    do() {
      for (const c of commands) c.do();
    },
    undo() {
      for (let i = commands.length - 1; i >= 0; i--) commands[i].undo();
    },
  };
}

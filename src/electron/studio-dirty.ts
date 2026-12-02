import { randomUUID } from 'node:crypto';

/**
 * 「素材处理」草稿的脏状态与保存屏障。
 *
 * 渲染端通过 `studio-dirty` 上报 {dirty}；主进程离开确认用
 * `projectDirty || studioDirty` 判断是否需要弹窗。用户选择「保存」时，
 * 主进程先通过 `studio-save-request` 让渲染端保存当前处理稿，再保存工程；
 * 只有渲染端明确回复成功才继续，避免悄悄丢掉蒙版/补色修改。
 */
export class StudioDirtyState {
  private value = false;

  set(dirty: boolean): void {
    this.value = dirty === true;
  }

  get dirty(): boolean {
    return this.value;
  }

  reset(): void {
    this.value = false;
  }
}

type Waiter = {
  resolve: () => void;
  reject: (error: Error) => void;
  timer: ReturnType<typeof setTimeout>;
};

export const STUDIO_SAVE_TIMEOUT = 2 * 60 * 1000;

export type StudioSaveCoordinatorOptions = {
  isAvailable: () => boolean;
  send: (id: string) => void;
  timeoutMs?: number;
  id?: () => string;
};

/** 一次只等待一个处理稿保存请求；超时/窗口消失都必须 settle，不能悬挂。 */
export class StudioSaveCoordinator {
  private readonly waiters = new Map<string, Waiter>();
  private readonly timeoutMs: number;

  constructor(private readonly options: StudioSaveCoordinatorOptions) {
    this.timeoutMs = options.timeoutMs ?? STUDIO_SAVE_TIMEOUT;
  }

  get pending(): number {
    return this.waiters.size;
  }

  flush(): Promise<void> {
    if (!this.options.isAvailable()) {
      return Promise.reject(Error('窗口不可用，未保存素材处理稿'));
    }
    return new Promise<void>((resolve, reject) => {
      const id = (this.options.id ?? (() => randomUUID()))();
      const timer = setTimeout(() => {
        if (!this.waiters.delete(id)) return;
        reject(Error('素材处理稿保存超时，操作已取消'));
      }, this.timeoutMs);
      this.waiters.set(id, { resolve, reject, timer });
      try {
        this.options.send(id);
      } catch (error) {
        clearTimeout(timer);
        this.waiters.delete(id);
        reject(error instanceof Error ? error : Error(String(error)));
      }
    });
  }

  settle(id: string, error?: string): void {
    const waiter = this.waiters.get(id);
    if (!waiter) return;
    this.waiters.delete(id);
    clearTimeout(waiter.timer);
    if (error) waiter.reject(Error(error));
    else waiter.resolve();
  }

  cancelAll(reason: string): void {
    for (const [id, waiter] of this.waiters) {
      this.waiters.delete(id);
      clearTimeout(waiter.timer);
      waiter.reject(Error(reason));
    }
  }
}

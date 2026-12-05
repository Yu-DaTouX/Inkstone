// 重型编辑器与 Diff 模块改为真正打开时按需加载，避免启动空闲期常驻 V8 堆
export function installIdlePrefetch(): void {}

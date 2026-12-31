// Share a fixed set of safe labels. Never forward local errors or command output.
export const runnerBlocks={
  config:'执行端配置缺失或不可用',interactive:'客户端需要交互确认',expired:'执行端体检已过期',
  startup:'客户端启动失败',reconcile:'执行端正在核对原作业',
} as const
export type RunnerBlock=keyof typeof runnerBlocks

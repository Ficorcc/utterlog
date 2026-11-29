/**
 * 播放器全局单实例协调：全站任何播放器（音乐页 / 关于页，跨标签页同源
 * 同样生效）开始播放时广播通知，其余实例自动暂停。
 * BroadcastChannel 消息不送达发送者自身，同页多实例靠 detail 自我过滤。
 */
const CHANNEL = 'utterlog-music-singleton';

export function notifyAudioPlaying(instanceId: string) {
  try {
    const ch = new BroadcastChannel(CHANNEL);
    ch.postMessage(instanceId);
    ch.close();
  } catch {}
}

export function onOtherAudioPlaying(instanceId: string, pause: () => void): () => void {
  let ch: BroadcastChannel | null = null;
  try {
    ch = new BroadcastChannel(CHANNEL);
  } catch {
    return () => {};
  }
  ch.onmessage = (msg: MessageEvent) => {
    if (msg.data && msg.data !== instanceId) pause();
  };
  return () => {
    if (ch) {
      ch.onmessage = null;
      ch.close();
    }
  };
}

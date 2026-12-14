// 仅用于播放提示音：用 WebAudio 合成，不需要音频文件
let context = null;

function tone(ctx, frequency, start, duration, volume = 0.18) {
  const osc = ctx.createOscillator();
  const gain = ctx.createGain();
  osc.type = "sine";
  osc.frequency.value = frequency;
  gain.gain.setValueAtTime(0, start);
  gain.gain.linearRampToValueAtTime(volume, start + 0.02);
  gain.gain.exponentialRampToValueAtTime(0.0001, start + duration);
  osc.connect(gain).connect(ctx.destination);
  osc.start(start);
  osc.stop(start + duration + 0.05);
}

async function play(kind) {
  context = context || new AudioContext();
  if (context.state === "suspended") await context.resume();
  const now = context.currentTime + 0.05;
  if (kind === "attention") {
    // 两遍上行双音，明显但不刺耳
    for (const offset of [0, 0.7]) {
      tone(context, 784, now + offset, 0.22);
      tone(context, 1046, now + offset + 0.2, 0.32);
    }
  } else {
    // 完成：三个上行音
    tone(context, 659, now, 0.25, 0.14);
    tone(context, 784, now + 0.16, 0.25, 0.14);
    tone(context, 1046, now + 0.32, 0.45, 0.14);
  }
}

chrome.runtime.onMessage.addListener((message, sender, sendResponse) => {
  if (message?.target !== "offscreen" || message.type !== "PLAY_SOUND") return false;
  play(message.kind).then(() => sendResponse({ ok: true })).catch(() => sendResponse({ ok: false }));
  return true;
});

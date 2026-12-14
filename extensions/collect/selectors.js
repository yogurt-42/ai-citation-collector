(() => {
  const api = {
    composer: [
      "textarea.semi-input-textarea",
      'div[contenteditable="true"]',
      "[contenteditable]",
      '[role="textbox"]',
      "textarea",
    ],
    send: [
      "#flow-end-msg-send",
      '[data-testid="send-button"]',
      'button[aria-label*="发送"]',
    ],
    user: [
      '[data-testid="send_message"]',
      '[data-testid="user_message"]',
      '[data-message-role="user"]',
      '[data-role="user"]',
      '[data-author="user"]',
      '[class*="bg-g-send-msg-bubble"]',
      '[data-render-engine="node"][data-plugin-identifier^="block_type:10000"].justify-end',
    ],
    assistantPrimary: [
      '[data-testid="receive_message"]',
      '[data-testid="assistant_message"]',
      '[data-message-role="assistant"]',
      '[data-role="assistant"]',
      '[data-author="assistant"]',
    ],
    assistantFallback: [
      '[data-render-engine="node"][data-plugin-identifier^="block_type:10000"]',
    ],
    answerBody: [
      ".flow-markdown-body",
      '[class*="markdown-body"]',
      '[class*="md-box-root"]',
    ],
    references: [
      'a[data-tool-call-item-id*="-result-"]',
      'a[data-thinking-box-tool-call="true"]',
    ],
    summaryPattern: /(?:搜索\s*\d+\s*个关键词[\s\S]*?)?参考[了]?\s*\d+\s*篇(?:资料|网页|来源|参考)?/,
    challengeText: /验证码|安全验证|安全校验|人机验证|点击验证|滑动验证|拖动滑块|拖拽到下方|请完成验证/,
  };
  globalThis.DoubaoSelectors = api;
  if (typeof module !== "undefined" && module.exports) module.exports = api;
})();

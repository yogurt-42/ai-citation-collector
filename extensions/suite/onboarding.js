(() => {
  "use strict";

  const STORAGE_KEY = "doubaoSuiteOnboarding.v1";
  const dialog = document.getElementById("onboarding-dialog");
  const title = document.getElementById("onboarding-title");
  const description = document.getElementById("onboarding-description");
  const progress = document.getElementById("onboarding-progress");
  const stepIcon = document.getElementById("onboarding-step-icon");
  const previousButton = document.getElementById("onboarding-prev");
  const nextButton = document.getElementById("onboarding-next");
  const skipButton = document.getElementById("onboarding-skip");
  const dots = Array.from(document.getElementById("onboarding-dots").children);
  const steps = [
    {
      title: "欢迎！四步完成文章引用检测",
      lines: ["上传文章表格，再添加想检测的关键词。", "系统会自动提问、采集并匹配引用，最后查看结果或导出。"],
    },
    {
      title: "先准备一份文章表格",
      lines: ["第一行需要五列表头：文章ID、文章标题、发布状态、发布时间、发布链接。", "只有“发布成功”且发布链接非空的文章会进入检测，其余行自动跳过。"],
    },
    {
      title: "每行添加一个关键词",
      lines: ["可以直接粘贴一列关键词，每一行会作为一道独立问题。", "可以分多次添加；已有任务时自动排队，结果会持续累计。"],
    },
    {
      title: "查看引用和证据，无需手动匹配",
      lines: ["在文章结果中筛选已引用或未引用，点击文章查看命中关键词和证据。", "需要时打开原豆包对话核对，再导出 Excel 保存结果。"],
    },
  ];
  let currentStep = 0;

  function hasSeen() {
    try { return Boolean(localStorage.getItem(STORAGE_KEY)); } catch { return false; }
  }

  function markSeen() {
    try { localStorage.setItem(STORAGE_KEY, "1"); } catch {}
  }

  function render() {
    const step = steps[currentStep];
    title.textContent = step.title;
    description.replaceChildren();
    step.lines.forEach((line, index) => {
      if (index) description.append(document.createElement("br"));
      description.append(document.createTextNode(line));
    });
    progress.textContent = `第 ${currentStep + 1} / ${steps.length} 步`;
    stepIcon.textContent = currentStep === steps.length - 1 ? "✓" : String(currentStep + 1);
    previousButton.disabled = currentStep === 0;
    nextButton.textContent = currentStep === steps.length - 1 ? "上传表格，开始使用" : "下一步";
    dots.forEach((dot, index) => {
      dot.classList.toggle("active", index === currentStep);
      dot.classList.toggle("done", index < currentStep);
      if (index === currentStep) dot.setAttribute("aria-current", "step");
      else dot.removeAttribute("aria-current");
    });
  }

  function close() {
    markSeen();
    if (dialog.open) dialog.close();
  }

  function finish() {
    close();
    globalThis.openCreate?.();
  }

  function next() {
    if (currentStep === steps.length - 1) {
      finish();
      return;
    }
    currentStep += 1;
    render();
  }

  function previous() {
    if (currentStep === 0) return;
    currentStep -= 1;
    render();
  }

  function open(replay = true) {
    if (dialog.open) return;
    if (replay) currentStep = 0;
    for (const other of document.querySelectorAll("dialog[open]")) {
      if (other !== dialog) other.close();
    }
    render();
    dialog.showModal();
    nextButton.focus();
  }

  function maybeStart() {
    if (hasSeen() || dialog.open || document.querySelector("dialog[open]")) return false;
    currentStep = 0;
    open(false);
    return true;
  }

  previousButton.addEventListener("click", previous);
  nextButton.addEventListener("click", next);
  skipButton.addEventListener("click", close);
  dialog.addEventListener("close", markSeen);
  dialog.addEventListener("keydown", (event) => {
    if (event.ctrlKey || event.metaKey || event.altKey) return;
    if (event.key === "ArrowRight") {
      event.preventDefault();
      next();
    } else if (event.key === "ArrowLeft") {
      event.preventDefault();
      previous();
    }
  });

  globalThis.Onboarding = Object.freeze({ maybeStart, open, close });
})();

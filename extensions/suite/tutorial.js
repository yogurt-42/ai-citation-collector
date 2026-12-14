(() => {
  "use strict";

  const dialog = document.getElementById("tutorial-dialog");
  const content = document.getElementById("tutorial-content");
  const openButton = document.getElementById("open-tutorial");
  const closeButton = dialog.querySelector("[data-close]");
  const navButtons = Array.from(dialog.querySelectorAll(".tutorial-nav [data-tutorial-target]"));
  const sections = Array.from(dialog.querySelectorAll("[data-tutorial-section]"));
  const reducedMotion = window.matchMedia("(prefers-reduced-motion: reduce)");
  let returnFocus = null;
  let activeSectionId = "";
  let scrollFrame = 0;

  function findSection(sectionId) {
    return sections.find((section) => section.dataset.tutorialSection === sectionId) || sections[0];
  }

  function setActive(sectionId, reveal = false) {
    const section = findSection(sectionId);
    const id = section.dataset.tutorialSection;
    if (activeSectionId === id && !reveal) return;
    activeSectionId = id;
    for (const button of navButtons) {
      const active = button.dataset.tutorialTarget === id;
      button.classList.toggle("active", active);
      if (active) button.setAttribute("aria-current", "location");
      else button.removeAttribute("aria-current");
    }
    const activeButton = navButtons.find((button) => button.dataset.tutorialTarget === id);
    activeButton?.scrollIntoView({ block: "nearest", inline: "nearest", behavior: "auto" });
  }

  function syncActiveToScroll() {
    scrollFrame = 0;
    if (!dialog.open || !sections.length) return;
    const marker = content.scrollTop + 40;
    let current = sections[0];
    for (const section of sections) {
      if (section.offsetTop > marker) break;
      current = section;
    }
    if (content.scrollTop + content.clientHeight >= content.scrollHeight - 4) current = sections[sections.length - 1];
    setActive(current.dataset.tutorialSection);
  }

  function scheduleActiveSync() {
    if (scrollFrame) return;
    scrollFrame = requestAnimationFrame(syncActiveToScroll);
  }

  function scrollToSection(sectionId, smooth = true) {
    const section = findSection(sectionId);
    setActive(section.dataset.tutorialSection, true);
    const top = Math.max(0, section.offsetTop - 18);
    if (smooth && !reducedMotion.matches) {
      content.scrollTo({ top, behavior: "smooth" });
    } else {
      const previousBehavior = content.style.scrollBehavior;
      content.style.scrollBehavior = "auto";
      content.scrollTo({ top, behavior: "auto" });
      content.style.scrollBehavior = previousBehavior;
    }
  }

  function restoreFocus() {
    const target = returnFocus?.isConnected ? returnFocus : openButton;
    returnFocus = null;
    if (target && !target.disabled) target.focus({ preventScroll: true });
  }

  function open(sectionId = "quickstart") {
    if (dialog.open) {
      scrollToSection(sectionId, false);
      return;
    }
    const activeElement = document.activeElement;
    returnFocus = activeElement instanceof HTMLElement && activeElement !== document.body && !activeElement.closest("dialog") ? activeElement : openButton;
    globalThis.Onboarding?.close();
    for (const other of document.querySelectorAll("dialog[open]")) {
      if (other !== dialog) other.close();
    }
    dialog.showModal();
    scrollToSection(sectionId, false);
    closeButton.focus();
  }

  function close() {
    if (dialog.open) dialog.close();
  }

  function openImage(image) {
    chrome.tabs.create({ url: image.src });
  }

  for (const button of dialog.querySelectorAll("[data-tutorial-target]")) {
    button.addEventListener("click", () => scrollToSection(button.dataset.tutorialTarget));
  }
  for (const image of dialog.querySelectorAll(".tutorial-figure img")) {
    image.tabIndex = 0;
    image.setAttribute("role", "button");
    image.title = "点击查看原始截图";
    image.addEventListener("click", () => openImage(image));
    image.addEventListener("keydown", (event) => {
      if (event.key !== "Enter" && event.key !== " ") return;
      event.preventDefault();
      openImage(image);
    });
    image.addEventListener("load", scheduleActiveSync);
  }
  content.addEventListener("scroll", scheduleActiveSync, { passive: true });
  closeButton.addEventListener("click", close);
  dialog.addEventListener("click", (event) => {
    if (event.target === dialog) close();
  });
  dialog.addEventListener("close", restoreFocus);

  globalThis.Tutorial = Object.freeze({ open, close });
})();

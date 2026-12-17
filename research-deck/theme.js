// ============================================================
// ResearchDeck - 見た目の切り替えと説明の吹き出し（サイドパネルと設定画面で共有する）
// 見た目は設定画面で選び、chrome.storage.local の rd_theme に置く（auto / light / dark）。
// ============================================================

const RD_THEMES = ["auto", "light", "dark"];

function applyTheme(value) {
  document.documentElement.dataset.theme = RD_THEMES.includes(value) ? value : "auto";
}

applyTheme("auto");
chrome.storage.local.get("rd_theme").then(({ rd_theme: value }) => applyTheme(value));
chrome.storage.onChanged.addListener((changes, area) => {
  if (area === "local" && changes.rd_theme) applyTheme(changes.rd_theme.newValue);
});

/**
 * data-tip を持つ要素にマウスを乗せたら、説明の吹き出しを出す。
 * 吹き出しは画面の端からはみ出さないように置く（パネルは細いので、CSS だけで出すと左右が切れる）
 */
(function setupTips() {
  let tip = null;
  let owner = null;

  function hide() {
    if (tip) tip.remove();
    tip = null;
    owner = null;
  }

  document.addEventListener("mouseover", (event) => {
    const target = event.target instanceof Element ? event.target.closest("[data-tip]") : null;
    if (target === owner) return;
    hide();
    if (!target) return;
    owner = target;
    tip = document.createElement("div");
    tip.className = "rd-tip";
    tip.textContent = target.getAttribute("data-tip");
    document.body.appendChild(tip);
    const rect = target.getBoundingClientRect();
    const margin = 8;
    const width = tip.offsetWidth;
    const height = tip.offsetHeight;
    let left = Math.min(Math.max(margin, rect.left), window.innerWidth - width - margin);
    let top = rect.bottom + 4;
    if (top + height > window.innerHeight - margin) top = Math.max(margin, rect.top - height - 4);
    tip.style.left = `${left}px`;
    tip.style.top = `${top}px`;
  });

  document.addEventListener("scroll", hide, true);
})();

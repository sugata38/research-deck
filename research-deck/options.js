// ============================================================
// ResearchDeck - Options Page ロジック
// Amazon との連携（OAuth）・接続の確認・連携の解除
// ============================================================

// --- DOM要素の参照 ---
const stateText = document.getElementById("rd-connection-state");
const connectBtn = document.getElementById("rd-connect-btn");
const testBtn = document.getElementById("rd-test-btn");
const disconnectBtn = document.getElementById("rd-disconnect-btn");
const disconnectHint = document.getElementById("rd-disconnect-hint");
const statusDiv = document.getElementById("rd-status");
const inviteInput = document.getElementById("rd-invite-input");
const stateBadge = document.getElementById("rd-connection-badge");

// ============================================================
// 表示の更新
// ============================================================

/** 連携の状態を読み直して、表示とボタンを切り替える */
async function refreshConnectionState() {
  let status = { connected: false };
  try {
    status = await chrome.runtime.sendMessage({ type: "GET_CONNECTION_STATUS" });
  } catch (err) {
    console.error("ResearchDeck: 連携の状態を読み込めませんでした -", err);
  }

  if (status && status.inviteCode && !inviteInput.value) {
    inviteInput.value = status.inviteCode;
  }

  if (status && status.connected) {
    const since = status.connectedAt ? `（${new Date(status.connectedAt).toLocaleDateString("ja-JP")} に連携）` : "";
    stateText.textContent = `出品者ID: ${status.sellerId}${since}`;
    stateText.classList.add("rd-connected");
    stateBadge.textContent = "連携しています";
    stateBadge.className = "rd-badge rd-badge-ok";
    connectBtn.textContent = "連携し直す";
    testBtn.hidden = false;
    disconnectBtn.hidden = false;
    disconnectHint.hidden = false;
  } else {
    stateText.textContent = "招待コードを入れて「Amazonと連携する」を押してください。";
    stateText.classList.remove("rd-connected");
    stateBadge.textContent = "まだ連携していません";
    stateBadge.className = "rd-badge";
    connectBtn.textContent = "Amazonと連携する";
    testBtn.hidden = true;
    disconnectBtn.hidden = true;
    disconnectHint.hidden = true;
  }
}

document.addEventListener("DOMContentLoaded", async () => {
  // 設定ファイル（manifest.json）のバージョンをフッターに自動反映
  const versionSpan = document.getElementById("rd-version");
  const manifestData = chrome.runtime.getManifest();
  if (versionSpan && manifestData.version) {
    versionSpan.textContent = `v${manifestData.version}`;
  }
  await refreshConnectionState();
});

// ============================================================
// 連携する
// ============================================================

connectBtn.addEventListener("click", async () => {
  if (!inviteInput.value.trim()) {
    showStatus("招待コードを入れてください。", "error");
    inviteInput.focus();
    return;
  }
  connectBtn.disabled = true;
  showStatus("セラーセントラルの画面で ResearchDeck を承認してください…", "info");
  try {
    const result = await chrome.runtime.sendMessage({ type: "CONNECT_AMAZON", inviteCode: inviteInput.value });
    if (result && result.success) {
      showStatus("Amazon と連携しました。", "success");
    } else {
      showStatus(result && result.error ? result.error : "連携できませんでした。", "error");
    }
  } catch (err) {
    showStatus(`連携できませんでした: ${err.message}`, "error");
  } finally {
    connectBtn.disabled = false;
    await refreshConnectionState();
  }
});

// ============================================================
// 接続を確認する
// ============================================================

testBtn.addEventListener("click", async () => {
  testBtn.disabled = true;
  showStatus("Amazon への接続を確認しています…", "info");
  try {
    const result = await chrome.runtime.sendMessage({ type: "TEST_SP_API_CONNECTION" });
    if (result && result.success) {
      showStatus(result.message, "success");
    } else {
      showStatus(result && result.error ? result.error : "接続を確認できませんでした。", "error");
    }
  } catch (err) {
    showStatus(`確認中にエラーが発生しました: ${err.message}`, "error");
  } finally {
    testBtn.disabled = false;
    await refreshConnectionState();
  }
});

// ============================================================
// 連携を解除する
// ============================================================

disconnectBtn.addEventListener("click", async () => {
  if (!confirm("このブラウザに保存した Amazon との連携の情報を消します。よろしいですか？")) return;
  disconnectBtn.disabled = true;
  try {
    await chrome.runtime.sendMessage({ type: "DISCONNECT_AMAZON" });
    showStatus("連携を解除しました。", "success");
  } catch (err) {
    showStatus(`解除できませんでした: ${err.message}`, "error");
  } finally {
    disconnectBtn.disabled = false;
    await refreshConnectionState();
  }
});

// ============================================================
// ステータスメッセージ表示
// ============================================================

/**
 * ステータスメッセージを表示する
 *
 * @param {string} message - 表示するメッセージ
 * @param {string} type - メッセージの種類（"success" | "error" | "info"）
 */
function showStatus(message, type) {
  statusDiv.textContent = message;
  statusDiv.hidden = false;
  statusDiv.className = `rd-status rd-status-${type}`;

  // 成功メッセージは5秒後に自動で消す
  if (type === "success") {
    setTimeout(() => {
      statusDiv.hidden = true;
    }, 5000);
  }
}

// ============================================================
// Amazon価格の出し方（拡張機能の保存領域の rd_price_mode に置く。background.js が読む）
// ============================================================
const priceModeSelect = document.getElementById("rd-price-mode");
const priceModeSaved = document.getElementById("rd-price-mode-saved");
const PRICE_MODES = ["cart", "lowest_all", "direct_fba", "direct_fbm", "fbm"];

chrome.storage.local.get("rd_price_mode").then(({ rd_price_mode: mode }) => {
  priceModeSelect.value = PRICE_MODES.includes(mode) ? mode : "cart";
});

priceModeSelect.addEventListener("change", async () => {
  const mode = PRICE_MODES.includes(priceModeSelect.value) ? priceModeSelect.value : "cart";
  await chrome.storage.local.set({ rd_price_mode: mode });
  priceModeSaved.hidden = false;
  setTimeout(() => { priceModeSaved.hidden = true; }, 2000);
});

// ============================================================
// 見た目（chrome.storage.local の rd_theme に置く。theme.js がサイドパネルとこの画面に反映する）
// ============================================================
const themeRadios = document.querySelectorAll('input[name="rd-theme"]');

chrome.storage.local.get("rd_theme").then(({ rd_theme: value }) => {
  const theme = RD_THEMES.includes(value) ? value : "auto";
  themeRadios.forEach((radio) => { radio.checked = radio.value === theme; });
});

themeRadios.forEach((radio) => {
  radio.addEventListener("change", async () => {
    if (!radio.checked) return;
    const theme = RD_THEMES.includes(radio.value) ? radio.value : "auto";
    await chrome.storage.local.set({ rd_theme: theme });
  });
});

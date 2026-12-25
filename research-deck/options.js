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
  await refreshOptionalSites();
  await refreshKeepaState();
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

// ============================================================
// 利益の計算（chrome.storage.local の rd_selling に置く。sidepanel.js が読む）
// 値のそろえ方は、サイドパネルと同じもの（lib/cost-calculator.js の normalizeSellingSettings）を使う
// ============================================================
const sellingForm = document.getElementById("rd-selling-form");
const sellingSaved = document.getElementById("rd-selling-saved");
const sellMethodRadios = document.querySelectorAll('input[name="rd-sell-method"]');
const sellingInputs = {
  targetRate: document.getElementById("rd-target-rate"),
  minProfit: document.getElementById("rd-min-profit"),
  fbaCost: document.getElementById("rd-fba-cost"),
  fbmCost: document.getElementById("rd-fbm-cost"),
};
let sellingSavedTimer = null;

function showSellingSettings(settings) {
  sellMethodRadios.forEach((radio) => { radio.checked = radio.value === settings.sellMethod; });
  for (const [key, input] of Object.entries(sellingInputs)) {
    // 経費の 0円は、空欄（薄い 0）で出す。目標の 0 は「利益 0円まで」の意味なので、そのまま出す
    input.value = settings[key] === null || (settings[key] === 0 && key.endsWith("Cost")) ? "" : settings[key];
  }
}

chrome.storage.local.get("rd_selling").then(({ rd_selling: saved }) => showSellingSettings(normalizeSellingSettings(saved)));

/** 欄の値を範囲に収めて保存し、保存した値を返す */
function saveSellingSettings() {
  const values = { sellMethod: document.querySelector('input[name="rd-sell-method"]:checked')?.value };
  for (const [key, input] of Object.entries(sellingInputs)) {
    const raw = parseFloat(input.value);
    values[key] = Number.isFinite(raw) ? Math.min(Number(input.max), Math.max(0, raw)) : null;
  }
  const settings = normalizeSellingSettings(values);
  chrome.storage.local.set({ rd_selling: settings }).then(() => {
    sellingSaved.hidden = false;
    clearTimeout(sellingSavedTimer);
    sellingSavedTimer = setTimeout(() => { sellingSaved.hidden = true; }, 2000);
  });
  return settings;
}

// 打つたびに保存する（打ってすぐタブを閉じたり切り替えたりしても、残るように）。
// 範囲に収めた値を欄に出すのは、打ち終わってから
sellingForm.addEventListener("input", saveSellingSettings);
sellingForm.addEventListener("change", () => showSellingSettings(saveSellingSettings()));

// ============================================================
// Keepa API 連携（任意・optional_host_permissions で必要な人だけ許可を取る）
// ============================================================
const KEEPA_API_ORIGIN = "https://api.keepa.com/*";
const keepaBadge = document.getElementById("rd-keepa-badge");
const keepaStateText = document.getElementById("rd-keepa-state");
const keepaKeyInput = document.getElementById("rd-keepa-key-input");
const keepaSaveBtn = document.getElementById("rd-keepa-save-btn");
const keepaTestBtn = document.getElementById("rd-keepa-test-btn");
const keepaDisconnectRow = document.getElementById("rd-keepa-disconnect-row");
const keepaDisconnectBtn = document.getElementById("rd-keepa-disconnect-btn");
const keepaDisconnectHint = document.getElementById("rd-keepa-disconnect-hint");
const keepaStatusDiv = document.getElementById("rd-keepa-status");
const keepaModeRadios = document.querySelectorAll('input[name="rd-keepa-mode"]');
const keepaModeSaved = document.getElementById("rd-keepa-mode-saved");

chrome.storage.local.get("keepa_include_buybox").then(({ keepa_include_buybox: includeBuyBox }) => {
  const mode = includeBuyBox === true ? "buybox" : "standard";
  keepaModeRadios.forEach((radio) => { radio.checked = radio.value === mode; });
});

keepaModeRadios.forEach((radio) => {
  radio.addEventListener("change", async () => {
    if (!radio.checked) return;
    await chrome.storage.local.set({ keepa_include_buybox: radio.value === "buybox" });
    if (keepaModeSaved) {
      keepaModeSaved.hidden = false;
      setTimeout(() => { keepaModeSaved.hidden = true; }, 2000);
    }
  });
});

function showKeepaStatus(message, type) {
  if (!keepaStatusDiv) return;
  keepaStatusDiv.textContent = message;
  keepaStatusDiv.hidden = false;
  keepaStatusDiv.className = `rd-status rd-status-${type}`;
  if (type === "success") {
    setTimeout(() => {
      keepaStatusDiv.hidden = true;
    }, 5000);
  }
}

async function refreshKeepaState() {
  if (!keepaBadge || !keepaStateText) return;
  let status = { configured: false, hasPermission: false, enabled: false };
  try {
    status = await chrome.runtime.sendMessage({ type: "GET_KEEPA_STATUS" });
  } catch (err) {
    console.error("ResearchDeck: Keepa 連携の状態を読み込めませんでした -", err);
  }

  if (status && status.enabled) {
    const tokenText = typeof status.tokensLeft === "number"
      ? `残りトークン: ${status.tokensLeft.toLocaleString("ja-JP")}`
      : "連携が有効です";
    keepaBadge.textContent = "連携しています";
    keepaBadge.className = "rd-badge rd-badge-ok";
    keepaStateText.textContent = tokenText;
    keepaKeyInput.placeholder = "保存済み（キーを変更するときだけ新しく入力）";
    keepaSaveBtn.textContent = "キーを更新する";
    keepaTestBtn.hidden = false;
    keepaDisconnectRow.hidden = false;
    keepaDisconnectHint.hidden = false;
  } else if (status && status.configured && !status.hasPermission) {
    keepaBadge.textContent = "通信許可が必要";
    keepaBadge.className = "rd-badge rd-badge-warn";
    keepaStateText.textContent = "Keepa への通信許可がオフです。「接続と残トークンを確認」で許可し直せます。";
    keepaKeyInput.placeholder = "保存済み（キーを変更するときだけ新しく入力）";
    keepaSaveBtn.textContent = "キーを更新する";
    keepaTestBtn.hidden = false;
    keepaDisconnectRow.hidden = false;
    keepaDisconnectHint.hidden = false;
  } else {
    keepaBadge.textContent = "未連携（標準推定を使用）";
    keepaBadge.className = "rd-badge";
    keepaStateText.textContent = "未設定でも標準のランキング推定が使えます。";
    keepaKeyInput.placeholder = "Keepa の API キーを貼り付け";
    keepaSaveBtn.textContent = "Keepaと連携する";
    keepaTestBtn.hidden = true;
    keepaDisconnectRow.hidden = true;
    keepaDisconnectHint.hidden = true;
  }
}

if (keepaSaveBtn) {
  keepaSaveBtn.addEventListener("click", async () => {
    const apiKey = keepaKeyInput.value.trim();
    if (!apiKey) {
      showKeepaStatus("Keepa API キーを入力してください。", "error");
      keepaKeyInput.focus();
      return;
    }

    keepaSaveBtn.disabled = true;
    showKeepaStatus("Keepa（api.keepa.com）への通信許可を確認しています…", "info");
    try {
      const granted = await chrome.permissions.request({ origins: [KEEPA_API_ORIGIN] });
      if (!granted) {
        showKeepaStatus("Keepa への通信が許可されなかったため、連携を中止しました。", "error");
        return;
      }

      showKeepaStatus("Keepa API キーを確認しています…", "info");
      const result = await chrome.runtime.sendMessage({ type: "SAVE_KEEPA_KEY", apiKey });
      if (result && result.success) {
        keepaKeyInput.value = "";
        const refill = result.refillRate ? `（補充: ${result.refillRate}/分）` : "";
        showKeepaStatus(`Keepa と連携しました。残りトークン: ${Number(result.tokensLeft).toLocaleString("ja-JP")}${refill}`, "success");
      } else {
        showKeepaStatus(result && result.error ? result.error : "Keepa と連携できませんでした。", "error");
      }
    } catch (err) {
      showKeepaStatus(`連携できませんでした: ${err.message}`, "error");
    } finally {
      keepaSaveBtn.disabled = false;
      await refreshKeepaState();
    }
  });
}

if (keepaTestBtn) {
  keepaTestBtn.addEventListener("click", async () => {
    keepaTestBtn.disabled = true;
    showKeepaStatus("Keepa への接続と残りトークンを確認しています…", "info");
    try {
      const hasPerm = await chrome.permissions.contains({ origins: [KEEPA_API_ORIGIN] });
      if (!hasPerm) {
        const granted = await chrome.permissions.request({ origins: [KEEPA_API_ORIGIN] });
        if (!granted) {
          showKeepaStatus("Keepa への通信許可が拒否されました。", "error");
          return;
        }
      }
      const result = await chrome.runtime.sendMessage({ type: "TEST_KEEPA_CONNECTION" });
      if (result && result.success) {
        const refill = result.refillRate ? `（補充: ${result.refillRate}/分）` : "";
        showKeepaStatus(`Keepa に接続できました。残りトークン: ${Number(result.tokensLeft).toLocaleString("ja-JP")}${refill}`, "success");
      } else {
        showKeepaStatus(result && result.error ? result.error : "Keepa への接続を確認できませんでした。", "error");
      }
    } catch (err) {
      showKeepaStatus(`確認中にエラーが発生しました: ${err.message}`, "error");
    } finally {
      keepaTestBtn.disabled = false;
      await refreshKeepaState();
    }
  });
}

if (keepaDisconnectBtn) {
  keepaDisconnectBtn.addEventListener("click", async () => {
    if (!confirm("保存した Keepa API キーとキャッシュを削除し、Keepa への通信許可も取り消します。よろしいですか？")) return;
    keepaDisconnectBtn.disabled = true;
    try {
      await chrome.runtime.sendMessage({ type: "DISCONNECT_KEEPA" });
      try {
        await chrome.permissions.remove({ origins: [KEEPA_API_ORIGIN] });
      } catch {
        // すでに権限が無い場合は無視
      }
      keepaKeyInput.value = "";
      keepaModeRadios.forEach((radio) => { radio.checked = radio.value === "standard"; });
      showKeepaStatus("Keepa 連携を解除しました。", "success");
    } catch (err) {
      showKeepaStatus(`解除できませんでした: ${err.message}`, "error");
    } finally {
      keepaDisconnectBtn.disabled = false;
      await refreshKeepaState();
    }
  });
}

// ============================================================
// 追加対応サイト（任意・optional_host_permissions + scripting 動的登録）
// ============================================================
const optionalSitesListEl = document.getElementById("rd-optional-sites-list");
const optionalSitesStatusDiv = document.getElementById("rd-optional-sites-status");

function showOptionalSitesStatus(message, type) {
  if (!optionalSitesStatusDiv) return;
  optionalSitesStatusDiv.textContent = message;
  optionalSitesStatusDiv.hidden = false;
  optionalSitesStatusDiv.className = `rd-status rd-status-${type}`;
  if (type === "success") {
    setTimeout(() => {
      optionalSitesStatusDiv.hidden = true;
    }, 6000);
  }
}

async function refreshOptionalSites() {
  if (!optionalSitesListEl || typeof OPTIONAL_SITES === "undefined") return;

  let statusMap = new Map();
  try {
    const res = await chrome.runtime.sendMessage({ type: "GET_OPTIONAL_SITES_STATUS" });
    if (res && Array.isArray(res.sites)) {
      statusMap = new Map(res.sites.map((s) => [s.id, s]));
    }
  } catch (err) {
    console.error("ResearchDeck: 追加対応サイトの状態を読み込めませんでした -", err);
  }

  // background からの応答が空だった場合でも権限状態だけは直接確認する
  optionalSitesListEl.textContent = "";
  for (const site of OPTIONAL_SITES) {
    let enabled = false;
    const state = statusMap.get(site.id);
    if (state) {
      enabled = Boolean(state.enabled);
    } else {
      try {
        enabled = await chrome.permissions.contains({ origins: site.origins });
      } catch {
        enabled = false;
      }
    }

    const row = document.createElement("div");
    row.className = "rd-site-row";

    const head = document.createElement("div");
    head.className = "rd-site-head";

    const nameWrap = document.createElement("div");
    nameWrap.className = "rd-site-name-wrap";

    const nameEl = document.createElement("span");
    nameEl.className = "rd-site-name";
    nameEl.textContent = site.name;

    const catEl = document.createElement("span");
    catEl.className = "rd-site-cat";
    catEl.textContent = site.category;

    const badgeEl = document.createElement("span");
    badgeEl.className = enabled ? "rd-badge rd-badge-ok" : "rd-badge";
    badgeEl.textContent = enabled ? "有効" : "オフ";

    nameWrap.append(nameEl, catEl, badgeEl);

    const actionBtn = document.createElement("button");
    actionBtn.type = "button";
    actionBtn.className = enabled ? "rd-btn rd-btn-sm rd-btn-danger" : "rd-btn rd-btn-sm rd-btn-primary";
    actionBtn.textContent = enabled ? "無効にする" : "有効にする";
    actionBtn.addEventListener("click", () => toggleOptionalSite(site, !enabled, actionBtn));

    head.append(nameWrap, actionBtn);

    const descEl = document.createElement("p");
    descEl.className = "rd-site-desc";
    descEl.textContent = `${site.description}（対象: ${site.domainLabel}）`;

    row.append(head, descEl);
    if (site.notice) {
      const noticeEl = document.createElement("p");
      noticeEl.className = "rd-site-desc rd-site-notice";
      noticeEl.textContent = `注意: ${site.notice}`;
      row.append(noticeEl);
    }
    optionalSitesListEl.append(row);
  }
}

async function toggleOptionalSite(site, enable, button) {
  button.disabled = true;
  try {
    if (enable) {
      showOptionalSitesStatus(`${site.name}（${site.domainLabel}）の読み取り許可を確認しています…`, "info");
      // 必ずクリックのユーザー操作起点で権限リクエストを実行する
      const granted = await chrome.permissions.request({ origins: site.origins });
      if (!granted) {
        showOptionalSitesStatus(`${site.name} の読み取りが許可されなかったため、有効化を中止しました。`, "error");
        return;
      }
      const res = await chrome.runtime.sendMessage({ type: "SYNC_OPTIONAL_SITES" });
      if (res && res.success) {
        showOptionalSitesStatus(`${site.name} を有効にしました。すでに開いている商品ページは再読み込みすると反映されます。`, "success");
      } else {
        showOptionalSitesStatus(`${site.name} のスクリプト登録に失敗しました: ${res?.error || "不明なエラー"}`, "error");
      }
    } else {
      showOptionalSitesStatus(`${site.name} を無効にしています…`, "info");
      try {
        await chrome.permissions.remove({ origins: site.origins });
      } catch {
        // すでに権限が無い場合はそのまま同期に進む
      }
      await chrome.runtime.sendMessage({ type: "SYNC_OPTIONAL_SITES" });
      showOptionalSitesStatus(`${site.name} を無効にし、ページ読み取り許可を取り消しました。`, "success");
    }
  } catch (err) {
    showOptionalSitesStatus(`設定を変更できませんでした: ${err.message}`, "error");
  } finally {
    button.disabled = false;
    await refreshOptionalSites();
  }
}

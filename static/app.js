const $ = (selector, root = document) => root.querySelector(selector);
const $$ = (selector, root = document) => [...root.querySelectorAll(selector)];

async function api(path, options = {}) {
  const response = await fetch(path, {
    ...options,
    headers: { "Content-Type": "application/json", ...(options.headers || {}) },
  });
  if (!response.ok) {
    let detail = `Request failed (${response.status})`;
    try { detail = (await response.json()).detail || detail; } catch {}
    throw new Error(detail);
  }
  return response.json();
}

function toast(message, type = "") {
  const node = document.createElement("div");
  node.className = `toast ${type}`;
  node.textContent = message;
  $("#toast-stack").appendChild(node);
  setTimeout(() => node.remove(), 4200);
}

function escapeHtml(value) {
  return String(value ?? "").replace(/[&<>"']/g, char => ({ "&":"&amp;", "<":"&lt;", ">":"&gt;", '"':"&quot;", "'":"&#039;" }[char]));
}

function relativeTime(iso) {
  if (!iso) return "";
  const diff = Math.max(0, Date.now() - new Date(iso).getTime());
  const minutes = Math.floor(diff / 60000);
  if (minutes < 1) return "Just now";
  if (minutes < 60) return `${minutes}m ago`;
  const hours = Math.floor(minutes / 60);
  if (hours < 24) return `${hours}h ago`;
  return new Date(iso).toLocaleDateString();
}

function goToPage(page) {
  $$(".page").forEach(el => el.classList.toggle("active", el.id === page));
  $$(".nav-item").forEach(el => el.classList.toggle("active", el.dataset.page === page));
  const load = pageLoaders[page];
  if (load) load();
  window.scrollTo({ top: 0 });
}

$$(".nav-item[data-page]").forEach(button => button.addEventListener("click", () => goToPage(button.dataset.page)));
$$("[data-go]").forEach(button => button.addEventListener("click", () => goToPage(button.dataset.go)));

window.addEventListener("keydown", event => {
  if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === "k") {
    event.preventDefault();
    $("#global-search").focus();
  }
});

const pageLoaders = {};

const cloud = { config: null, session: null, user: null };
const authCaptcha = { token: null, widgetId: null, scriptPromise: null };
const cloudSessionKey = "bbotbay.auth.session.v1";
let authMode = "signin";

function setCloudStatus(message) {
  const status = $("#cloud-status");
  if (status) status.textContent = message;
}

function syncAccountUI() {
  const button = $("#account-button");
  const help = $("#cloud-status");
  const backup = $("#cloud-backup");
  const restore = $("#cloud-restore");
  if (button) button.textContent = cloud.user ? `${cloud.user.email} · Account` : "Local workspace · Sign in";
  if (help) {
    help.textContent = !cloud.config?.configured
      ? "Cloud sign-in is not configured."
      : cloud.user
        ? `Signed in as ${cloud.user.email}.`
        : "Sign in to enable private cloud backups.";
  }
  if (backup) backup.disabled = !cloud.config?.configured || !cloud.user;
  if (restore) restore.disabled = !cloud.config?.configured || !cloud.user;
}

function clearCloudSession() {
  cloud.session = null;
  cloud.user = null;
  sessionStorage.removeItem(cloudSessionKey);
  syncAccountUI();
}

function saveCloudSession(session) {
  if (!session?.access_token || !session?.refresh_token) throw new Error("Supabase did not return a valid sign-in session.");
  const expiresAt = session.expires_at || Math.floor(Date.now() / 1000) + (session.expires_in || 3600);
  cloud.session = { ...session, expires_at: expiresAt };
  sessionStorage.setItem(cloudSessionKey, JSON.stringify(cloud.session));
  return cloud.session;
}

function removeAuthCaptcha() {
  if (authCaptcha.widgetId && window.turnstile) window.turnstile.remove(authCaptcha.widgetId);
  authCaptcha.widgetId = null;
  authCaptcha.token = null;
}

function resetAuthCaptcha() {
  authCaptcha.token = null;
  if (authCaptcha.widgetId && window.turnstile) window.turnstile.reset(authCaptcha.widgetId);
}

function loadTurnstile() {
  if (window.turnstile) return Promise.resolve();
  if (authCaptcha.scriptPromise) return authCaptcha.scriptPromise;
  authCaptcha.scriptPromise = new Promise((resolve, reject) => {
    const script = document.createElement("script");
    script.src = "https://challenges.cloudflare.com/turnstile/v0/api.js?render=explicit";
    script.async = true;
    script.defer = true;
    script.onload = () => {
      if (window.turnstile) resolve();
      else {
        authCaptcha.scriptPromise = null;
        reject(new Error("The CAPTCHA service did not initialize. Please try again."));
      }
    };
    script.onerror = () => {
      authCaptcha.scriptPromise = null;
      reject(new Error("Could not load CAPTCHA. Check your internet connection and try again."));
    };
    document.head.appendChild(script);
  });
  return authCaptcha.scriptPromise;
}

async function renderAuthCaptcha(modal) {
  const siteKey = cloud.config?.captcha_site_key;
  const container = $("#auth-captcha", modal);
  if (!siteKey || !container) return;
  try {
    await loadTurnstile();
    if (!container.isConnected) return;
    authCaptcha.widgetId = window.turnstile.render(container, {
      sitekey: siteKey,
      callback: token => { authCaptcha.token = token; },
      "expired-callback": () => { authCaptcha.token = null; },
      "error-callback": () => {
        authCaptcha.token = null;
        showAuthMessage("CAPTCHA verification failed. Please try again.", true);
      },
    });
  } catch (error) {
    showAuthMessage(error.message, true);
  }
}

function getAuthCaptchaToken() {
  if (!cloud.config?.captcha_site_key) return undefined;
  if (!authCaptcha.token) throw new Error("Complete the CAPTCHA check before continuing.");
  return authCaptcha.token;
}

async function supabaseRequest(path, { method = "GET", body, session, headers = {}, redirectTo, captchaToken } = {}) {
  if (!cloud.config?.configured) throw new Error("Cloud sign-in is not configured for this app.");
  const requestHeaders = { apikey: cloud.config.publishable_key, ...headers };
  if (body !== undefined) requestHeaders["Content-Type"] = "application/json";
  if (session?.access_token) requestHeaders.Authorization = `Bearer ${session.access_token}`;
  const url = new URL(path, cloud.config.url);
  if (redirectTo) url.searchParams.set("redirect_to", redirectTo);
  const requestBody = captchaToken && body && typeof body === "object"
    ? { ...body, gotrue_meta_security: { captcha_token: captchaToken } }
    : body;
  const response = await fetch(url, {
    method,
    headers: requestHeaders,
    body: requestBody === undefined ? undefined : JSON.stringify(requestBody),
  });
  const responseBody = await response.text();
  const payload = responseBody ? JSON.parse(responseBody) : null;
  if (!response.ok) {
    const message = payload?.msg || payload?.message || payload?.error_description || payload?.hint || payload?.details;
    throw new Error(message || `Supabase request failed (${response.status}).`);
  }
  return payload;
}

async function refreshCloudSession() {
  if (!cloud.session?.refresh_token) {
    clearCloudSession();
    throw new Error("Your session expired. Sign in again to continue.");
  }
  try {
    const refreshed = await supabaseRequest("/auth/v1/token?grant_type=refresh_token", {
      method: "POST",
      body: { refresh_token: cloud.session.refresh_token },
    });
    return saveCloudSession(refreshed);
  } catch (error) {
    clearCloudSession();
    throw new Error(`Could not refresh your session. Sign in again. ${error.message}`);
  }
}

async function activeCloudSession() {
  if (!cloud.user || !cloud.session) throw new Error("Sign in to your account before using cloud backup.");
  if (cloud.session.expires_at <= Math.floor(Date.now() / 1000) + 60) await refreshCloudSession();
  return cloud.session;
}

async function currentCloudUser() {
  const session = await activeCloudSession();
  try {
    const user = await supabaseRequest("/auth/v1/user", { session });
    if (!user?.id || !(user.email_confirmed_at || user.confirmed_at)) {
      throw new Error("Verify your email address before using cloud backup.");
    }
    cloud.user = user;
    syncAccountUI();
    return user;
  } catch (error) {
    clearCloudSession();
    if (/verify your email/i.test(error.message)) throw error;
    throw new Error(`Could not validate your Supabase session. Sign in again. ${error.message}`);
  }
}

async function loadCloudConfig() {
  try {
    cloud.config = await api("/api/supabase/config");
    const fragment = new URLSearchParams(window.location.hash.slice(1));
    const accessToken = fragment.get("access_token");
    const refreshToken = fragment.get("refresh_token");
    const recovery = fragment.get("type") === "recovery";
    const authError = fragment.get("error_description") || fragment.get("error");
    if (authError) {
      window.history.replaceState(null, "", window.location.pathname + window.location.search);
      toast(`Email verification failed: ${authError}`, "error");
    }
    if (accessToken && refreshToken) {
      saveCloudSession({
        access_token: accessToken,
        refresh_token: refreshToken,
        expires_in: Number(fragment.get("expires_in")) || 3600,
      });
      window.history.replaceState(null, "", window.location.pathname + window.location.search);
      if (recovery) authMode = "update";
    } else {
      try {
        const saved = sessionStorage.getItem(cloudSessionKey);
        if (saved) cloud.session = JSON.parse(saved);
      } catch {
        clearCloudSession();
      }
    }
    if (cloud.session) {
      try {
        await currentCloudUser();
      } catch (error) {
        if (authMode !== "update") clearCloudSession();
        else cloud.user = null;
      }
    }
    syncAccountUI();
    if (recovery) openAccountModal("update");
  } catch (error) {
    cloud.config = { configured: false };
    syncAccountUI();
    setCloudStatus(error.message);
  }
}

function openAccountModal(mode = "signin") {
  removeAuthCaptcha();
  authMode = mode;
  const modal = $("#modal");
  const modalRoot = $("#modal-backdrop");
  if (cloud.user && mode === "signin") {
    modal.innerHTML = `<div class="account-dialog"><div class="account-heading"><img src="/static/brand.svg" alt=""><div><h2>Your BbotBay account</h2><p id="account-modal-email"></p></div></div><p class="help-text">Your video library and content plans stay on this computer unless you choose to back them up.</p><div class="modal-actions"><button class="secondary-button" id="account-signout" type="button">Sign out</button><button class="primary-button" data-close type="button">Done</button></div></div>`;
    $("#account-modal-email").textContent = cloud.user.email || "";
    modalRoot.hidden = false;
    $("[data-close]", modal).addEventListener("click", closeModal);
    $("#account-signout").addEventListener("click", async () => {
      try {
        await supabaseRequest("/auth/v1/logout", { method: "POST", session: cloud.session });
        clearCloudSession();
        closeModal();
        toast("Signed out", "success");
      } catch (error) { toast(error.message, "error"); }
    });
    return;
  }

  const updatingPassword = mode === "update";
  const isRecovery = mode === "reset";
  modal.innerHTML = `<div class="account-dialog">
    <button class="icon-button modal-close" type="button" aria-label="Close">×</button>
    <div class="account-heading"><img src="/static/brand.svg" alt=""><div><h2>${updatingPassword ? "Choose a new password" : "Welcome to BbotBay"}</h2><p>${updatingPassword ? "Finish resetting your account password." : "Use your email to sign in and back up your workspace."}</p></div></div>
    ${updatingPassword ? "" : `<div class="auth-switch" role="tablist" aria-label="Account action"><button type="button" data-auth-mode="signin">Sign in</button><button type="button" data-auth-mode="signup">Create account</button><button type="button" data-auth-mode="reset">Reset password</button></div>`}
    <form class="modal-form" id="account-form">
      ${updatingPassword ? "" : `<label>Email address<input name="email" type="email" autocomplete="email" maxlength="254" required></label>`}
      ${isRecovery ? "" : `<label>${updatingPassword ? "New password" : "Password"}<input name="password" type="password" autocomplete="${updatingPassword ? "new-password" : "current-password"}" minlength="8" maxlength="128" required></label>`}
      ${mode === "signup" || updatingPassword ? `<label>Confirm password<input name="password_confirm" type="password" autocomplete="new-password" minlength="8" maxlength="128" required></label>` : ""}
      ${!updatingPassword && cloud.config?.captcha_site_key ? `<div id="auth-captcha" class="auth-captcha"></div>` : ""}
      <button class="primary-button" type="submit">${updatingPassword ? "Save new password" : isRecovery ? "Email reset link" : mode === "signup" ? "Create account" : "Sign in"}</button>
      <p id="auth-message" class="auth-message" role="status" aria-live="polite"></p>
    </form>
  </div>`;
  modalRoot.hidden = false;
  $(".modal-close", modal).addEventListener("click", closeModal);
  $$("[data-auth-mode]", modal).forEach(button => {
    button.classList.toggle("active", button.dataset.authMode === mode);
    button.addEventListener("click", () => openAccountModal(button.dataset.authMode));
  });
  $("#account-form").addEventListener("submit", submitAccountForm);
  renderAuthCaptcha(modal);
  $("[name=email]", modal)?.focus();
}

function showAuthMessage(message, isError = false) {
  const element = $("#auth-message");
  if (!element) return;
  element.textContent = message;
  element.classList.toggle("error", isError);
}

async function submitAccountForm(event) {
  event.preventDefault();
  const form = event.currentTarget;
  const values = Object.fromEntries(new FormData(form));
  const submit = $("button[type=submit]", form);
  let captchaToken;
  submit.disabled = true;
  showAuthMessage("Please wait…");
  try {
    if (authMode === "signup" || authMode === "update") {
      if (values.password !== values.password_confirm) throw new Error("The passwords do not match.");
      if (values.password.length < 8) throw new Error("Use a password with at least 8 characters.");
    }
    if (["signup", "signin", "reset"].includes(authMode)) captchaToken = getAuthCaptchaToken();
    if (authMode === "signup") {
      const result = await supabaseRequest("/auth/v1/signup", {
        method: "POST",
        body: {
          email: values.email,
          password: values.password,
        },
        redirectTo: window.location.origin + window.location.pathname,
        captchaToken,
      });
      if (result.access_token) {
        saveCloudSession(result);
        const user = await currentCloudUser();
        if (user.email_confirmed_at || user.confirmed_at) {
          closeModal();
          toast("Account created and email verified.", "success");
        }
      } else {
        showAuthMessage("Check your inbox for a verification link, then return here to sign in.");
      }
    } else if (authMode === "signin") {
      const result = await supabaseRequest("/auth/v1/token?grant_type=password", {
        method: "POST",
        body: { email: values.email, password: values.password },
        captchaToken,
      });
      saveCloudSession(result);
      const user = await currentCloudUser();
      if (!(user.email_confirmed_at || user.confirmed_at)) {
        clearCloudSession();
        throw new Error("Verify your email address before signing in.");
      }
      closeModal();
      toast("Signed in. Your workspace stays local until you back it up.", "success");
    } else if (authMode === "reset") {
      await supabaseRequest("/auth/v1/recover", {
        method: "POST",
        body: { email: values.email },
        redirectTo: window.location.origin + window.location.pathname,
        captchaToken,
      });
      showAuthMessage("If that email has an account, a password reset link is on its way.");
    } else if (authMode === "update") {
      const session = await activeCloudSession();
      await supabaseRequest("/auth/v1/user", {
        method: "PUT",
        session,
        body: { password: values.password },
      });
      closeModal();
      toast("Password updated. You can sign in with the new password.", "success");
    }
    syncAccountUI();
  } catch (error) {
    showAuthMessage(error.message, true);
  } finally {
    if (captchaToken) resetAuthCaptcha();
    if (submit.isConnected) submit.disabled = false;
  }
}

async function saveCloudBackup() {
  try {
    const user = await currentCloudUser();
    const snapshot = await api("/api/workspace/export");
    if (new Blob([JSON.stringify(snapshot)]).size > 2_000_000) throw new Error("This workspace is too large for a single cloud backup.");
    const session = await activeCloudSession();
    await supabaseRequest("/rest/v1/workspace_snapshots?on_conflict=user_id", {
      method: "POST",
      session,
      headers: { Prefer: "resolution=merge-duplicates,return=representation" },
      body: { user_id: user.id, snapshot, updated_at: new Date().toISOString() },
    });
    setCloudStatus(`Backup saved to your account at ${new Date().toLocaleTimeString()}.`);
    toast("Private cloud backup saved.", "success");
  } catch (error) {
    toast(error.message, "error");
  }
}

async function restoreCloudBackup() {
  if (!confirm("Restore your cloud backup? This replaces the local video library and content plans.")) return;
  try {
    const user = await currentCloudUser();
    const session = await activeCloudSession();
    const rows = await supabaseRequest(`/rest/v1/workspace_snapshots?select=snapshot,updated_at&user_id=eq.${encodeURIComponent(user.id)}&limit=1`, { session });
    if (!Array.isArray(rows) || !rows.length) throw new Error("No cloud backup was found for this account.");
    const snapshot = rows[0].snapshot;
    if (snapshot?.schema_version !== 1 || !Array.isArray(snapshot.videos) || !Array.isArray(snapshot.content_items)) {
      throw new Error("This cloud backup is not a supported BbotBay workspace.");
    }
    const result = await api("/api/workspace/import", { method: "POST", body: JSON.stringify(snapshot) });
    setCloudStatus(`Restored backup from ${new Date(rows[0].updated_at).toLocaleString()}.`);
    closeModal();
    loadVideos();
    loadPlanner();
    loadDashboard();
    toast(`Restored ${result.videos} videos and ${result.content_items} content plans.`, "success");
  } catch (error) {
    toast(error.message, "error");
  }
}

$("#account-button").addEventListener("click", () => openAccountModal());
$("#account-open").addEventListener("click", () => openAccountModal());
$("#cloud-backup").addEventListener("click", saveCloudBackup);
$("#cloud-restore").addEventListener("click", restoreCloudBackup);

async function loadDashboard() {
  try {
    const data = await api("/api/dashboard");
    $("#backend-dot").className = "online";
    $("#backend-label").textContent = "Backend online";
    $("#backend-card-status").textContent = "Ready";
    $("#backend-led").className = "status-led online";
    $("#video-count").textContent = data.counts.videos;
    $("#content-count").textContent = data.counts.content;
    $("#task-count").textContent = data.counts.tasks;
    $("#app-version").textContent = data.app_version;

    const aiLed = $("#ai-led");
    $("#ai-card-status").textContent = data.ollama.running ? "Ollama connected" : "Ollama offline";
    aiLed.className = `status-led ${data.ollama.running ? "online" : "offline"}`;
    $(".nav-status").style.background = data.ollama.running ? "var(--green)" : "var(--subtle)";
    $("#dashboard-model").textContent = data.ollama.selected || (data.ollama.models[0] || "No model selected");
    $("#dashboard-model-help").textContent = data.ollama.running ? `${data.ollama.models.length} local model${data.ollama.models.length === 1 ? "" : "s"} available` : "Start Ollama to detect local models";

    $("#browser-card-status").textContent = data.browser.compatible ? "Edge ready" : "Setup needed";
    $("#browser-led").className = `status-led ${data.browser.compatible ? "online" : "offline"}`;

    const activity = $("#recent-activity");
    activity.innerHTML = data.recent.length ? data.recent.map(row => `
      <div class="activity-row">
        <div class="activity-dot">${row.category === "AI" ? "✦" : row.category === "Browser" ? "◎" : "·"}</div>
        <div><strong>${escapeHtml(row.description)}</strong><small>${escapeHtml(row.category)} · ${relativeTime(row.created_at)}</small></div>
        <span class="activity-severity ${row.success ? "" : "error"}">${row.success ? "Success" : "Error"}</span>
      </div>`).join("") : `<div class="loading-row">No activity recorded yet</div>`;
  } catch (error) {
    $("#backend-dot").className = "offline";
    $("#backend-label").textContent = "Backend offline";
    $("#backend-card-status").textContent = "Unavailable";
    $("#backend-led").className = "status-led offline";
  }
}
pageLoaders.dashboard = loadDashboard;

async function loadAssistant() {
  try {
    const status = await api("/api/ai/status");
    const select = $("#assistant-model");
    const settingsSelect = $("#settings-model");
    const options = status.models.map(model => `<option value="${escapeHtml(model)}">${escapeHtml(model)}</option>`).join("");
    select.innerHTML = `<option value="">${status.running ? "Choose model" : "Ollama offline"}</option>${options}`;
    settingsSelect.innerHTML = `<option value="">No model selected</option>${options}`;
    if (status.selected) {
      select.value = status.selected;
      settingsSelect.value = status.selected;
    }
  } catch (error) {
    toast(error.message, "error");
  }
}
pageLoaders.assistant = loadAssistant;

$("#chat-form").addEventListener("submit", async event => {
  event.preventDefault();
  const input = $("#chat-input");
  const message = input.value.trim();
  if (!message) return;
  const messages = $("#chat-messages");
  $(".empty-chat", messages)?.remove();
  messages.insertAdjacentHTML("beforeend", `<div class="message user"><div class="message-content">${escapeHtml(message)}</div></div>`);
  input.value = "";
  messages.scrollTop = messages.scrollHeight;
  const pending = document.createElement("div");
  pending.className = "message";
  pending.innerHTML = `<div class="message-content">Thinking…</div>`;
  messages.appendChild(pending);
  try {
    const data = await api("/api/ai/chat", { method:"POST", body:JSON.stringify({ message, model: $("#assistant-model").value }) });
    pending.remove();
    messages.insertAdjacentHTML("beforeend", `<div class="message"><div class="message-content">${escapeHtml(data.answer)}</div></div>`);
  } catch (error) {
    pending.remove();
    messages.insertAdjacentHTML("beforeend", `<div class="message"><div class="message-content">${escapeHtml(error.message)}</div></div>`);
  }
  messages.scrollTop = messages.scrollHeight;
});

$("#new-chat").addEventListener("click", () => {
  $("#chat-messages").innerHTML = `<div class="empty-chat"><div class="empty-orb">✦</div><h2>What are we working on?</h2><p>Start a fresh local AI conversation.</p></div>`;
});

$("#chat-input").addEventListener("keydown", event => {
  if (event.key === "Enter" && !event.shiftKey) {
    event.preventDefault();
    $("#chat-form").requestSubmit();
  }
});

async function loadBrowser() {
  try {
    const status = await api("/api/browser/status");
    const live = $("#browser-live");
    live.textContent = status.compatible ? "Ready" : "Setup needed";
    live.className = `live-badge ${status.compatible ? "online" : "offline"}`;
    $("#browser-diagnostics").innerHTML = `
      ${diagnostic("Microsoft Edge", status.edge_found ? "Detected" : "Not found", status.edge_path || "Configure edge executable", status.edge_found)}
      ${diagnostic("Edge version", status.edge_version ? "Detected" : "Unavailable", status.edge_version || "Run Microsoft Edge once", !!status.edge_version)}
      ${diagnostic("EdgeDriver", status.driver_found ? "Detected" : "Not found", status.driver_path || "Configure WebDriver executable", status.driver_found)}
      ${diagnostic("Compatibility", status.compatible ? "Ready" : "Incomplete", status.compatible ? "Browser and driver are available" : "Both paths are required", status.compatible)}
    `;
  } catch (error) {
    toast(error.message, "error");
  }
}
pageLoaders.browser = loadBrowser;

function diagnostic(name, state, detail, ok) {
  return `<div class="diagnostic-row"><div><strong>${escapeHtml(name)}</strong><small>${escapeHtml(detail)}</small></div><span class="diagnostic-state ${ok ? "ok" : ""}">${escapeHtml(state)}</span></div>`;
}

$("#browser-form").addEventListener("submit", async event => {
  event.preventDefault();
  const result = $("#browser-result");
  result.className = "test-result";
  result.innerHTML = `<div class="empty-chat"><div class="empty-orb">◎</div><h3>Running browser test</h3><p>Opening the page once and reading its result…</p></div>`;
  try {
    const data = await api("/api/browser/test", { method:"POST", body:JSON.stringify({ url: $("#browser-url").value }) });
    result.className = "test-result success";
    result.innerHTML = `<strong>Page loaded successfully</strong><dl><dt>Page title</dt><dd>${escapeHtml(data.title || "No title")}</dd><dt>Loaded URL</dt><dd>${escapeHtml(data.url)}</dd><dt>Lifecycle</dt><dd>Opened once and closed cleanly</dd></dl>`;
    toast("Browser test completed", "success");
  } catch (error) {
    result.className = "test-result";
    result.innerHTML = `<div class="empty-chat"><div class="empty-orb">!</div><h3>Test could not start</h3><p>${escapeHtml(error.message)}</p></div>`;
    toast(error.message, "error");
  }
  loadBrowser();
});

async function loadVideos() {
  const search = $("#video-search").value;
  const category = $("#video-category").value;
  try {
    const videos = await api(`/api/videos?search=${encodeURIComponent(search)}&category=${encodeURIComponent(category)}`);
    const grid = $("#video-grid");
    grid.innerHTML = videos.length ? videos.map(video => `
      <article class="video-card category-${escapeHtml(video.category.toLowerCase())}">
        <span class="category">${escapeHtml(video.category || "Uncategorized")}</span>
        <h3>${escapeHtml(video.title)}</h3><p>${escapeHtml(video.description || video.notes || "No description")}</p>
        <div class="video-card-actions"><button title="Copy URL" data-copy="${escapeHtml(video.url)}">⧉</button><button title="Open URL" data-open="${escapeHtml(video.url)}">↗</button><button data-edit-video="${video.id}">Edit</button></div>
      </article>`).join("") : `<div class="empty-grid"><strong>No video entries found</strong><span>Add an authorized reference to begin.</span></div>`;
    $$("[data-copy]").forEach(button => button.addEventListener("click", () => { navigator.clipboard.writeText(button.dataset.copy); toast("URL copied", "success"); }));
    $$("[data-open]").forEach(button => button.addEventListener("click", () => window.open(button.dataset.open, "_blank", "noopener")));
    $$("[data-edit-video]").forEach(button => button.addEventListener("click", () => openVideoModal(videos.find(v => v.id == button.dataset.editVideo))));
  } catch (error) {
    toast(error.message, "error");
  }
}
pageLoaders.videos = loadVideos;
$("#video-search").addEventListener("input", debounce(loadVideos, 250));
$("#video-category").addEventListener("change", loadVideos);

function openVideoModal(video = null) {
  const modal = $("#modal");
  modal.innerHTML = `<h2>${video ? "Edit video" : "Add video"}</h2><form class="modal-form" id="video-form">
    <label>Title<input name="title" required maxlength="200" value="${escapeHtml(video?.title || "")}"></label>
    <label>URL<input name="url" type="url" required value="${escapeHtml(video?.url || "")}"></label>
    <label>Description<textarea name="description">${escapeHtml(video?.description || "")}</textarea></label>
    <label>Category<select name="category"><option>Education</option><option>Development</option><option>Design</option><option>Marketing</option><option>Personal</option></select></label>
    <label>Notes<textarea name="notes">${escapeHtml(video?.notes || "")}</textarea></label>
    <div class="modal-actions">${video ? '<button type="button" class="danger-button" id="delete-video">Delete</button>' : ""}<button type="button" class="secondary-button" data-close>Cancel</button><button type="submit" class="primary-button">Save</button></div>
  </form>`;
  $("#modal-backdrop").hidden = false;
  if (video) $("[name=category]", modal).value = video.category || "Education";
  $$("[data-close]", modal).forEach(button => button.addEventListener("click", closeModal));
  if (video) $("#delete-video").addEventListener("click", async () => {
    if (!confirm("Delete this video entry?")) return;
    await api(`/api/videos/${video.id}`, { method:"DELETE" }); closeModal(); loadVideos(); loadDashboard(); toast("Video deleted", "success");
  });
  $("#video-form").addEventListener("submit", async event => {
    event.preventDefault();
    const data = Object.fromEntries(new FormData(event.currentTarget));
    try {
      await api(video ? `/api/videos/${video.id}` : "/api/videos", { method: video ? "PUT" : "POST", body: JSON.stringify(data) });
      closeModal(); loadVideos(); loadDashboard(); toast(video ? "Video updated" : "Video added", "success");
    } catch (error) { toast(error.message, "error"); }
  });
}
$("#add-video").addEventListener("click", () => openVideoModal());

async function loadPlanner() {
  try {
    const items = await api("/api/content");
    const columns = ["Idea","Draft","Ready","Published"];
    $("#planner-board").innerHTML = columns.map(status => {
      const inStatus = items.filter(item => item.status === status);
      return `<article class="planner-column"><h3>${status}<span>${inStatus.length}</span></h3>${inStatus.map(item => `
        <div class="plan-card"><h4>${escapeHtml(item.title)}</h4><p>${escapeHtml(item.description || item.notes || "No description")}</p><footer><span>${escapeHtml(item.publish_date || "No date")}</span><button data-edit-content="${item.id}">Edit</button></footer></div>`).join("")}</article>`;
    }).join("");
    $$("[data-edit-content]").forEach(button => button.addEventListener("click", () => openContentModal(items.find(item => item.id == button.dataset.editContent))));
  } catch (error) { toast(error.message, "error"); }
}
pageLoaders.planner = loadPlanner;

function openContentModal(item = null) {
  let checklist = [];
  if (item?.checklist) { try { checklist = JSON.parse(item.checklist); } catch {} }
  const modal = $("#modal");
  modal.innerHTML = `<h2>${item ? "Edit content plan" : "New content plan"}</h2><form class="modal-form" id="content-form">
    <label>Title<input name="title" required maxlength="200" value="${escapeHtml(item?.title || "")}"></label>
    <label>Description<textarea name="description">${escapeHtml(item?.description || "")}</textarea></label>
    <label>Tags<input name="tags" value="${escapeHtml(item?.tags || "")}" placeholder="tutorial, design, creator"></label>
    <label>Status<select name="status"><option>Idea</option><option>Draft</option><option>Ready</option><option>Published</option></select></label>
    <label>Publish date<input name="publish_date" type="date" value="${escapeHtml(item?.publish_date || "")}"></label>
    <label>Notes<textarea name="notes">${escapeHtml(item?.notes || "")}</textarea></label>
    <label>Checklist (one item per line)<textarea name="checklist">${escapeHtml(checklist.join("\n"))}</textarea></label>
    <div class="modal-actions">${item ? '<button type="button" class="danger-button" id="delete-content">Delete</button>' : ""}<button type="button" class="secondary-button" data-close>Cancel</button><button type="submit" class="primary-button">Save</button></div>
  </form>`;
  $("#modal-backdrop").hidden = false;
  if (item) $("[name=status]", modal).value = item.status;
  $$("[data-close]", modal).forEach(button => button.addEventListener("click", closeModal));
  if (item) $("#delete-content").addEventListener("click", async () => {
    if (!confirm("Delete this content plan?")) return;
    await api(`/api/content/${item.id}`, { method:"DELETE" }); closeModal(); loadPlanner(); loadDashboard(); toast("Content plan deleted", "success");
  });
  $("#content-form").onsubmit = async event => {
    event.preventDefault();
    const data = Object.fromEntries(new FormData(event.currentTarget));
    data.checklist = data.checklist.split("\n").map(line => line.trim()).filter(Boolean);
    try {
      await api(item ? `/api/content/${item.id}` : "/api/content", { method:item ? "PUT" : "POST", body:JSON.stringify(data) });
      closeModal(); loadPlanner(); loadDashboard(); toast(item ? "Content plan updated" : "Content plan created", "success");
    } catch (error) { toast(error.message, "error"); }
  };
}
$("#add-content").addEventListener("click", () => openContentModal());

async function loadTasks() {
  try {
    const tasks = await api("/api/tasks");
    $("#task-list").innerHTML = tasks.length ? tasks.map(task => {
      let detail = task.error || "Ready";
      try { if (task.result) detail = JSON.stringify(JSON.parse(task.result)); } catch {}
      return `<article class="task-row"><div class="task-icon">${task.kind === "url_check" ? "◎" : "⌂"}</div><div><strong>${escapeHtml(task.name)}</strong><small>${escapeHtml(detail)}</small></div><div><div class="progress-track"><i style="width:${task.progress}%"></i></div></div><span class="task-status ${task.status}">${escapeHtml(task.status)}</span></article>`;
    }).join("") : `<div class="empty-grid"><strong>No tasks yet</strong><span>Create a URL check or local project check.</span></div>`;
  } catch (error) { toast(error.message, "error"); }
}
pageLoaders.tasks = loadTasks;

function openTaskModal() {
  const modal = $("#modal");
  modal.innerHTML = `<h2>Create task</h2><form class="modal-form" id="task-form">
    <label>Task name<input name="name" required maxlength="200" placeholder="Check website availability"></label>
    <label>Task type<select name="kind"><option value="url_check">Authorized URL check</option><option value="local_project">Local project check</option></select></label>
    <label>Target<input name="target" required placeholder="https://example.com or C:\\path"></label>
    <div class="modal-actions"><button type="button" class="secondary-button" data-close>Cancel</button><button type="submit" class="primary-button">Start task</button></div>
  </form>`;
  $("#modal-backdrop").hidden = false;
  $$("[data-close]", modal).forEach(button => button.addEventListener("click", closeModal));
  $("#task-form").addEventListener("submit", async event => {
    event.preventDefault();
    const data = Object.fromEntries(new FormData(event.currentTarget));
    try { await api("/api/tasks", { method:"POST", body:JSON.stringify(data) }); closeModal(); loadTasks(); loadDashboard(); toast("Task started", "success"); setTimeout(loadTasks, 2200); } catch (error) { toast(error.message, "error"); }
  });
}
$("#add-task").addEventListener("click", openTaskModal);

async function loadLogs() {
  const search = $("#log-search").value;
  const severity = $("#log-severity").value;
  try {
    const logs = await api(`/api/logs?search=${encodeURIComponent(search)}&severity=${encodeURIComponent(severity)}`);
    $("#log-table").innerHTML = logs.length ? logs.map(row => `<tr><td>${relativeTime(row.created_at)}</td><td>${escapeHtml(row.category)}</td><td class="${row.success ? "" : "error"}">${escapeHtml(row.severity)}</td><td>${escapeHtml(row.description)}</td></tr>`).join("") : `<tr><td colspan="4">No matching activity</td></tr>`;
  } catch (error) { toast(error.message, "error"); }
}
pageLoaders.logs = loadLogs;
$("#log-search").addEventListener("input", debounce(loadLogs, 250));
$("#log-severity").addEventListener("change", loadLogs);
$("#clear-log").addEventListener("click", async () => { if (!confirm("Clear all activity logs?")) return; await api("/api/logs", { method:"DELETE" }); loadLogs(); toast("Activity logs cleared", "success"); });
$("#export-log").addEventListener("click", async () => { const logs = await api("/api/logs"); const blob = new Blob([JSON.stringify(logs, null, 2)], {type:"application/json"}); const link = document.createElement("a"); link.href = URL.createObjectURL(blob); link.download = "bbotbay-activity.json"; link.click(); URL.revokeObjectURL(link.href); toast("Activity exported", "success"); });

async function loadSettings() {
  try {
    const settings = await api("/api/settings");
    document.body.classList.toggle("light", settings.theme === "light");
    $("#theme-segment").classList;
    $$("[data-theme]").forEach(button => button.classList.toggle("active", button.dataset.theme === settings.theme));
    $("#accent-input").value = settings.accent || "#7d8ba6";
    $("#scale-input").value = settings.scale || "100";
    $("#ollama-endpoint").value = settings.ollama_endpoint || "http://127.0.0.1:11434";
    $("#edge-path").value = settings.edge_path || "";
    $("#driver-path").value = settings.driver_path || "";
    document.documentElement.style.setProperty("--accent", settings.accent || "#7d8ba6");
    document.documentElement.style.zoom = `${settings.scale || "100"}%`;
    loadAssistant();
  } catch (error) { toast(error.message, "error"); }
}
pageLoaders.settings = loadSettings;

$$("[data-settings]").forEach(button => button.addEventListener("click", () => {
  $$("[data-settings]").forEach(el => el.classList.toggle("active", el === button));
  $$("[data-settings-panel]").forEach(el => el.classList.toggle("active", el.dataset.settingsPanel === button.dataset.settings));
}));

$$("[data-theme]").forEach(button => button.addEventListener("click", () => {
  $$("[data-theme]").forEach(el => el.classList.toggle("active", el === button));
  document.body.classList.toggle("light", button.dataset.theme === "light");
}));
$("#theme-toggle").addEventListener("click", () => {
  const light = document.body.classList.toggle("light");
  $$("[data-theme]").forEach(button => button.classList.toggle("active", button.dataset.theme === (light ? "light" : "dark")));
});

$("#save-settings").addEventListener("click", async () => {
  const values = {
    theme: $(".segment [class=active]", $("#theme-segment"))?.dataset.theme || (document.body.classList.contains("light") ? "light" : "dark"),
    accent: $("#accent-input").value,
    scale: $("#scale-input").value,
    ollama_endpoint: $("#ollama-endpoint").value,
    ollama_model: $("#settings-model").value,
    edge_path: $("#edge-path").value,
    driver_path: $("#driver-path").value,
  };
  document.documentElement.style.setProperty("--accent", values.accent);
  document.documentElement.style.zoom = `${values.scale}%`;
  try { await api("/api/settings", { method:"POST", body:JSON.stringify({ values }) }); toast("Settings saved", "success"); loadDashboard(); loadBrowser(); } catch (error) { toast(error.message, "error"); }
});

$("#test-ollama").addEventListener("click", async () => {
  const endpoint = $("#ollama-endpoint").value;
  await api("/api/settings", { method:"POST", body:JSON.stringify({ values:{ ollama_endpoint:endpoint } }) });
  try {
    const status = await api("/api/ai/status");
    $("#ollama-message").textContent = status.running ? `Connected. ${status.models.length} local model${status.models.length === 1 ? "" : "s"} available.` : `Could not connect: ${status.error || "Ollama is offline"}`;
    if (status.running) toast("Ollama connection successful", "success"); else toast("Ollama is not reachable", "error");
    loadAssistant();
  } catch (error) { toast(error.message, "error"); }
});

$("#refresh-browser").addEventListener("click", async () => {
  await api("/api/settings", { method:"POST", body:JSON.stringify({ values:{ edge_path:$("#edge-path").value, driver_path:$("#driver-path").value } }) });
  loadBrowser();
  toast("Browser diagnostics refreshed", "success");
});

$("#backup-db").addEventListener("click", async () => {
  try { const data = await api("/api/settings/backup", { method:"POST" }); $("#backup-message").textContent = `Backup created: ${data.path}`; toast("Database backup created", "success"); } catch (error) { toast(error.message, "error"); }
});

$("#refresh-analytics").addEventListener("click", async () => {
  const data = await api("/api/analytics/status");
  toast(data.message);
});

$("#global-search").addEventListener("keydown", event => {
  if (event.key !== "Enter") return;
  const term = event.currentTarget.value.toLowerCase();
  const match = ["dashboard","assistant","browser","videos","planner","analytics","tasks","logs","settings","about"].find(page => page.includes(term));
  if (match) goToPage(match);
});

function closeModal() { removeAuthCaptcha(); $("#modal-backdrop").hidden = true; $("#modal").innerHTML = ""; }
$("#modal-backdrop").addEventListener("click", event => { if (event.target === $("#modal-backdrop")) closeModal(); });

function debounce(callback, delay) {
  let timer;
  return (...args) => { clearTimeout(timer); timer = setTimeout(() => callback(...args), delay); };
}

loadSettings();
loadDashboard();
loadBrowser();
loadCloudConfig();
setInterval(loadDashboard, 30000);

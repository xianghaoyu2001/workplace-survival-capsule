const form = document.querySelector("form");
const key = document.querySelector("#key");
const clearKey = document.querySelector("#clear");
const restart = document.querySelector("#restart");
const status = document.querySelector("#status");
const api = window.macstSettings;

function show(message, error = false) {
  status.textContent = message;
  status.classList.toggle("error", error);
}

function showKey(hasKey) {
  key.placeholder = hasKey ? "已经保存，留空保留" : "填写自己的密钥";
  document.querySelector("#key-actions").hidden = !hasKey;
  clearKey.checked = false;
}

api.read().then((current) => {
  form.elements.mode.value = current.mode;
  showKey(current.hasKey);
  restart.hidden = current.mode === current.liveMode;
  show(current.liveMode === "real" ? "当前为联网测评" : "当前为离线演示");
}).catch(() => show("设置暂时无法读取。", true));

form.addEventListener("submit", async (event) => {
  event.preventDefault();
  try {
    const result = await api.save({ mode: form.elements.mode.value, key: key.value, clearKey: clearKey.checked });
    if (result.error) { show(result.error, true); return; }
    key.value = "";
    showKey(result.hasKey);
    restart.hidden = false;
    show("设置已保存，重启应用后生效。");
  } catch { show("设置暂时无法保存。", true); }
});

document.querySelector("#copy").addEventListener("click", async () => {
  try {
    await api.copyAdmin();
    show("口令已复制。");
  } catch { show("口令暂时无法复制。", true); }
});
restart.addEventListener("click", () => api.restart().catch(() => show("请关闭后重新打开应用。", true)));

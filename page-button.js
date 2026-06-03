(() => {
  const hostId = "posts-exporter-demo-button-host";

  function injectButton() {
    if (document.getElementById(hostId) || !document.documentElement) {
      return;
    }

    const host = document.createElement("div");
    host.id = hostId;
    const shadow = host.attachShadow({ mode: "closed" });

    const style = document.createElement("style");
    style.textContent = `
      button {
        position: fixed;
        right: 18px;
        bottom: 84px;
        z-index: 2147483647;
        height: 38px;
        padding: 0 14px;
        border: 0;
        border-radius: 8px;
        background: #1a73e8;
        color: #ffffff;
        box-shadow: 0 6px 18px rgba(0, 0, 0, 0.18);
        cursor: pointer;
        font: 600 13px Arial, Helvetica, sans-serif;
      }

      button:hover {
        background: #1765cc;
      }

      button:active {
        transform: translateY(1px);
      }
    `;

    const button = document.createElement("button");
    button.type = "button";
    button.textContent = "Export Posts";
    button.title = "Open posts exporter";
    button.addEventListener("click", () => {
      chrome.runtime.sendMessage({ type: "open-posts-exporter-menu" });
    });

    shadow.append(style, button);
    document.documentElement.append(host);
  }

  injectButton();

  let lastUrl = location.href;

  setInterval(() => {
    if (location.href !== lastUrl) {
      lastUrl = location.href;
      injectButton();
    }
  }, 1500);
})();

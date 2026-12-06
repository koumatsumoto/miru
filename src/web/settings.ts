import { isTheme, type Theme } from "../shared/theme";
import { element, errorMessage } from "./dom";
import { currentTheme, setTheme } from "./theme";

export function bindSettings({
  readTheme,
  writeTheme,
  onThemeChanged,
}: {
  readTheme: () => Promise<{ theme?: Theme }>;
  writeTheme: (theme: Theme) => Promise<{ theme: Theme }>;
  onThemeChanged: () => void;
}) {
  const settingsToggle = element<HTMLButtonElement>("settings-toggle");
  const settingsPanel = element("settings-panel");
  const settingsTitle = element("settings-title");
  const themeFields = element<HTMLFieldSetElement>("theme");
  const themeMessage = element("theme-message");
  let pendingTheme: symbol | "save" | undefined;
  let themeNeedsRetry = false;

  function setSettings(open: boolean, focus = false) {
    settingsPanel.hidden = !open;
    element("file-pane").hidden = open;
    settingsToggle.setAttribute("aria-expanded", String(open));
    if (focus) (open ? settingsTitle : settingsToggle).focus();
    if (open && themeNeedsRetry && pendingTheme === undefined) void loadTheme();
  }
  settingsToggle.onclick = () => setSettings(settingsPanel.hasAttribute("hidden"), true);
  element("settings-close").onclick = () => setSettings(false, true);
  document.querySelector(".skip-link")?.addEventListener("click", () => setSettings(false));
  for (const control of [settingsToggle, settingsPanel])
    control.addEventListener("keydown", (event) => {
      if (event.key === "Escape" && !settingsPanel.hidden) {
        event.preventDefault();
        setSettings(false, true);
      }
    });

  function showSelectedTheme() {
    for (const input of themeFields.querySelectorAll<HTMLInputElement>("input"))
      input.checked = input.value === currentTheme();
  }
  function applyTheme(theme: Theme) {
    if (theme === currentTheme()) return;
    setTheme(theme);
    onThemeChanged();
  }
  async function loadTheme() {
    // Folder recovery can start before an earlier read or a user save has settled.
    if (pendingTheme === "save") return;
    const read = Symbol();
    pendingTheme = read;
    try {
      const prefs = await readTheme();
      if (pendingTheme !== read) return;
      if (prefs.theme !== undefined) applyTheme(prefs.theme);
      themeNeedsRetry = false;
      themeMessage.textContent = "";
    } catch (error) {
      if (pendingTheme === read) {
        themeNeedsRetry = true;
        themeMessage.textContent = errorMessage(error);
      }
    } finally {
      if (pendingTheme === read) {
        pendingTheme = undefined;
        showSelectedTheme();
      }
    }
  }
  async function chooseTheme(event: Event) {
    const control = event.target;
    if (
      !(control instanceof HTMLInputElement) ||
      !control.checked ||
      pendingTheme === "save" ||
      (pendingTheme === undefined && !themeNeedsRetry && control.value === currentTheme()) ||
      !isTheme(control.value)
    )
      return;
    pendingTheme = "save";
    let returnFocus = document.activeElement === control;
    const abandonFocus = () => {
      returnFocus = false;
    };
    if (returnFocus) {
      // Disabling a focused radio would drop focus out of the Settings panel.
      settingsTitle.focus();
      settingsTitle.addEventListener("blur", abandonFocus, { once: true });
    }
    themeFields.disabled = true;
    try {
      const prefs = await writeTheme(control.value);
      applyTheme(prefs.theme);
      themeNeedsRetry = false;
      themeMessage.textContent = "";
    } catch (error) {
      themeNeedsRetry = true;
      themeMessage.textContent = errorMessage(error);
    } finally {
      pendingTheme = undefined;
      showSelectedTheme();
      themeFields.disabled = false;
      settingsTitle.removeEventListener("blur", abandonFocus);
      if (returnFocus && document.activeElement === settingsTitle) control.focus();
    }
  }
  // An explicit click also confirms an already-selected fallback while its saved value is unknown.
  themeFields.addEventListener("click", (event) => void chooseTheme(event));
  themeFields.addEventListener("change", (event) => void chooseTheme(event));
  showSelectedTheme();
  return { setOpen: setSettings, refresh: loadTheme };
}

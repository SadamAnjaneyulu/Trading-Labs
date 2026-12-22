/** Light, dark or the computer's own setting. Kept in this browser, light until someone picks. */
export const THEMES = [["light", "Light"], ["dark", "Dark"], ["system", "Same as my computer"]] as const;
export type Theme = (typeof THEMES)[number][0];

const KEY = "tl-theme";

/** Runs in the page head, so a dark page never flashes white. Also follows the computer while "system" is picked. */
export const THEME_SCRIPT = `(function(){
var d=document.documentElement,m=matchMedia("(prefers-color-scheme: dark)");
function set(){var t;try{t=localStorage.getItem("${KEY}")}catch(e){}
var dark=t==="dark"||(t==="system"&&m.matches);
d.dataset.theme=dark?"dark":"light";
var c=document.querySelector('meta[name="theme-color"]');if(c)c.content=dark?"#0f0f0f":"#ffffff"}
set();m.addEventListener("change",set);addEventListener("storage",set);addEventListener("tl:theme",set)})()`;

export function readTheme(): Theme {
  try {
    const t = localStorage.getItem(KEY);
    return t === "dark" || t === "system" ? t : "light";
  } catch {
    return "light";
  }
}

export function saveTheme(theme: Theme) {
  try { localStorage.setItem(KEY, theme); } catch { /* storage is blocked: the page keeps its theme */ }
  window.dispatchEvent(new Event("tl:theme"));
}

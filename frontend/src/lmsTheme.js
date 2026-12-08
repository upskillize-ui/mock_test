// LMS theme bridge for InterviewIQ.
//
// InterviewIQ runs inside the LMS in a SAME-ORIGIN iframe (/interview/), so it
// can read the portal's own redesign tokens (--rd-*) straight off the parent's
// .rd-shell and mirror them here as --iq-* variables. Day, night and custom
// themes then match the LMS exactly, and a theme switch in the portal updates
// this page live (MutationObserver on the shell's attributes).
//
// Stand-alone (no parent, or a cross-origin parent) the day palette below
// applies and the page gets its own soft background.

const DAY = {
  "--iq-accent": "#0F6B8A",
  "--iq-accent-ink": "#ffffff",
  "--iq-accent-rgb": "15,107,138",
  "--iq-ink": "#0F2530",
  "--iq-dim": "#40545E",
  "--iq-soft": "rgba(15,37,48,0.55)",
  "--iq-glass": "rgba(255,255,255,0.62)",
  "--iq-glass-strong": "rgba(255,255,255,0.74)",
  "--iq-glass-soft": "rgba(255,255,255,0.5)",
  "--iq-border": "rgba(255,255,255,0.75)",
};

// parent token -> our token
const MAP = {
  "--rd-accent": "--iq-accent",
  "--rd-accent-ink": "--iq-accent-ink",
  "--rd-accent-rgb": "--iq-accent-rgb",
  "--rd-text": "--iq-ink",
  "--rd-text-dim": "--iq-dim",
  "--rd-text-soft": "--iq-soft",
  "--rd-glass": "--iq-glass",
  "--rd-glass-strong": "--iq-glass-strong",
  "--rd-glass-soft": "--iq-glass-soft",
  "--rd-glass-border": "--iq-border",
};

/** Light text colour => dark theme (works for day / night / custom). */
function inkIsLight(c) {
  const m = String(c || "").match(/\d+(\.\d+)?/g);
  let r, g, b;
  if (String(c).trim().startsWith("#")) {
    let h = String(c).trim().slice(1);
    if (h.length === 3) h = h.split("").map((x) => x + x).join("");
    r = parseInt(h.slice(0, 2), 16); g = parseInt(h.slice(2, 4), 16); b = parseInt(h.slice(4, 6), 16);
  } else if (m && m.length >= 3) {
    [r, g, b] = m.map(Number);
  } else return false;
  return (0.299 * r + 0.587 * g + 0.114 * b) / 255 > 0.6;
}

function parentShell() {
  try {
    if (window.parent === window) return null;
    return window.parent.document.querySelector(".rd-shell");   // throws if cross-origin
  } catch {
    return null;
  }
}

function apply(vars, embedded) {
  const root = document.documentElement;
  for (const [k, v] of Object.entries(vars)) if (v) root.style.setProperty(k, v);
  const dark = inkIsLight(vars["--iq-ink"]);
  root.dataset.iqDark = dark ? "1" : "0";
  root.dataset.iqEmbedded = embedded ? "1" : "0";
  root.style.setProperty("--iq-line", dark ? "rgba(255,255,255,0.22)" : "rgba(15,37,48,0.16)");
  root.style.setProperty("--iq-divider", dark ? "rgba(255,255,255,0.14)" : "rgba(15,37,48,0.12)");
}

function readParent(shell) {
  const cs = window.parent.getComputedStyle(shell);
  const out = { ...DAY };
  for (const [from, to] of Object.entries(MAP)) {
    const v = cs.getPropertyValue(from).trim();
    if (v) out[to] = v;
  }
  return out;
}

export function initLmsTheme() {
  const shell = parentShell();
  if (!shell) { apply(DAY, false); return; }
  const sync = () => { try { apply(readParent(shell), true); } catch { apply(DAY, true); } };
  sync();
  try {
    // Theme switches change data-mode / data-cdark / inline style on the shell.
    new window.parent.MutationObserver(sync).observe(shell, { attributes: true });
  } catch { /* a detached parent just keeps the first read */ }
}

/** Navigate the LMS (parent) to an in-app route; stand-alone, open it in this tab. */
export function lmsNavigate(path) {
  try {
    if (window.parent !== window) {
      window.parent.postMessage({ type: "iq-nav", to: path }, window.location.origin);
      return;
    }
  } catch { /* fall through */ }
  window.location.href = path;
}

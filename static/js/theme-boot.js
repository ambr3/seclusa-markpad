/*
 * MarkPad — pre-paint theme.
 *
 * Dark by default (professional editor look). Never throws, never assumes
 * storage exists, so a blocked-storage browser still paints cleanly.
 */
(function () {
  try {
    var v = localStorage.getItem("markpad.theme");
    if (v === "light" || v === "dark") {
      document.documentElement.setAttribute("data-theme", v);
    }
  } catch (err) {
    /* Dark default in the markup stands. */
  }
})();

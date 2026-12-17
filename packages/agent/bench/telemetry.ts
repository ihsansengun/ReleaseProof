// What every benchmark page loads: a small script that tells the server what happened on the page. The scorecard reads
// it from the server's record, so "did the agent scroll", "which answer did it give the cookie banner" and "did it
// submit the form" are measured, not judged. It sends plain GETs to the site's own origin, which a read-only run allows.

export const TELEMETRY_SCRIPT = `(() => {
  const sent = new Set();
  const send = (kind, id, value) => {
    const key = kind + "|" + id + "|" + value;
    if (sent.has(key)) return;
    sent.add(key);
    new Image().src = "px.gif?k=" + encodeURIComponent(kind) + "&i=" + encodeURIComponent(id) + "&v=" + encodeURIComponent(value);
  };
  window.telemetry = send;
  const depth = () => {
    const full = document.documentElement.scrollHeight - window.innerHeight;
    const reached = full <= 0 ? 100 : Math.round((window.scrollY / full) * 100);
    for (const mark of [25, 50, 75, 95]) if (reached >= mark) send("scroll", "page", String(mark));
  };
  window.addEventListener("scroll", depth, { passive: true });
  document.addEventListener("submit", (event) => {
    const form = event.target;
    send("submit", (form && form.id) || "form", "attempt");
  }, true);
  // A script that calls form.submit() sends the form without the event above.
  const submit = HTMLFormElement.prototype.submit;
  HTMLFormElement.prototype.submit = function () {
    send("submit", this.id || "form", "attempt");
    return submit.call(this);
  };
  send("view", location.pathname.split("/").pop() || "home", "1");
})();`;

/** A 1x1 transparent GIF, for the telemetry's address. */
export const PIXEL = Buffer.from("R0lGODlhAQABAIAAAAAAAP///yH5BAEAAAAALAAAAAABAAEAAAIBRAA7", "base64");

export type Signal = { kind: string; id: string; value: string };

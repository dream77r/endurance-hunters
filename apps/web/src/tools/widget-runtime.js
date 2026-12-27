// SPDX-License-Identifier: AGPL-3.0-only
// This file is shipped verbatim inside a sandboxed, offline HTML document.
(() => {
  const root = document.querySelector("main");
  const kind = root.dataset.kind;
  const fields = [...document.querySelectorAll("input")];
  const result = document.querySelector("output");
  function seconds(s) {
    return /^\d{1,3}(:[0-5]\d){1,2}$/.test(s) ?
      s.split(":").reduce((sum, part) => sum * 60 + Number(part), 0) : NaN;
  }
  function time(x) {
    const n = Math.round(x);
    return [Math.floor(n / 3600), Math.floor(n / 60) % 60, n % 60]
      .slice(n < 3600 ? 1 : 0).map((v, i) => String(v).padStart(i ? 2 : 1, "0")).join(":");
  }
  function update() {
    result.textContent = root.dataset.invalid;
    if (kind === "countdown") {
      const today = new Date();
      const midnight = Date.UTC(today.getFullYear(), today.getMonth(), today.getDate());
      const days = (fields[0].valueAsNumber - midnight) / 86400000;
      if (Number.isFinite(days)) result.textContent = days < 0 ? root.dataset.past : days + " " + root.dataset.unit;
      return;
    }
    const values = fields.map(field => {
      const s = field.value.trim().replace(",", ".");
      return field.dataset.clock ? seconds(s) : /^\d+(\.\d+)?$/.test(s) ? Number(s) : NaN;
    });
    if (values.some((v, i) => !Number.isFinite(v) || v < 0 || (v === 0 && i !== 3))) return;
    const [a, b, c, d] = values;
    if (kind === "pulse") {
      if (!Number.isInteger(a) || a > 999 || b >= c || c > 100) return;
      result.textContent = Math.round(a*b/100) + "–" + Math.round(a*c/100) + " " + root.dataset.unit;
      return;
    }
    const value = {pace:b/a, power:a/b, speed:3600*a/b, finish:a*b, ftp:a*b/100, tri:a+b+c+d}[kind];
    const clock = ["pace","finish","tri"].includes(kind);
    if (value > 3599999 || value < (clock ? 0.5 : 0.005)) return;
    const answer = clock ? time(value) : value.toLocaleString(document.documentElement.lang, { maximumFractionDigits: 2 });
    result.textContent = (answer + " " + root.dataset.unit).trim();
  }
  if (kind === "countdown") {
    const today = new Date();
    fields[0].valueAsNumber = Date.UTC(today.getFullYear(), today.getMonth(), today.getDate()+30);
  }
  root.addEventListener("input", update);
  update();
})();

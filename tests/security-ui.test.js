import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";

test("Review Focus #5: vercel.json enforces strict CSP & security headers", () => {
  const cfg = JSON.parse(fs.readFileSync("vercel.json", "utf8"));
  assert.ok(Array.isArray(cfg.headers) && cfg.headers.length > 0);
  const hdrs = Object.fromEntries(cfg.headers[0].headers.map((h) => [h.key.toLowerCase(), h.value]));
  assert.ok(hdrs["content-security-policy"].includes("script-src 'self'"));
  assert.ok(hdrs["content-security-policy"].includes("style-src 'self'"));
  assert.ok(!hdrs["content-security-policy"].includes("unsafe-inline"));
  assert.equal(hdrs["x-frame-options"], "DENY");
  assert.equal(hdrs["x-content-type-options"], "nosniff");
  assert.ok(hdrs["strict-transport-security"].includes("preload"));
  assert.equal(hdrs["cross-origin-opener-policy"], "same-origin");
  assert.equal(hdrs["cross-origin-resource-policy"], "same-origin");
});

test("Review Focus #5: Zero innerHTML/inline scripts, accessible landmarks, SEO & robots/sitemap", () => {
  const html = fs.readFileSync("public/index.html", "utf8");
  const appJs = fs.readFileSync("public/app.js", "utf8");
  const css = fs.readFileSync("public/styles.css", "utf8");

  assert.ok(!/<script(?![^>]*\bsrc=)/i.test(html), "No inline <script>");
  assert.ok(!/\sstyle="/i.test(html), "No inline style attributes");
  assert.ok(!/\.innerHTML\s*=|\.outerHTML\s*=/i.test(appJs), "Zero innerHTML/outerHTML DOM sinks");
  assert.ok(html.includes('rel="canonical"'));
  assert.ok(html.includes('property="og:title"'));
  assert.ok(html.includes('property="og:description"'));
  assert.ok(html.includes('property="og:image"'));
  assert.ok(html.includes('role="tablist"'));
  assert.ok(html.includes('role="tabpanel"'));
  assert.ok(html.includes('aria-labelledby='));
  assert.ok(html.includes('name="color-scheme" content="light dark"'));
  assert.ok(css.includes("color-scheme"));
  assert.ok(css.includes("@container"));
  assert.ok(fs.existsSync("public/robots.txt") && fs.existsSync("public/sitemap.xml"));
  assert.ok(fs.existsSync("public/logo.svg"));
});

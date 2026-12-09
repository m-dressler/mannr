/// <reference lib="deno.ns" />
import { assertEquals } from "@std/assert";
import { findClassicScripts, toModuleScripts } from "./scripts.ts";

Deno.test("toModuleScripts: inlined page scripts become modules", () => {
  assertEquals(
    toModuleScripts(`<head><script>var d=1;</script></head>`),
    `<head><script type=module>var d=1;</script></head>`,
  );
});

Deno.test("toModuleScripts: same-origin script files become modules, keeping their attributes", () => {
  assertEquals(
    toModuleScripts(`<script async src="/js/toast.js?v=1"></script>`),
    `<script type=module async src="/js/toast.js?v=1"></script>`,
  );
  assertEquals(
    toModuleScripts(`<script src=/js/form.js></script>`),
    `<script type=module src=/js/form.js></script>`,
  );
});

Deno.test("toModuleScripts: a JavaScript type is replaced, a module left as is", () => {
  assertEquals(
    toModuleScripts(`<script type="text/javascript" src="/a.js"></script>`),
    `<script type=module  src="/a.js"></script>`,
  );
  const module = `<script type=module>x()</script>`;
  assertEquals(toModuleScripts(module), module);
});

Deno.test("toModuleScripts: data blocks, other origins and empty scripts are left alone", () => {
  const html = `<script type="application/ld+json">{"a":"<script>"}</script>` +
    `<script src="https://cdn.example.com/x.js"></script>` +
    `<script src="//cdn.example.com/y.js"></script>` +
    `<script></script>`;
  assertEquals(toModuleScripts(html), html);
});

Deno.test("toModuleScripts: markup inside a script's code is not taken for a tag", () => {
  assertEquals(
    toModuleScripts(`<script>const s = "<script>";</script>`),
    `<script type=module>const s = "<script>";</script>`,
  );
});

Deno.test("findClassicScripts: names bundled code still run as a classic script", () => {
  assertEquals(
    findClassicScripts(
      `<script>var d=1;</script><script async src="/js/toast.js?v=1"></script>`,
    ),
    ["inline <script>var d=1;", "/js/toast.js?v=1"],
  );
});

Deno.test("findClassicScripts: modules, data blocks, other origins and empty scripts pass", () => {
  const html = `<script type=module>var d=1;</script>` +
    `<script type="module" src="/js/a.js"></script>` +
    `<script type="application/ld+json">{}</script>` +
    `<script src="https://cdn.example.com/x.js"></script>` +
    `<script> </script>`;
  assertEquals(findClassicScripts(html), []);
});

Deno.test("findClassicScripts: nothing is left classic after toModuleScripts", () => {
  const html = `<script>a()</script><script async src="/js/t.js"></script>` +
    `<script type=text/javascript>b()</script>`;
  assertEquals(findClassicScripts(toModuleScripts(html)), []);
});

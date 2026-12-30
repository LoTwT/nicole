import { describe, expect, it } from "vitest";

import {
  LAZY_ONLY_SIGNATURES,
  parseHtmlAttributes,
  stripLiteralsAndExtractStaticSpecifiers,
} from "./check-entry-bundle.mjs";

const expectSpecifiers = (source, expected) =>
  expect(stripLiteralsAndExtractStaticSpecifiers(source)).toEqual(expected);

describe("check-entry-bundle", () => {
  it("keeps LAZY_ONLY_SIGNATURES aligned at 20 lazy-only signatures", () => {
    expect(LAZY_ONLY_SIGNATURES.length).toBe(20);
    expect(new Set(LAZY_ONLY_SIGNATURES.map((entry) => entry.name)).size).toBe(20);
  });

  it("parses quoted, single-quoted, unquoted, and boolean HTML attributes", () => {
    const attrs = parseHtmlAttributes(
      `type="module" crossorigin src='/assets/index.js' rel=modulepreload`,
    );
    expect(attrs.get("type")).toBe("module");
    expect(attrs.get("crossorigin")).toBe("");
    expect(attrs.get("src")).toBe("/assets/index.js");
    expect(attrs.get("rel")).toBe("modulepreload");
  });

  it("treats standalone statement blocks at file start, after semicolons, and after closing blocks as regex-allowing", () => {
    for (const [code, expected] of [
      [String.raw`{ foo() } /"x";import".\/fake.js"/.test(s); import "./real-start.js"`, "./real-start.js"],
      [String.raw`a(); { foo() } /"x";import".\/fake-semi.js"/.test(s); { bar() } /"/.test(s); import "./real-after-semi.js"`, "./real-after-semi.js"],
      [String.raw`{ a() } { b() } /"x";import"[.]\/fake.js"/.test(s); import "./real-after-block.js"`, "./real-after-block.js"],
      [String.raw`{ { inner() } /"x";import".\/fake.js"/.test(s) } /"/.test(s); import "./real-nested-block.js"`, "./real-nested-block.js"],
    ]) {
      expectSpecifiers(code, [expected]);
    }
  });

  it("treats labeled blocks, switch case/default blocks, and else/try/catch/finally blocks as regex-allowing", () => {
    for (const [code, expected] of [
      [String.raw`outer: { foo(); break outer } /"x";import".\/fake.js"/.test(s); import "./real-label.js"`, "./real-label.js"],
      [String.raw`if (ok) { foo() } else { bar() } /"x";import".\/fake-else.js"/.test(s); import "./real-else.js"`, "./real-else.js"],
      [String.raw`try { foo() } /"x";import".\/fake-try.js"/.test(s); import "./real-try.js"`, "./real-try.js"],
      [String.raw`try { foo() } catch (err) { bar(err) } /"x";import".\/fake-catch.js"/.test(s); import "./real-catch.js"`, "./real-catch.js"],
      [String.raw`try { foo() } finally { baz() } /"x";import".\/fake-finally.js"/.test(s); import "./real-finally.js"`, "./real-finally.js"],
    ]) {
      expectSpecifiers(code, [expected]);
    }

    expectSpecifiers(
      [
        String.raw`do { foo() } while (ok) /"x";import".\/fake-do.js"/.test(s)`,
        String.raw`for (const x of list) { foo(x) } /"x";import".\/fake-for.js"/.test(s)`,
        String.raw`for await (const x of stream) { foo(x) } /"x";import".\/fake-for-await.js"/.test(s)`,
        String.raw`switch (kind) { case 1: { foo() } /"x";import".\/fake-case.js"/.test(s); break; default: { bar() } /"/.test(s) }`,
        `import "./real-control.js"`,
      ].join("\n"),
      ["./real-control.js"],
    );
  });

  it("treats arrow concise block bodies and function/class declarations (including export/default/async/generator) as regex-allowing", () => {
    expectSpecifiers(
      [
        `const f = () => { foo() }`, String.raw`/"x";import".\/fake-arrow.js"/.test(s)`,
        `const g = ({ a = { k: 1 } } = { a: 2 }) => { bar(a) }`, String.raw`/"/.test(s)`,
        `function run() { foo() }`, String.raw`/"x";import".\/fake-fn.js"/.test(s)`,
        `function* genDecl() { yield 1 }`, String.raw`/"/.test(s)`,
        `async function asyncDecl() { await foo() }`, String.raw`/"x";import".\/fake-async-fn.js"/.test(s)`,
        `async function* asyncGenDecl() { yield await foo() }`, String.raw`/"/.test(s)`,
        `function withExprDefaults(cb = function() {} / 2, Cls = class {} / 2) { return [cb, Cls] }`,
        String.raw`/"x";import".\/fake-defaults-decl.js"/.test(s)`,
        `export function exportedFn() { foo() }`, String.raw`/"/.test(s)`,
        `export default function() { foo() }`, String.raw`/"x";import".\/fake-export-default-fn.js"/.test(s)`,
        `export default async function*() { yield 1 }`, String.raw`/"/.test(s)`,
        `class Box { value = { a: 1 }; class = { b: 2 }; static { init() } function() { return 1 } open() { return 2 } }`,
        String.raw`/"x";import".\/fake-class.js"/.test(s)`,
        `class SubBox extends makeBase({ a: 1 }) { open() { return 3 } }`, String.raw`/"/.test(s)`,
        `export class ExportedBox {}`, String.raw`/"x";import".\/fake-export-class.js"/.test(s)`,
        `export default class {}`, String.raw`/"/.test(s)`,
        `import "./real-callable.js"`,
      ].join("\n"),
      ["./real-callable.js"],
    );
  });

  it("treats function expressions and class expressions across all expression contexts as non-regex-allowing before division", () => {
    for (const [code, expected] of [
      [`const f = function() {} / 2; /"/.test(s); import "./real-fn-expr-odd.js"`, "./real-fn-expr-odd.js"],
      [String.raw`const f = function named() {} / a / /"x";import".\/fake.js"/.source; import "./real-fn-expr-fake.js"`, "./real-fn-expr-fake.js"],
      [`const C = class {} / 2; /"/.test(s); import "./real-class-expr-odd.js"`, "./real-class-expr-odd.js"],
      [`const f = () => function() {} / 2; /"/.test(s); import "./real-arrow-fn-expr.js"`, "./real-arrow-fn-expr.js"],
      [`const make = () => class {} / 2; /"/.test(s); import "./real-arrow-class-expr.js"`, "./real-arrow-class-expr.js"],
    ]) {
      expectSpecifiers(code, [expected]);
    }

    expectSpecifiers(
      [
        String.raw`const e1 = async function() {} / a / /"x";import".\/fake-async-expr.js"/.source`,
        `const e2 = function*() {} / 2; /"/.test(s)`,
        String.raw`const e3 = async function* namedGen() {} / a / /"x";import".\/fake-async-gen-expr.js"/.source`,
        `const e4 = () => async function*() {} / 2; /"/.test(s)`,
        String.raw`const c1 = class Named {} / a / /"x";import".\/fake-named-class-expr.js"/.source`,
        `const c2 = class extends Base {} / 2; /"/.test(s)`,
        String.raw`const c3 = class Named extends makeBase({ a: 1 }) {} / a / /"x";import".\/fake-extends-call.js"/.source`,
        `const c4 = class extends class {} {} / 2; /"/.test(s)`,
        String.raw`const pair = [function() {} / a / /"x";import".\/fake-arr-fn.js"/.source, class {} / b / /"/.source]`,
        String.raw`const picked = cond ? function() {} / a / /"/.source : class extends Base {} / b / /"x";import".\/fake-ternary-cls.js"/.source`,
        `function retFn() { return function() {} / 2 } /"/.test(s)`,
        `function retCls() { return class extends makeBase({ a: 1 }) {} / 2 } /"/.test(s)`,
        `function* yieldFn() { yield function*() {} / 2 } /"/.test(s)`,
        `async function awaitCls() { return await class {} / 2 } /"/.test(s)`,
        `function throwFn() { throw function() {} / 2 } /"/.test(s)`,
        `const objWithMethods = { m() { return 1 }, function() { return 2 }, class() { return 3 }, function: { a: 1 }, class: { b: 2 }, fn: function() {} / 2, cls: class {} / 2 } / 2; /"/.test(s)`,
        `import "./real-all-callable-exprs.js"`,
      ].join("\n"),
      ["./real-all-callable-exprs.js"],
    );
  });

  it("keeps object literals in expression positions as non-regex-allowing before division followed by regex", () => {
    expectSpecifiers(
      [
        String.raw`const r1 = { a: 1 } / b / /"x";import".\/fake-assign.js"/.source`,
        String.raw`const r2 = { k: { a: 1 } } / b / /"x";import".\/fake-nested.js"/.source`,
        String.raw`const r3 = cond ? { a: 1 } / c / /"x";import".\/fake-ternary-then.js"/.source : { b: 2 } / d / /"x";import".\/fake-ternary-else.js"/.source`,
        String.raw`const r4 = ({ a: 1 }) / b / /"x";import".\/fake-paren.js"/.source`,
        String.raw`const r5 = [{ a: 1 } / b / /"x";import".\/fake-array.js"/.source]`,
        String.raw`const r6 = fn({ a: 1 } / b / /"x";import".\/fake-arg.js"/.source, { c: 2 } / d / /"/.source)`,
        String.raw`function calc() { return { a: 1 } / b / /"x";import".\/fake-return.js"/.source }`,
        String.raw`function* gen() { yield { a: 1 } / b / /"x";import".\/fake-yield.js"/.source }`,
        String.raw`async function load() { return await { a: 1 } / b / /"x";import".\/fake-await.js"/.source }`,
        String.raw`function fail() { throw { a: 1 } / b / /"x";import".\/fake-throw.js"/.source }`,
        String.raw`switch (v) { case { a: 1 } / b / /"x";import".\/fake-case-expr.js"/.source: { ok() } /"x";import".\/fake-case-block.js"/.test(s) }`,
        `import "./real-expr.js"`,
      ].join("\n"),
      ["./real-expr.js"],
    );
  });

  it("handles template literal interpolations with nested object literals and inner arrow blocks", () => {
    expectSpecifiers(
      [
        "const msg = `prefix ${ { a: 1 } / b / /\"x\";import\".\\/fake-tpl.js\"/.source } ${ (() => { foo() })() } import \"./fake-tpl-text.js\"`;",
        `import "./real-after-template.js"`,
      ].join("\n"),
      ["./real-after-template.js"],
    );
  });

  it("strips line and block comments without disturbing block-vs-object disambiguation or leaking commented imports", () => {
    expectSpecifiers(
      [
        `// import "./commented-line.js"`,
        `/* import "./commented-block.js" */`,
        `const f = () => /* body */ { foo() } // trailing`,
        String.raw`/* lead */ /"x";import".\/fake-after-comment.js"/.test(s)`,
        `const fe = () => /* expr */ function() {} /* div */ / 2; /"/.test(s)`,
        String.raw`const n = /* expr */ { a: 1 } /* div */ / b / /"/.source`,
        `import "./real-uncommented.js"`,
      ].join("\n"),
      ["./real-uncommented.js"],
    );
  });

  it("extracts minified Rolldown static import and export-from forms while ignoring dynamic and member imports", () => {
    const source = [
      `import"./side-effect.js";`,
      `import def from"./default.js";`,
      `import*as ns from"./namespace.js";`,
      `import{a,b as c}from"./named.js";`,
      `import d,{e as f}from"./mixed-named.js";`,
      `import g,*as h from"./mixed-ns.js";`,
      `export*from"./reexport-all.js";`,
      `export*as sub from"./reexport-ns.js";`,
      `export*as"sub-str"from"./reexport-str-ns.js";`,
      `export{x,y as z}from"./reexport-named.js";`,
      `const lazy=()=>import("./dynamic-chunk.js");`,
      `loader.import("./member-call.js");`,
    ].join("");

    expectSpecifiers(source, [
      "./side-effect.js", "./default.js", "./namespace.js", "./named.js", "./mixed-named.js",
      "./mixed-ns.js", "./reexport-all.js", "./reexport-ns.js", "./reexport-str-ns.js", "./reexport-named.js",
    ]);
  });

  it("handles contextual 'of', heritage object-literal bases, class import/export fields, Unicode bindings, and string escapes across randomized ESM bundles", () => {
    expectSpecifiers(
      String.raw`const of = 10; const x = of / 2 / /"x";import".\/fake-of.js"/.source; for (const item of /"x";import".\/fake-for-of.js"/g) {} import "./real-of.js"`,
      ["./real-of.js"],
    );
    expectSpecifiers(
      String.raw`class Derived extends { Base: class {} }.Base {} /"x";import".\/fake-heritage-obj.js"/.test(s); class Fields { import = "./fake-field.js"; export = "./fake-export-field.js" } import "./real-heritage.js"`,
      ["./real-heritage.js"],
    );
    expectSpecifiers(
      String.raw`import café from "./\x63\u0061\u{66}e.js"; export { 变量 as π } from './\u0075nicode-\x31.js';`,
      ["./cafe.js", "./unicode-1.js"],
    );

    let seed = 0x121beef;
    const nextInt = (max) => {
      seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
      return seed % max;
    };
    const encodeRandomSpecifier = (spec) => {
      const mode = nextInt(4);
      if (mode === 1) return spec.replace("chunk", "\\x63hunk");
      if (mode === 2) return spec.replace("chunk", "\\u0063hunk");
      if (mode === 3) return spec.replace("chunk", "\\u{63}hunk");
      return spec;
    };

    const noiseSnippets = [
      String.raw`const of = 8, r0 = of / 2 / /"x";import".\/fake1.js"/.source;`,
      String.raw`for (const v of /"x";import".\/fake2.js"/g) { void v }`,
      String.raw`class Sub extends { B: function() {} }.B { import = "./fake3.js"; export = "./fake4.js" } /"x";import".\/fake5.js"/.test(s);`,
      String.raw`const fn = function() {} / 2 / /"x";import".\/fake6.js"/.source;`,
      String.raw`const obj = { of: 1, import: "./fake7.js" } / 2 / /"x";import".\/fake8.js"/.source;`,
      "const tpl = `${ { a: 1 } / b / /\"x\";import\".\\/fake9.js\"/.source } import \"./fake10.js\"`;",
      String.raw`loader.import("./fake-member.js"); const dyn = () => import("./fake-dyn.js");`,
    ];

    for (let run = 0; run < 120; run++) {
      const parts = [];
      const expected = [];
      const count = 3 + nextInt(6);
      for (let step = 0; step < count; step++) {
        if (nextInt(2) === 0) {
          parts.push(noiseSnippets[nextInt(noiseSnippets.length)]);
        } else {
          const spec = `./chunk-${run}-${step}.js`;
          const lit = encodeRandomSpecifier(spec);
          const q = nextInt(2) === 0 ? '"' : "'";
          const forms = [
            `import${q}${lit}${q};`,
            `import café_${step} from${q}${lit}${q};`,
            `import{a_${step} as π_${step}}from${q}${lit}${q};`,
            `export*from${q}${lit}${q};`,
            `export{x_${step} as 变量_${step}}from${q}${lit}${q};`,
          ];
          parts.push(forms[nextInt(5)]);
          expected.push(spec);
        }
      }
      expectSpecifiers(parts.join("\n"), expected);
    }
  });
});

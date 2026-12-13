/**
 * 语法高亮的语言集（按需注册）。
 *
 * 为什么要自己拼：
 *   `rehype-prism-plus/common` 用的是 `refractor` 的默认入口，而 refractor v5
 *   的默认入口（lib/common.js）**一次性 import 了 38 个语言模块**（arduino、
 *   atom、csharp、go、kotlin、lua、makefile、objectivec、perl、php、python …）。
 *   实测文章页那个 chunk 因此有 **314KB**（gzip 101KB），是全站第三大资源 ——
 *   而访客点开的文章里可能一个代码块都没有（本站 70 篇文章实测 0 个代码块）。
 *
 *   改成只用 `refractor/core`（markup / css / clike / javascript 四种），
 *   再按需 register 本站真正常用的语言 —— 同一个 chunk 从 314KB 降到 ~30KB。
 *
 * 语言不够用会怎样：rehypePrism 传了 `ignoreMissing: true`，没注册的语言
 * 不会报错，只是**不高亮**（代码块照常按纯文本显示，行号与复制按钮不受影响）。
 * 真要用新语言，往下面的注册表里加一行即可。
 *
 * 注意：每个语言模块是自包含的 —— 它需要的依赖（比如 php 依赖
 * markup-templating、tsx 依赖 jsx+typescript）在模块内部自己 register，
 * 不用在这里手动补。
 */
import { refractor } from 'refractor/core';
import bash from 'refractor/bash';
import clike from 'refractor/clike';
import css from 'refractor/css';
import javascript from 'refractor/javascript';
import markup from 'refractor/markup';
import c from 'refractor/c';
import cpp from 'refractor/cpp';
import diff from 'refractor/diff';
import docker from 'refractor/docker';
import go from 'refractor/go';
import ini from 'refractor/ini';
import java from 'refractor/java';
import json from 'refractor/json';
import jsx from 'refractor/jsx';
import nginx from 'refractor/nginx';
import properties from 'refractor/properties';
import python from 'refractor/python';
import rust from 'refractor/rust';
import sql from 'refractor/sql';
import toml from 'refractor/toml';
import tsx from 'refractor/tsx';
import typescript from 'refractor/typescript';
import yaml from 'refractor/yaml';
import rehypePrismGenerator from 'rehype-prism-plus/generator';

// refractor v5 的 core **不预注册任何语言**（只带引擎与 plain）——
// markup / css / clike / javascript 这四种基础语言也得自己 register。
// 这里把基础四种 + 常用的十几种一起注册，缺哪个语言在下面加一行即可。
const languages = [
  markup, css, clike, javascript,
  bash, c, cpp, diff, docker, go, ini, java, json, jsx,
  nginx, properties, python, rust, sql, toml, tsx, typescript, yaml,
];

for (const language of languages) {
  refractor.register(language);
}

/**
 * 站点用的 rehype 插件。
 *
 * 用 `rehype-prism-plus/generator` 这个「工厂」入口：它自己不 import 任何
 * refractor（`/common` 与主入口都会），而是接收一个装好语言的 refractor 实例
 * —— 这正是我们要的：语言集由我们自己说了算。
 */
export const rehypePrism = rehypePrismGenerator(refractor);

/** 当前注册了哪些语言（给后台/调试用）。 */
export function registeredPrismLanguages() {
  return refractor.listLanguages();
}

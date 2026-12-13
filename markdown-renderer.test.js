import test from "node:test";
import assert from "node:assert/strict";
import {parseMarkdown} from "./markdown-renderer.js";
test("parses Markdown headings, emphasis, links, lists and fenced code",()=>{
 const b=parseMarkdown("# عنوان\n\n**متن مهم** و `inline` و [پیوند](https://example.com)\n\n- اول\n- دوم\n\n```js\nconst x = 1;\nconsole.log(x);\n```");
 assert.equal(b[0].type,"heading");
 assert.deepEqual(b[1].children.map(x=>x.type),["strong","text","code","text","link"]);
 assert.equal(b[2].type,"list");
 assert.deepEqual(b[3],{type:"codeBlock",language:"js",text:"const x = 1;\nconsole.log(x);"});
});
test("fenced code preserves whitespace and literal Markdown",()=>{
 const code="  **literal**\n\tconst x = 1;";
 assert.equal(parseMarkdown("```\n"+code+"\n```")[0].text,code);
});
test("supports ordered lists, quotes, and horizontal rules",()=>{
 const b=parseMarkdown("1. one\n2. two\n\n> quoted\n\n---");
 assert.equal(b[0].ordered,true);assert.equal(b[1].type,"blockquote");assert.equal(b[2].type,"hr");
});
test("supports Markdown tables and task lists",()=>{
 const b=parseMarkdown("| نام | مقدار |\n|:---|---:|\n| **الف** | ۱۲ |\n\n- [x] انجام شد\n- [ ] باقی مانده");
 assert.equal(b[0].type,"table");assert.deepEqual(b[0].alignments,["left","right"]);assert.equal(b[0].rows.length,1);
 assert.equal(b[1].items[0].checked,true);assert.equal(b[1].items[1].checked,false);
});

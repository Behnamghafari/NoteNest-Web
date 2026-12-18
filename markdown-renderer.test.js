import test from "node:test";
import assert from "node:assert/strict";
import {parseMarkdown,tokenizeCode} from "./markdown-renderer.js";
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
test("supports underline HTML and ++underline++",()=>{
 const b=parseMarkdown("<u>آمین</u> و ++زیرخط++");
 assert.equal(b[0].type,"paragraph");
 assert.deepEqual(b[0].children.map(token=>token.type),["underline","text","underline"]);
 assert.deepEqual(b[0].children[0].children,[{type:"text",text:"آمین"}]);
});
test("supports combined and nested bold, italic, underline and strikethrough",()=>{
 const tokens=parseMarkdown("**پررنگ _مورب_** و <u>زیرخط **پررنگ**</u> و ~~حذف‌شده~~")[0].children;
 assert.equal(tokens[0].type,"strong");
 assert.deepEqual(tokens[0].children.map(token=>token.type),["text","em"]);
 assert.equal(tokens[2].type,"underline");
 assert.deepEqual(tokens[2].children.map(token=>token.type),["text","strong"]);
 assert.equal(tokens[4].type,"del");
});
test("supports common HTML aliases for inline formatting",()=>{
 const tokens=parseMarkdown("<b>bold</b> <i>italic</i> <s>deleted</s>")[0].children;
 assert.deepEqual(tokens.map(token=>token.type),["strong","text","em","text","del"]);
});
test("keeps Persian and English text intact around inline formatting",()=>{
 const text="متن فارسی و English در کنار هم۷ کلمه";
 assert.deepEqual(parseMarkdown(text)[0].children,[{type:"text",text}]);
});

test("tokenizes JavaScript with distinct syntax categories",()=>{
 const {tokenizeCode}=awaitlessTokenize;
});

test("highlights JavaScript keywords, strings, numbers, comments and functions",()=>{
 const tokens=tokenizeCode('const answer = greet("hello", 42); // note',"js");
 assert.ok(tokens.some(token=>token.type==="keyword"&&token.text==="const"));
 assert.ok(tokens.some(token=>token.type==="string"&&token.text==='"hello"'));
 assert.ok(tokens.some(token=>token.type==="number"&&token.text==="42"));
 assert.ok(tokens.some(token=>token.type==="function"&&token.text==="greet"));
 assert.ok(tokens.some(token=>token.type==="comment"&&token.text.startsWith("//")));
});
test("keeps all source characters and whitespace unchanged during tokenization",()=>{
 for(const language of ["js","py","kt","json","html","css","sql","bash"]){
  const source="  const value = \"A\nB\";\n\t// preserve";
  assert.equal(tokenizeCode(source,language).map(token=>token.text).join(""),source);
 }
});

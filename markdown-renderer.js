const INLINE = new RegExp("(?<code>\\x60[^\\x60]+\\x60)|(?<underline><u>[^<]+<\\/u>|<ins>[^<]+<\\/ins>|\\+\\+[^+]+\\+\\+)|(?<strongTag><strong>[^<]+<\\/strong>|<b>[^<]+<\\/b>)|(?<emTag><em>[^<]+<\\/em>|<i>[^<]+<\\/i>)|(?<delTag><del>[^<]+<\\/del>|<s>[^<]+<\\/s>|<strike>[^<]+<\\/strike>)|(?<link>\\[[^\\]]+\\]\\([^)]+\\))|(?<strong>\\*\\*[^*]+\\*\\*)|(?<strong2>__[^_]+__)|(?<del>~~[^~]+~~)|(?<em>\\*[^*]+\\*)|(?<em2>_[^_]+_)", "g");
function splitTableRow(line){return line.trim().replace(/^\|/,'').replace(/\|$/,'').split('|').map(cell=>cell.trim());}
function isTableDelimiter(line){const cells=splitTableRow(line);return cells.length>1&&cells.every(cell=>/^:?-{3,}:?$/.test(cell));}
function unwrapTag(value){const start=value.indexOf(">")+1,end=value.lastIndexOf("<");return value.slice(start,end);}
function parseInline(text){
 const result=[];let last=0,match;const matcher=new RegExp(INLINE.source,"g");
 while((match=matcher.exec(text))){
  if(match.index>last)result.push({type:"text",text:text.slice(last,match.index)});
  const g=match.groups;
  if(g.code)result.push({type:"code",text:g.code.slice(1,-1)});
  else if(g.underline){const inner=g.underline.startsWith("++")?g.underline.slice(2,-2):unwrapTag(g.underline);result.push({type:"underline",children:parseInline(inner)});}
  else if(g.strongTag)result.push({type:"strong",children:parseInline(unwrapTag(g.strongTag))});
  else if(g.emTag)result.push({type:"em",children:parseInline(unwrapTag(g.emTag))});
  else if(g.delTag)result.push({type:"del",children:parseInline(unwrapTag(g.delTag))});
  else if(g.link){const inner=g.link.slice(1,-1),cut=inner.lastIndexOf("](");result.push({type:"link",text:inner.slice(0,cut),url:inner.slice(cut+2,-1)});}
  else if(g.strong)result.push({type:"strong",children:parseInline(g.strong.slice(2,-2))});
  else if(g.strong2)result.push({type:"strong",children:parseInline(g.strong2.slice(2,-2))});
  else if(g.del)result.push({type:"del",children:parseInline(g.del.slice(2,-2))});
  else if(g.em)result.push({type:"em",children:parseInline(g.em.slice(1,-1))});
  else if(g.em2)result.push({type:"em",children:parseInline(g.em2.slice(1,-1))});
  last=matcher.lastIndex;
 }
 if(last<text.length)result.push({type:"text",text:text.slice(last)});
 return result;
}
export function parseMarkdown(source){
 const lines=String(source??"").replace(/\r\n?/g,"\n").split("\n"),blocks=[];
 for(let i=0;i<lines.length;){
  const line=lines[i];if(!line.trim()){i++;continue;}
  const fence=line.match(/^\s*(`{3,}|~{3,})\s*([\w.+-]*)\s*$/);
  if(fence){const code=[];i++;while(i<lines.length&&!new RegExp("^\\s*"+fence[1][0]+"{"+fence[1].length+",}\\s*$").test(lines[i]))code.push(lines[i++]);if(i<lines.length)i++;blocks.push({type:"codeBlock",language:fence[2]||"",text:code.join("\n")});continue;}
  const heading=line.match(/^\s{0,3}(#{1,6})\s+(.+?)\s*#*\s*$/);
  if(heading){blocks.push({type:"heading",level:heading[1].length,children:parseInline(heading[2])});i++;continue;}
  if(/^\s{0,3}((\*\s*){3,}|(-\s*){3,}|(_\s*){3,})$/.test(line)){blocks.push({type:"hr"});i++;continue;}
  if(i+1<lines.length&&line.includes("|")&&isTableDelimiter(lines[i+1])){const headers=splitTableRow(line),delimiters=splitTableRow(lines[i+1]);const alignments=delimiters.map(cell=>cell.startsWith(":")?(cell.endsWith(":")?"center":"left"):(cell.endsWith(":")?"right":"left"));i+=2;const rows=[];while(i<lines.length&&lines[i].trim()&&lines[i].includes("|")){rows.push(splitTableRow(lines[i++]).map(parseInline));}blocks.push({type:"table",headers:headers.map(parseInline),alignments,rows});continue;}
  if(/^\s*>/.test(line)){const quote=[];while(i<lines.length&&/^\s*>/.test(lines[i]))quote.push(lines[i++].replace(/^\s*>\s?/,""));blocks.push({type:"blockquote",children:parseMarkdown(quote.join("\n"))});continue;}
  const list=line.match(/^\s{0,3}([-+*]|\d+[.)])\s+(.+)$/);
  if(list){const ordered=/^\d/.test(list[1]),items=[];while(i<lines.length){const item=lines[i].match(/^\s{0,3}([-+*]|\d+[.)])\s+(.+)$/);if(!item||/^\d/.test(item[1])!==ordered)break;const task=item[2].match(/^\[([ xX])\]\s+(.+)$/);items.push({checked:task?task[1].toLowerCase()==="x":null,tokens:parseInline(task?task[2]:item[2])});i++;}blocks.push({type:"list",ordered,items});continue;}
  const paragraph=[line.trim()];i++;while(i<lines.length&&lines[i].trim()&&!/^\s{0,3}(#{1,6}\s|>|([-+*]|\d+[.)])\s)|^\s*(`{3,}|~{3,})/.test(lines[i]))paragraph.push(lines[i++].trim());
  blocks.push({type:"paragraph",children:parseInline(paragraph.join("\n"))});
 }
 return blocks;
}
const LANGUAGE_KEYWORDS = {
 javascript:"const let var function return if else for while do switch case break continue try catch finally throw new class extends super this import export from as async await yield typeof instanceof in of new delete void",
 typescript:"const let var function return if else for while do switch case break continue try catch finally throw new class extends super this import export from as async await yield typeof instanceof in of interface type enum implements public private protected readonly declare namespace",
 jsx:"const let var function return if else for while do switch case break continue try catch finally throw new class extends super this import export from as async await yield typeof instanceof in of",
 tsx:"const let var function return if else for while do switch case break continue try catch finally throw new class extends super this import export from as async await yield typeof instanceof in of interface type enum",
 python:"def class return if elif else for while in not and or is import from as try except finally raise with lambda yield async await pass break continue global nonlocal assert del",
 kotlin:"fun val var class object interface data sealed enum return if else when for while do in is as try catch finally throw import package public private protected internal override suspend companion null",
 java:"class interface enum public private protected static final void int long double float boolean char byte short return if else for while do switch case break continue try catch finally throw new this super import package extends implements new",
 json:"",
 css:"@media @import @supports @keyframes from to important",
 sql:"select from where insert into values update set delete create table alter drop join left right inner outer on as and or not null is like group by order having limit offset primary key foreign references distinct count",
 bash:"if then else elif fi for while do done case esac function return local export readonly echo printf cd pwd mkdir rm cp mv grep sed awk",
 html:""
};
const LANGUAGE_ALIASES={js:"javascript",mjs:"javascript",cjs:"javascript",jsx:"jsx",ts:"typescript",tsx:"tsx",py:"python",kt:"kotlin",kts:"kotlin",java:"java",json:"json",css:"css",scss:"css",html:"html",xml:"html",sql:"sql",sh:"bash",bash:"bash",zsh:"bash"};
export function tokenizeCode(source,language=""){
 const lang=LANGUAGE_ALIASES[String(language).toLowerCase()]||String(language).toLowerCase();
 const keywords=new Set((LANGUAGE_KEYWORDS[lang]||LANGUAGE_KEYWORDS.javascript).split(/\\s+/).filter(Boolean));
 const pattern=/(\\/\\*[\\s\\S]*?\\*\\/|\\/\\/[^\\n]*|#[^\\n]*|\`(?:\\\\.|[^\`])*\`|"(?:\\\\.|[^"\\\\])*"|'(?:\\\\.|[^'\\\\])*'|\\b\\d+(?:\\.\\d+)?(?:e[+-]?\\d+)?\\b|[A-Za-z_$][\\w$]*|===|!==|=>|==|!=|<=|>=|&&|\\|\\||\\?\\?|\\+\\+|--|[+*\\/%=<>!&|^~?:-]+|[{}()[\\].,;])/gi;
 const tokens=[];let last=0,match;
 while((match=pattern.exec(String(source)))){
  if(match.index>last)tokens.push({type:"plain",text:String(source).slice(last,match.index)});
  const value=match[0];let type="operator";
  if(value.startsWith("//")||value.startsWith("/*")||(value.startsWith("#")&&["python","bash"].includes(lang)))type="comment";
  else if(value[0]==='"'||value[0]==="'"||value[0]==="`")type="string";
  else if(/^\\d/.test(value))type="number";
  else if(/^[A-Za-z_$]/.test(value)){
   if(["true","false","null","undefined","none","nil","self"].includes(value.toLowerCase()))type="literal";
   else if(keywords.has(value))type="keyword";
   else if(/\\s*\\(/.test(String(source).slice(pattern.lastIndex)))type="function";
   else type="identifier";
  }
  tokens.push({type,text:value});last=pattern.lastIndex;
 }
 if(last<String(source).length)tokens.push({type:"plain",text:String(source).slice(last)});
 return tokens;
}
function appendHighlightedCode(codeElement,source,language){
 const lines=[document.createElement("span")];lines[0].className="markdown-code-line";
 for(const token of tokenizeCode(source,language)){
  const parts=token.text.split("\\n");
  parts.forEach((part,index)=>{
   if(part){if(token.type==="plain")lines[lines.length-1].append(document.createTextNode(part));else{const span=document.createElement("span");span.className="syntax-"+token.type;span.textContent=part;lines[lines.length-1].append(span);}}
   if(index<parts.length-1){codeElement.append(lines[lines.length-1],document.createTextNode("\\n"));const line=document.createElement("span");line.className="markdown-code-line";lines.push(line);}
  });
 }
 codeElement.append(lines[lines.length-1]);
}
function safeUrl(value){try{const u=new URL(value,location.href);return ["http:","https:","mailto:"].includes(u.protocol)?u.href:null;}catch{return null;}}
function appendInline(parent,tokens){
 for(const token of tokens){
  if(token.type==="text")parent.append(document.createTextNode(token.text));
  else if(token.type==="code"){const e=document.createElement("code");e.textContent=token.text;parent.append(e);}
  else if(token.type==="link"){const url=safeUrl(token.url);if(!url){parent.append(document.createTextNode(token.text));continue;}const a=document.createElement("a");a.href=url;a.rel="noopener noreferrer";a.target="_blank";a.textContent=token.text;parent.append(a);}
  else{const tag=token.type==="strong"?"strong":token.type==="del"?"del":token.type==="underline"?"u":"em",e=document.createElement(tag);appendInline(e,token.children);parent.append(e);}
 }
}
async function copyCode(text,button){try{await navigator.clipboard.writeText(text);button.textContent="کپی شد ✓";}catch{button.textContent="کپی ناموفق";}setTimeout(()=>{if(button.isConnected)button.textContent="کپی کد";},1800);}
function renderBlocks(blocks,root){
 for(const block of blocks){
  let el;
  if(block.type==="heading"){el=document.createElement("h"+block.level);appendInline(el,block.children);}
  else if(block.type==="paragraph"){el=document.createElement("p");appendInline(el,block.children);}
  else if(block.type==="hr")el=document.createElement("hr");
  else if(block.type==="blockquote"){el=document.createElement("blockquote");renderBlocks(block.children,el);}
  else if(block.type==="list"){el=document.createElement(block.ordered?"ol":"ul");for(const item of block.items){const li=document.createElement("li");if(item.checked!==null){const checkbox=document.createElement("input");checkbox.type="checkbox";checkbox.disabled=true;checkbox.checked=item.checked;checkbox.setAttribute("aria-label",item.checked?"انجام‌شده":"انجام‌نشده");li.className="markdown-task-item";li.append(checkbox);}appendInline(li,item.tokens);el.append(li);}}
  else if(block.type==="table"){el=document.createElement("table");const thead=document.createElement("thead"),headRow=document.createElement("tr");block.headers.forEach((tokens,index)=>{const th=document.createElement("th");th.style.textAlign=block.alignments[index]||"left";appendInline(th,tokens);headRow.append(th);});thead.append(headRow);el.append(thead);const tbody=document.createElement("tbody");for(const row of block.rows){const tr=document.createElement("tr");row.forEach((tokens,index)=>{const td=document.createElement("td");td.style.textAlign=block.alignments[index]||"left";appendInline(td,tokens);tr.append(td);});tbody.append(tr);}el.append(tbody);}
  else if(block.type==="codeBlock"){el=document.createElement("section");el.className="markdown-code-block";el.dir="ltr";const header=document.createElement("div");header.className="markdown-code-header";const dots=document.createElement("div");dots.className="markdown-code-dots";dots.setAttribute("aria-hidden","true");for(const color of ["red","yellow","green"]){const dot=document.createElement("span");dot.className="markdown-code-dot dot-"+color;dots.append(dot);}const meta=document.createElement("div");meta.className="markdown-code-meta";const lang=document.createElement("span");lang.className="markdown-code-language";lang.textContent=block.language||"Code";const copy=document.createElement("button");copy.type="button";copy.className="markdown-code-copy";copy.textContent="کپی کد";copy.addEventListener("click",()=>copyCode(block.text,copy));meta.append(lang,copy);header.append(dots,meta);const pre=document.createElement("pre"),code=document.createElement("code");appendHighlightedCode(code,block.text,block.language);pre.append(code);el.append(header,pre);}
  root.append(el);
 }
}
export function renderMarkdown(source,root){if(!root)throw new TypeError("Markdown preview root is required.");root.replaceChildren();renderBlocks(parseMarkdown(source),root);}

const INLINE=/`([^`]+)`|[([^]]+)](([^)]+))|**([^*]+)**|__([^_]+)__|~~([^~]+)~~|*([^*]+)*|_([^_]+)_/g;
function parseInline(text){
 const result=[];let last=0,match;INLINE.lastIndex=0;
 while((match=INLINE.exec(text))){
  if(match.index>last)result.push({type:"text",text:text.slice(last,match.index)});
  if(match[1])result.push({type:"code",text:match[1]});
  else if(match[2]!==undefined)result.push({type:"link",text:match[2],url:match[3]});
  else if(match[4])result.push({type:"strong",children:parseInline(match[4])});
  else if(match[5])result.push({type:"strong",children:parseInline(match[5])});
  else if(match[6])result.push({type:"del",children:parseInline(match[6])});
  else if(match[7])result.push({type:"em",children:parseInline(match[7])});
  else if(match[8])result.push({type:"em",children:parseInline(match[8])});
  last=INLINE.lastIndex;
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
  if(/^\s*>/.test(line)){const quote=[];while(i<lines.length&&/^\s*>/.test(lines[i]))quote.push(lines[i++].replace(/^\s*>\s?/,""));blocks.push({type:"blockquote",children:parseMarkdown(quote.join("\n"))});continue;}
  const list=line.match(/^\s{0,3}([-+*]|\d+[.)])\s+(.+)$/);
  if(list){const ordered=/^\d/.test(list[1]),items=[];while(i<lines.length){const item=lines[i].match(/^\s{0,3}([-+*]|\d+[.)])\s+(.+)$/);if(!item||/^\d/.test(item[1])!==ordered)break;items.push(parseInline(item[2]));i++;}blocks.push({type:"list",ordered,items});continue;}
  const paragraph=[line.trim()];i++;while(i<lines.length&&lines[i].trim()&&!/^\s{0,3}(#{1,6}\s|>|([-+*]|\d+[.)])\s)|^\s*(`{3,}|~{3,})/.test(lines[i]))paragraph.push(lines[i++].trim());
  blocks.push({type:"paragraph",children:parseInline(paragraph.join("\n"))});
 }
 return blocks;
}
function safeUrl(value){try{const u=new URL(value,location.href);return ["http:","https:","mailto:"].includes(u.protocol)?u.href:null;}catch{return null;}}
function appendInline(parent,tokens){
 for(const token of tokens){
  if(token.type==="text")parent.append(document.createTextNode(token.text));
  else if(token.type==="code"){const e=document.createElement("code");e.textContent=token.text;parent.append(e);}
  else if(token.type==="link"){const url=safeUrl(token.url);if(!url){parent.append(document.createTextNode(token.text));continue;}const a=document.createElement("a");a.href=url;a.rel="noopener noreferrer";a.target="_blank";a.textContent=token.text;parent.append(a);}
  else{const tag=token.type==="strong"?"strong":token.type==="del"?"del":"em",e=document.createElement(tag);appendInline(e,token.children);parent.append(e);}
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
  else if(block.type==="list"){el=document.createElement(block.ordered?"ol":"ul");for(const item of block.items){const li=document.createElement("li");appendInline(li,item);el.append(li);}}
  else if(block.type==="codeBlock"){el=document.createElement("section");el.className="markdown-code-block";el.dir="ltr";const header=document.createElement("div");header.className="markdown-code-header";const lang=document.createElement("span");lang.textContent=block.language||"کد";const copy=document.createElement("button");copy.type="button";copy.className="markdown-code-copy";copy.textContent="کپی کد";copy.addEventListener("click",()=>copyCode(block.text,copy));header.append(lang,copy);const pre=document.createElement("pre"),code=document.createElement("code");code.textContent=block.text;pre.append(code);el.append(header,pre);}
  root.append(el);
 }
}
export function renderMarkdown(source,root){if(!root)throw new TypeError("Markdown preview root is required.");root.replaceChildren();renderBlocks(parseMarkdown(source),root);}

// Display and editor are one thing: paint() draws both, and textContent of the sheet
// is always exactly the text shown, so a caret position is just a character offset.
var editing=false,saving=false,doc='',editStart='',sels=[],undoStack=[],redoStack=[],issues=[],issueAt=0,composing=false;

// ---------- mistake finder ----------
function chordGuess(t){
  var g=t.replace(/♭/g,'b').replace(/♯/g,'#').replace(/rn/g,'m').replace(/^[a-g]/,function(c){return c.toUpperCase()}).replace(/[.,;:'"|\/\\]+$/,'').replace(/(sus|add|maj)[lI]$/,'$1');
  return g!==t&&CH.test(g)?g:null;
}
function findIssues(text){
  var out=[],pos=0;
  text.split('\n').forEach(function(line,n){
    var words=[],m,re=/\S+/g;while((m=re.exec(line)))words.push({t:m[0],i:m.index});
    var ok=words.filter(function(w){return CH.test(w.t)}).length,head=/^\s*\[[^\]]*\]\s*$/.test(line);
    var add=function(i,t,msg,fix){out.push({line:n+1,from:pos+i,to:pos+i+t.length,bad:t,msg:msg,fix:fix})};
    if(!head&&ok&&ok*2>=words.length)words.forEach(function(w){
      if(!CH.test(w.t)&&!/^(x\d+|\d+x|N\.?C\.?|[\/|\-()]+)$/i.test(w.t))add(w.i,w.t,'not a chord',chordGuess(w.t));
    });
    else words.forEach(function(w){if(/^\|[A-Za-z']*$/.test(w.t)&&!/\|.*\|/.test(line))add(w.i,w.t,'"|" read instead of "I"','I'+w.t.slice(1))});
    var o=line.split('[').length,c=line.split(']').length;
    if(o!==c&&line.trim())add(line.indexOf(line.trim()),line.trim(),'unmatched [ or ]',o>c&&/^\s*\[[^\]]*$/.test(line)?line.trim()+']':null);
    pos+=line.length+1;
  });
  return out;
}

// ---------- shared renderer ----------
function markLine(line,start,n,bad){
  var t=line.trim(),tk=t.split(/\s+/);
  var marks=bad.filter(function(b){return b.from>=start&&b.to<=start+line.length});
  if(t.length<26&&((t.charAt(0)==='['&&t.slice(-1)===']')||HDR.test(t))&&!marks.length)return '<i>'+esc(line)+'</i>';
  var good=tk.filter(function(x){return CH.test(x)}).length,isChord=t&&good*2>=tk.length&&good;
  if(isChord&&!editing&&good===tk.length&&(n||flats))return fix(line,n); // transposed view
  var html='',last=0,m,re=/\S+/g;
  while((m=re.exec(line))){
    var a=start+m.index,z=a+m[0].length,wrong=marks.some(function(b){return b.from<z&&b.to>a});
    var h=esc(m[0]);if(isChord&&CH.test(m[0]))h='<b>'+h+'</b>';if(wrong)h='<u>'+h+'</u>';
    html+=esc(line.slice(last,m.index))+h;last=m.index+m[0].length;
  }
  return html+esc(line.slice(last));
}
function sheetHtml(text,n,bad){
  var lines=text.split('\n'),pos=0,rows=lines.map(function(l,i){var r={raw:l,html:markLine(l,pos,n,bad)+(i<lines.length-1?'\n':'')};pos+=l.length+1;return r});
  var groups=[],g=[];
  rows.forEach(function(r,i){g.push(r);if(!r.raw.trim()&&rows[i+1]&&rows[i+1].raw.trim()){groups.push(g);g=[]}});
  if(g.length)groups.push(g);
  return groups.map(function(g){
    var join=function(a){return a.map(function(r){return r.html}).join('')};
    if(g.length<=14)return '<span class=sec>'+join(g)+'</span>';
    var o='',i=0;while(i<g.length){var two=g[i].html.indexOf('<b>')>-1&&g[i+1]&&g[i+1].html.indexOf('<b>')<0?2:1;o+='<span class=blk>'+join(g.slice(i,i+two))+'</span>';i+=two}
    return o;
  }).join('');
}

// ---------- caret and selection ----------
function nodeAt(off){
  var w=document.createTreeWalker($('sheet'),NodeFilter.SHOW_TEXT),node,last=null;
  while((node=w.nextNode())){if(off<=node.length)return [node,off];off-=node.length;last=node}
  return last?[last,last.length]:[$('sheet'),0];
}
function rangeOf(s){var r=document.createRange(),a=nodeAt(s[0]),z=nodeAt(s[1]);r.setStart(a[0],a[1]);r.setEnd(z[0],z[1]);return r}
function offsetOf(node,off){var r=document.createRange();r.selectNodeContents($('sheet'));r.setEnd(node,off);return r.toString().length}
function nativeSel(){
  var s=getSelection();if(!s.rangeCount||!$('sheet').contains(s.anchorNode))return null;
  var r=s.getRangeAt(0);return [offsetOf(r.startContainer,r.startOffset),offsetOf(r.endContainer,r.endOffset)];
}
function drawCursors(){
  document.querySelectorAll('.xc').forEach(function(e){e.remove()});
  if(window.CSS&&CSS.highlights)CSS.highlights.delete('multi');
  if(!editing||sels.length<2)return;
  var ranges=[];
  sels.slice(0,-1).forEach(function(s){
    var r=rangeOf(s);if(s[0]!==s[1]){ranges.push(r);return}
    var b=r.getClientRects()[0];if(!b)return;
    var d=document.createElement('div');d.className='xc';d.style.cssText='left:'+b.left+'px;top:'+b.top+'px;height:'+b.height+'px';$('view').appendChild(d);
  });
  if(ranges.length&&window.CSS&&CSS.highlights)CSS.highlights.set('multi',new Highlight(...ranges));
}
function placeSelection(){
  var p=sels[sels.length-1],r=rangeOf(p),s=getSelection();s.removeAllRanges();s.addRange(r);
  var b=r.getClientRects()[0],sh=$('sheet'),v=sh.getBoundingClientRect();
  if(b){if(b.top<v.top||b.bottom>v.bottom)sh.scrollTop+=b.top-v.top-sh.clientHeight/2;if(b.left<v.left||b.right>v.right)sh.scrollLeft+=b.left-v.left-sh.clientWidth/2}
  dodgeBar();drawCursors();
}
// move the problems bar out of the way of the line being typed
function dodgeBar(){
  var b=getSelection().rangeCount&&getSelection().getRangeAt(0).getClientRects()[0],bar=$('bar2');if(!b)return;
  if(b.bottom>innerHeight-90)bar.classList.add('top');else if(b.top<90)bar.classList.remove('top');
}
function paint(){
  var sh=$('sheet'),x=sh.scrollLeft,y=sh.scrollTop;
  issues=findIssues(doc);sh.innerHTML=sheetHtml(doc,0,issues)+'<br>';
  sh.scrollLeft=x;sh.scrollTop=y;placeSelection();drawIssues();
}

// ---------- editing ----------
function remember(){undoStack.push({doc:doc,sels:sels.map(function(s){return s.slice()})});if(undoStack.length>200)undoStack.shift();redoStack=[]}
function travel(from,to){var s=from.pop();if(!s)return;to.push({doc:doc,sels:sels});doc=s.doc;sels=s.sels;paint()}
// replace every selection; text may be one string, or one per cursor
function replaceAll(text,back,forward){
  var order=sels.map(function(s,i){return {a:s[0],z:s[1],i:i}}).sort(function(p,q){return p.a-q.a});
  remember();
  var out='',last=0,res=[];
  order.forEach(function(s,k){
    var a=s.a,z=s.z;if(a===z){if(back)a=Math.max(0,a-1);if(forward)z=Math.min(doc.length,z+1)}
    a=Math.max(a,last);z=Math.max(z,a);
    var ins=Array.isArray(text)?text[k]:text;
    out+=doc.slice(last,a)+ins;res[s.i]=[out.length,out.length];last=z;
  });
  doc=out+doc.slice(last);sels=res;paint();
}
function insert(t){
  var parts=t.split('\n');replaceAll(sels.length>1&&parts.length===sels.length?parts:t);
}
function wordAt(off){
  var a=off,z=off;while(a>0&&!/\s/.test(doc[a-1]))a--;while(z<doc.length&&!/\s/.test(doc[z]))z++;return [a,z];
}
function matches(word){
  var out=[],i=-1;
  while((i=doc.indexOf(word,i+1))>-1){var b=doc[i-1]||' ',a=doc[i+word.length]||' ';if(/[\s\[\](),|]/.test(b)&&/[\s\[\](),|]/.test(a))out.push([i,i+word.length])}
  return out;
}
function selectSame(all){
  var p=sels[sels.length-1];
  if(p[0]===p[1]){var w=wordAt(p[0]);if(w[0]===w[1])return;sels=[w];if(!all){placeSelection();return}p=w}
  var found=matches(doc.slice(p[0],p[1]));if(!found.length)return;
  var have=function(m){return sels.some(function(s){return s[0]===m[0]})};
  if(all)sels=found.filter(function(m){return m[0]!==p[0]}).concat([p]);
  else{var next=found.filter(function(m){return m[0]>p[0]&&!have(m)}).concat(found.filter(function(m){return !have(m)}))[0];if(next)sels.push(next)}
  placeSelection();
}
function addLine(dir){
  var p=sels[sels.length-1],lines=doc.split('\n'),before=doc.slice(0,p[0]).split('\n'),row=before.length-1+dir,col=before[before.length-1].length;
  if(row<0||row>=lines.length)return;
  var off=lines.slice(0,row).join('\n').length+(row?1:0)+Math.min(col,lines[row].length);
  if(!sels.some(function(s){return s[0]===off}))sels.push([off,off]);
  placeSelection();
}
function move(d,end){
  var lines=doc.split('\n');
  sels=sels.map(function(s){
    var o=d<0?s[0]:s[1];
    if(end){var a=doc.lastIndexOf('\n',o-1)+1;if(o===0)a=0;var z=doc.indexOf('\n',o);o=d<0?a:z<0?doc.length:z}else if(s[0]===s[1])o=Math.max(0,Math.min(doc.length,o+d));
    return [o,o];
  });
  placeSelection();
}

// ---------- problems bar ----------
function drawIssues(){
  var bar=$('bar2');bar.classList.toggle('hide',!editing);if(!editing)return;
  if(issueAt>=issues.length)issueAt=0;
  var it=issues[issueAt],same=it?issues.filter(function(i){return i.bad===it.bad&&i.fix===it.fix}).length:0;
  $('imsg').textContent=it?issues.length+' problem(s). Line '+it.line+': "'+it.bad.slice(0,30)+'" '+it.msg+(it.fix?', maybe "'+it.fix.slice(0,30)+'"':''):'No problems found.';
  $('ifix').classList.toggle('hide',!(it&&it.fix));
  $('iall').classList.toggle('hide',!(it&&it.fix&&same>1));$('iall').textContent='Fix all '+same;
  $('inext').classList.toggle('hide',!it);
}
function applyFix(all){
  var it=issues[issueAt];if(!it||!it.fix)return;
  sels=(all?issues.filter(function(i){return i.bad===it.bad&&i.fix===it.fix}):[it]).map(function(i){return [i.from,i.to]});
  replaceAll(it.fix);
}
function nextIssue(){if(!issues.length)return;var s=sels[sels.length-1];if(s[0]===issues[issueAt].from)issueAt=(issueAt+1)%issues.length;var it=issues[issueAt];sels=[[it.from,it.to]];placeSelection();drawIssues()}

// ---------- mode ----------
function sheetText(){return doc.replace(/\n+$/,'')}
function setEditing(on){
  editing=on;var sh=$('sheet');sh.classList.toggle('ed',on);
  if(on){sh.setAttribute('contenteditable','plaintext-only');sh.spellcheck=false}else sh.removeAttribute('contenteditable');
  $('ie').classList.toggle('hide',on);['song-switch','back','pages-menu','key-menu','play-menu','delay-menu','text-menu','beat-menu','edt','del'].forEach(function(i){$(i).classList.toggle('hide',on)});['is','ic'].forEach(function(i){$(i).classList.toggle('hide',!on)});$('ic').textContent='Undo';
  if(!on){sels=[];drawCursors();$('bar2').classList.add('hide')}
}
function startEdit(ev){
  if(editing)return;
  var click=null;if(ev&&ev.type==='dblclick'){var s=getSelection().toString().trim();click=s}
  stop();$('control-pop').classList.add('hide');$('switcher').classList.add('hide');$('sp').classList.add('hide');$('qs').classList.add('hide');$('pg').textContent='';
  shift=0;flats=false;$('fl').textContent='#';$('capo').value=cur.capo;
  var sh=$('sheet'),x=sh.scrollLeft,y=sh.scrollTop;
  doc=expand(cur.text).join('\n');editStart=sheetText();undoStack=[];redoStack=[];issueAt=0;
  setEditing(true);sels=[[0,0]];
  if(click){var m=matches(click)[0];if(m)sels=[m]}
  sh.focus({preventScroll:true});paint();if(!click){sh.scrollLeft=x;sh.scrollTop=y}
}
function endEdit(){setEditing(false);renderSheet()}
function cancelEdit(){
  if(saving)return;
  if(sels.length>1){sels=[sels[sels.length-1]];placeSelection();return}
  if(sheetText()!==editStart&&$('ic').textContent==='Undo'){$('ic').textContent='Sure?';setTimeout(function(){$('ic').textContent='Undo'},3000);return}
  endEdit();
}
async function saveEdit(){
  if(saving||!editing)return;var x=sheetText();if(x===editStart){endEdit();return}
  if(!x.trim()){alert('The song is empty, so it was not saved.');return}
  saving=true;$('is').textContent='...';
  try{var r=await sb.from(T).update({body:joinMeta(x,cur.capo,cur.tuning),updated_at:new Date().toISOString()}).eq('id',cur.id);if(r.error)throw r.error;cur.text=x;
    if(sheetText()===x)endEdit();else editStart=x}
  catch(e){alert('Could not save: '+e.message)}
  finally{saving=false;$('is').textContent='Save'}
}

function initEditor(){
  var sh=$('sheet');
  sh.addEventListener('beforeinput',function(e){
    if(!editing||composing||e.inputType==='insertCompositionText')return;
    e.preventDefault();var t=e.inputType;
    if(sels.length<2){var n=nativeSel();if(n)sels=[n]}
    if(t==='historyUndo')travel(undoStack,redoStack);
    else if(t==='historyRedo')travel(redoStack,undoStack);
    else if(t==='insertParagraph'||t==='insertLineBreak')replaceAll('\n');
    else if(/^delete/.test(t)){
      var r=e.getTargetRanges&&e.getTargetRanges()[0];
      if(sels.length<2&&r&&!/Content(Backward|Forward)$/.test(t))sels=[[offsetOf(r.startContainer,r.startOffset),offsetOf(r.endContainer,r.endOffset)]];
      replaceAll('',/Backward/.test(t),/Forward/.test(t));
    }else{var d=e.data!=null?e.data:e.dataTransfer?e.dataTransfer.getData('text/plain'):'';if(d)insert(d.replace(/\r/g,''))}
  });
  // phone keyboards compose words in the page itself, so read the result back afterwards
  sh.addEventListener('compositionstart',function(){composing=true;remember();sels=sels.slice(-1);drawCursors()});
  sh.addEventListener('compositionend',function(){composing=false;var n=nativeSel();doc=sh.textContent;if(n)sels=[n];paint()});
  sh.addEventListener('mousedown',function(e){
    if(!editing)return;
    if(!e.altKey){sels=sels.slice(-1);drawCursors();return}
    e.preventDefault();var p=document.caretRangeFromPoint?document.caretRangeFromPoint(e.clientX,e.clientY):null;
    if(!p&&document.caretPositionFromPoint){var c=document.caretPositionFromPoint(e.clientX,e.clientY);if(c){p=document.createRange();p.setStart(c.offsetNode,c.offset)}}
    if(!p)return;var o=offsetOf(p.startContainer,p.startOffset);sels.push([o,o]);placeSelection();
  });
  document.addEventListener('selectionchange',function(){if(!editing||composing||sels.length>1)return;var n=nativeSel();if(n){sels=[n];dodgeBar()}});
  sh.addEventListener('keydown',function(e){
    if(!editing)return;var mod=e.ctrlKey||e.metaKey,k=e.key.toLowerCase(),stopIt=true;
    if(mod&&k==='d')selectSame(false);
    else if(mod&&e.shiftKey&&k==='l')selectSame(true);
    else if(mod&&e.altKey&&(k==='arrowup'||k==='arrowdown'))addLine(k==='arrowup'?-1:1);
    else if(mod&&k==='z')e.shiftKey?travel(redoStack,undoStack):travel(undoStack,redoStack);
    else if(mod&&k==='y')travel(redoStack,undoStack);
    else if(k==='f8')nextIssue();
    else if(sels.length>1&&(k==='arrowleft'||k==='arrowright'))move(k==='arrowleft'?-1:1,false);
    else if(sels.length>1&&(k==='home'||k==='end'))move(k==='home'?-1:1,true);
    else stopIt=false;
    if(stopIt)e.preventDefault();
  });
  sh.addEventListener('copy',function(e){if(!editing||sels.length<2)return;e.preventDefault();e.clipboardData.setData('text/plain',sels.slice().sort(function(a,b){return a[0]-b[0]}).map(function(s){return doc.slice(s[0],s[1])}).join('\n'))});
  sh.addEventListener('cut',function(e){if(!editing||sels.length<2)return;e.preventDefault();e.clipboardData.setData('text/plain',sels.slice().sort(function(a,b){return a[0]-b[0]}).map(function(s){return doc.slice(s[0],s[1])}).join('\n'));replaceAll('')});
  sh.addEventListener('dblclick',startEdit);
  sh.addEventListener('scroll',drawCursors);
  // keep the text selection when a bar button is tapped
  $('bar2').addEventListener('mousedown',function(e){e.preventDefault()});
  $('ifix').onclick=function(){applyFix(false)};$('iall').onclick=function(){applyFix(true)};$('inext').onclick=nextIssue;
  $('isame').onclick=function(){selectSame(true)};
}

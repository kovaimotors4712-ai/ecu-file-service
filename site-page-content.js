(function(){
  'use strict';
  const pageName=String(window.location.pathname||'/').split('/').pop();
  const slug=!pageName||pageName==='index.html'?'home':pageName.replace(/\.html$/i,'');
  const allowed=new Set(['home','about','advertise','advertising-quote','airbag-crash-clear','announcements','car-diagnostic-help','car-electrical-diagnostics','contact','dtc-search','ecu-family-identification-guide','ecu-fault-code-diagnosis','ecu-file-identification-original-backup','ecu-file-services','forum','guides','hyundai-i20-ecu-identification-diagnostics','international-ecu-file-support','membership','privacy','store','terms','vehicle-ecu-wiring-diagnostic-guide','workshops']);
  if(!allowed.has(slug))return;
  function setMetaDescription(value){
    let meta=document.querySelector('meta[name="description"]');
    if(!meta){meta=document.createElement('meta');meta.name='description';document.head.appendChild(meta);}
    meta.content=value;
  }
  function setHeading(first,highlight){
    const heading=document.querySelector('main h1')||document.querySelector('h1');
    if(!heading)return;
    if(first){
      const textNode=Array.from(heading.childNodes).find(node=>node.nodeType===Node.TEXT_NODE&&node.textContent.trim());
      if(textNode)textNode.textContent=first;
      else heading.insertBefore(document.createTextNode(first),heading.firstChild);
    }
    const span=heading.querySelector('span');
    if(span&&highlight)span.textContent=highlight;
  }
  fetch('/api/site-page-content?slug='+encodeURIComponent(slug),{headers:{Accept:'application/json'}})
    .then(response=>response.ok?response.json():null)
    .then(result=>{
      const content=result&&result.content;
      if(!content)return;
      if(content.meta_title)document.title=content.meta_title;
      if(content.meta_description)setMetaDescription(content.meta_description);
      if(content.hero_heading||content.hero_highlight)setHeading(content.hero_heading,content.hero_highlight);
      if(content.hero_intro){
        const intro=document.querySelector('main .intro');
        if(intro)intro.textContent=content.hero_intro;
      }
    })
    .catch(()=>{});
})();

// Local HTML packages produced for TAS3D: index.html + tas3d.json + relative assets.
// HTML runs in a sandbox without access to the parent page or its credentials.
(() => {
  // Use the application's current playback fixes even for an older copied deck.
  const runtimeURL=new URL('html-deck-player.js?v=6979971c',document.currentScript.src);
  let runtime;
  function player(){return runtime||(runtime=fetch(runtimeURL).then(r=>{if(!r.ok)throw Error('HTML player could not be loaded');return r.text();}).catch(e=>{runtime=null;throw e;}));}
  function visible(files){
    const roots=files.filter(f=>/(^|\/)tas3d\.json$/i.test(f.path)).map(f=>f.path.slice(0,-'tas3d.json'.length));
    return files.filter(f=>!roots.some(root=>f.path.startsWith(root)&&f.path!==root+'index.html'));
  }
  async function inspect(file,files){
    const prefix=file.path.slice(0,-'index.html'.length),find=p=>files.find(f=>f.path===prefix+p);
    const mf=find('tas3d.json');if(!mf)throw Error('HTML presentation needs tas3d.json');
    const manifest=JSON.parse(await (await mf.get()).text());
    if(manifest.version!==1||!Array.isArray(manifest.slides)||!manifest.slides.length||manifest.slides.length>2000)throw Error('Invalid HTML presentation');
    const safe=p=>typeof p==='string'&&!/^(\/|[a-z]+:)/i.test(p)&&!p.split('/').includes('..');
    for(const s of manifest.slides){if(!safe(s.image)||!find(s.image))throw Error('Missing slide image');for(const m of s.media||[])if(!safe(m.src)||!find(m.src))throw Error('Missing media');}
    for(const p of ['index.html','player.css','player.js'])if(!find(p))throw Error('Missing '+p);
    return {manifest,find,signature:files.filter(f=>f.path.startsWith(prefix)).map(f=>f.sig).join('|')};
  }
  async function frame(f,p){
    const b=f.html;
    const files={};
    // Pass files into the sandbox, then create URLs in the frame's own origin.
    // Parent-origin blob URLs cannot be loaded by an opaque sandboxed frame.
    const names=[...new Set(b.manifest.slides.flatMap(s=>[s.image,...(s.media||[]).map(m=>m.src)]))];
    await Promise.all(names.map(async name=>{files[name]=await b.find(name).get();}));
    const css=await(await b.find('player.css').get()).text(),js=await player();
    const esc=s=>s.replace(/<\/script/gi,'<\\/script');
    const html=await(await f.get()).text();
    const parsed=new DOMParser().parseFromString(html,'text/html');parsed.querySelectorAll('script,link').forEach(x=>x.remove());
    const style=parsed.createElement('style');style.textContent=css;parsed.head.append(style);
    const init=parsed.createElement('script');
    init.textContent=`window.D5_EMBEDDED=true;window.D5_START=${p};window.D5_SLIDES=${JSON.stringify(b.manifest.slides)};
      window.addEventListener('message',function boot(e){
        if(e.source!==parent || !e.data || e.data.type!=='tas3d:init')return;
        window.removeEventListener('message',boot);
        window.D5_ASSETS={};
        for(const [name,file] of Object.entries(e.data.files)) window.D5_ASSETS[name]=URL.createObjectURL(file);
        window.addEventListener('pagehide',()=>Object.values(window.D5_ASSETS).forEach(u=>URL.revokeObjectURL(u)),{once:true});
        const script=document.createElement('script');script.textContent=${JSON.stringify(js)};document.body.append(script);
        parent.postMessage({type:'tas3d:ready'},'*');
      });`;
    parsed.body.append(init);
    const iframe=document.createElement('iframe');iframe.title=f.name;iframe.setAttribute('sandbox','allow-scripts');iframe.allow='autoplay; fullscreen';iframe.style.border='0';
    const ready=new Promise((resolve,reject)=>{
      const clean=()=>{clearTimeout(t);window.removeEventListener('message',onReady);};
      const onReady=e=>{if(e.source===iframe.contentWindow && e.data?.type==='tas3d:ready'){clean();resolve();}};
      const t=setTimeout(()=>{clean();reject(Error('HTML load timeout'));},15000);
      window.addEventListener('message',onReady);
      iframe.onload=()=>iframe.contentWindow.postMessage({type:'tas3d:init',files},'*');
    });
    // Escape closing tags only inside script text before serializing.
    parsed.querySelectorAll('script').forEach(x=>x.textContent=esc(x.textContent));
    iframe.srcdoc='<!doctype html>'+parsed.documentElement.outerHTML;
    return {iframe,ready};
  }
  function release() {} // Asset URLs belong to each iframe and die with it.
  window.TasHTMLDeck={visible,inspect,frame,release};
})();

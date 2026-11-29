/* VISUTRA — AI helper (Google Gemini via the Supabase Edge Function "vt-ai").
   window.vtAI.pickImage() -> {data(base64), mime}; window.vtAI.run(task, img) -> parsed JSON; window.vtAI.match(name, list) -> best item.
   The AI only SUGGESTS: every page fills the form and the user checks it before saving. */
(function(){
  var URL_ = (typeof VT_SUPABASE_URL !== 'undefined' ? VT_SUPABASE_URL : 'https://mxannyoulyhenvmrpzfr.supabase.co') + '/functions/v1/vt-ai';
  function resize(file, max){
    return new Promise(function(res, rej){
      var fr = new FileReader();
      fr.onerror = function(){ rej(new Error('Could not read the image')); };
      fr.onload = function(){
        var im = new Image();
        im.onerror = function(){ rej(new Error('This file is not a readable image')); };
        im.onload = function(){
          var k = Math.min(1, max / Math.max(im.width, im.height)), c = document.createElement('canvas');
          c.width = Math.round(im.width * k); c.height = Math.round(im.height * k);
          c.getContext('2d').drawImage(im, 0, 0, c.width, c.height);
          res({ data: c.toDataURL('image/jpeg', 0.85).split(',')[1], mime: 'image/jpeg' });
        };
        im.src = fr.result;
      };
      fr.readAsDataURL(file);
    });
  }
  function pickImage(max){
    return new Promise(function(res, rej){
      var i = document.createElement('input'); i.type = 'file'; i.accept = 'image/*';
      i.onchange = function(){ var f = i.files && i.files[0]; if(!f) return rej(new Error('cancelled')); resize(f, max || 1400).then(res, rej); };
      i.click();
    });
  }
  function token(){ return firebase.auth().currentUser.getIdToken(); }
  function run(task, img){
    return token().then(function(t){
      return fetch(URL_, { method: 'POST', headers: { 'Content-Type': 'application/json', 'Authorization': 'Bearer ' + t, 'apikey': (typeof VT_SUPABASE_KEY !== 'undefined' ? VT_SUPABASE_KEY : '') },
        body: JSON.stringify({ task: task, image: img.data, mime: img.mime }) });
    }).then(function(r){ return r.json().catch(function(){ return { error: 'Bad answer from server' }; }).then(function(j){ if(!r.ok || !j.ok) throw new Error(j.error || ('AI error ' + r.status)); return j; }); });
  }
  function norm(s){ return String(s || '').toLowerCase().replace(/[^a-z0-9ऀ-ॿ ]+/g, ' ').replace(/\s+/g, ' ').trim(); }
  /* best match of a name inside list [{id,name}] by shared words; returns item or null */
  function match(name, list, key){
    var a = norm(name).split(' ').filter(Boolean); if(!a.length) return null;
    var best = null, bs = 0;
    (list || []).forEach(function(it){
      var b = norm(key ? it[key] : it.name).split(' ').filter(Boolean); if(!b.length) return;
      var common = a.filter(function(w){ return b.indexOf(w) >= 0; }).length;
      var score = common / Math.max(a.length, b.length);
      if(norm(it[key || 'name']) === norm(name)) score = 2;
      if(score > bs){ bs = score; best = it; }
    });
    return bs >= 0.5 ? best : null;
  }
  window.vtAI = { pickImage: pickImage, run: run, match: match, norm: norm };
})();

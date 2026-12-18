(() => {
  const accountKey='android-account';
  const account=JSON.parse(localStorage.getItem(accountKey)||'{}');
  let dialog, leaving=false;
  function reset(){
    leaving=true;
    localStorage.removeItem(accountKey);
    window.FocusBridge?.schedule(0);
    location.reload();
  }
  async function post(path,data){
    return fetch(path,{method:'POST',headers:{'content-type':'application/json'},
      redirect:'error',credentials:'omit',signal:AbortSignal.timeout(130000),body:JSON.stringify(data)});
  }
  function open(){
    if(!dialog.open)dialog.showModal();
  }
  window.SozAndroid={
    ...account,open,
    timer(end){ window.FocusBridge?.schedule(end||0) },
    async request(path,data){
      const response=await post(path,{...data,mobileSession:account.session});
      if(!leaving && (response.status===401||response.status===403)){
        localStorage.removeItem('android-guest');
        reset();
      }
      return response;
    },
    profile(){
      return '<section class="card">'+(account.session?
        '<b>Telegram · '+Number(account.id)+'</b><button data-logout>Выйти из аккаунта</button>':
        '<b>Гостевой профиль</b><span class="mute">Задачи хранятся на телефоне отдельно от аккаунта Telegram.</span><button class="pri" data-login>Войти через Telegram</button>')+
        '<button class="lnk" data-link="/privacy">Конфиденциальность</button></section>';
    },
    async logout(){
      if(working())return alert('Подожди завершения текущего действия.');
      if(!confirm('Выйти из аккаунта и удалить его локальную копию? Данные в Telegram останутся.'))return;
      await queue(doPush);
      if(dirty)return alert('Остались несохранённые изменения. Проверь интернет и повтори выход.');
      try{
        const r=await post('/api/android/logout',{mobileSession:account.session});
        if(!r.ok && r.status!==401)throw Error();
        for(const k of Object.keys(localStorage))if(k===storageKey||k.startsWith(storageKey+'_'))localStorage.removeItem(k);
        localStorage.removeItem('android-guest');
        reset();
      }catch{alert('Не удалось выйти. Проверь интернет или отправь /android_off боту.')}
    },
    back(){
      if(dialog.open){dialog.close();return true}
      if(tab==='today'||tab==='intro')return false;
      document.querySelector('[data-tab="today"]').click();
      return true;
    }
  };
  document.addEventListener('DOMContentLoaded',()=>{
    dialog=document.createElement('dialog');
    dialog.style.cssText='max-width:92vw;width:390px;max-height:94dvh;padding:24px;border:1px solid #494035;border-radius:26px;color:#f8f2e7;background:radial-gradient(ellipse at 50% 0%,#272942,#12141e 55%)';
    dialog.innerHTML=`
      <style>dialog::backdrop{background:#080b13f7}dialog form{display:grid;gap:14px}dialog h1{font-size:30px;text-align:center;margin:0}dialog p{margin:0;color:#c5c6cf;line-height:1.45}dialog input{width:100%;min-width:0}dialog button{width:100%}</style>
      <form>
        <svg viewBox="0 0 280 72" style="width:100%;max-height:12vh" aria-hidden="true">
          <path d="M22 48L78 25L135 55L187 14L252 41" fill="none" stroke="#dac28a" opacity=".6"/>
          <g fill="#ffe6aa"><circle cx="22" cy="48" r="2"/><circle cx="78" cy="25" r="4"/><circle cx="135" cy="55" r="5"/><circle cx="252" cy="41" r="3"/><path d="M187 0Q188 13 201 14Q188 15 187 28Q186 15 173 14Q186 13 187 0"/></g>
        </svg>
        <h1>Созвездие</h1>
        <p>Расскажи о цели. ИИ-наставник разложит её на шаги и поможет выбрать дела на сегодня.</p>
        <button type="button" id="bot" autofocus>Открыть Telegram</button>
        <label for="code">Отправь <b>/android</b> боту <br>@sozvezdieap_bot и вставь код</label>
        <input id="code" placeholder="Одноразовый код" maxlength="48" autocomplete="off" autocapitalize="off" spellcheck="false" required>
        <p role="alert" hidden style="color:#ffaaaa"></p>
        <button class="pri">Войти</button>
        <button type="button" id="guest" class="lnk">Продолжить без входа</button>
      </form>`;
    document.body.append(dialog);
    dialog.querySelector('#bot').onclick=()=>location.assign('https://t.me/sozvezdieap_bot');
    dialog.querySelector('#guest').onclick=()=>dialog.close();
    dialog.onclose=()=>localStorage.setItem('android-guest','1');
    dialog.querySelector('form').onsubmit=async event=>{
      event.preventDefault();
      event.stopPropagation();
      const error=dialog.querySelector('[role=alert]'),submit=dialog.querySelector('.pri');
      if(submit.disabled)return;
      submit.disabled=true;
      error.hidden=true;
      try{
        const code=dialog.querySelector('input').value.trim();
        const r=await post('/api/android/login',{code});
        if(r.status===401)throw Error('code');
        if(!r.ok)throw Error();
        const login=await r.json();
        if(!login.session||!login.id)throw Error();
        const key='szv1:'+login.id;
        if(!localStorage.getItem(key+'_dirty')){
          const state=await post('/api/state',{mobileSession:login.session,rev:0});
          if(!state.ok)throw Error();
          const snapshot=await state.json();
          if(snapshot.data)localStorage.setItem(key,snapshot.data);
          else localStorage.removeItem(key);
          localStorage.setItem(key+'_rev',String(snapshot.rev));
        }
        localStorage.setItem(accountKey,JSON.stringify(login));
        localStorage.removeItem('android-guest');
        location.reload();
      }catch(e){
        error.hidden=false;
        error.textContent=e.message==='code'?'Код неверный или устарел. Отправь /android ещё раз.':'Не удалось подключиться. Проверь интернет и запроси новый код.';
      }finally{submit.disabled=false}
    };
    if(!account.session&&!localStorage.getItem('android-guest'))open();
  });
})();
